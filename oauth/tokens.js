/**
 * Authorization requests, codes and tokens — all in Redis.
 *
 * The access token handed to an OAuth client *is* an MCP grant key (`nk_…`).
 * /mcp already resolves `Authorization: Bearer nk_…` to the user's JWT on every
 * request through the grant store (mcp-server/src/grants.js), so issuing one
 * here is all it takes for the MCP server to accept OAuth clients; nothing in
 * the tool layer has to know OAuth exists.
 *
 *   oauth_req:<id>              pending /authorize request, until the user decides   10 min
 *   oauth_code:<sha256(code)>   authorization code, single use                        5 min
 *   mcp_grant:<sha256(access)>  access token → { token: <account JWT>, … }            7 days
 *   oauth_refresh:<sha256(rt)>  refresh token → { clientId, userId, … }               365 days, rotated
 *
 * Only hashes of codes and tokens are stored, so reading Redis yields nothing
 * that can be presented.
 */
const client = require("../middleware/redis");
const { createRedisGrantStore } = require("../middleware/mcpGrants");
const connections = require("../middleware/mcpConnections");
const { getOrCreateMcpToken, remainingLifeMs } = require("../middleware/mcpToken");
const { OAuthError, sha256hex, base64urlSha256, randomToken, safeEqualString } = require("./util");

const REQUEST_PREFIX = "oauth_req:";
const CODE_PREFIX = "oauth_code:";
const REFRESH_PREFIX = "oauth_refresh:";

const REQUEST_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_TTL_MS = 365 * 24 * 60 * 60 * 1000;
// A rotated refresh token keeps working this long, so a client that refreshed
// twice concurrently, or lost the response, is not signed out for it.
const REFRESH_REUSE_GRACE_MS = 60 * 1000;

const SCOPE = "noteit";

const grants = createRedisGrantStore();

async function getJson(key) {
    const raw = await client.v4.get(key);
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch (_) {
        return null;
    }
}

// GET + DEL as one atomic step. A script rather than GETDEL, which needs Redis
// 6.2+, and rather than MULTI, which the legacy-mode client's v4 API lacks.
const TAKE_SCRIPT = "local v = redis.call('GET', KEYS[1]) if v then redis.call('DEL', KEYS[1]) end return v";

/** Read and delete in one step, so a code can never be redeemed twice. */
async function takeJson(key) {
    const raw = await client.v4.sendCommand(["EVAL", TAKE_SCRIPT, "1", key]);
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch (_) {
        return null;
    }
}

// ─── Pending authorization requests ──────────────────────────────────────────

function isRequestId(id) {
    return typeof id === "string" && /^[A-Za-z0-9_-]{32,64}$/.test(id);
}

async function savePendingRequest(record) {
    const id = randomToken(32);
    await client.v4.set(REQUEST_PREFIX + id, JSON.stringify(record), { PX: REQUEST_TTL_MS });
    return id;
}

async function loadPendingRequest(id) {
    return isRequestId(id) ? getJson(REQUEST_PREFIX + id) : null;
}

async function takePendingRequest(id) {
    return isRequestId(id) ? takeJson(REQUEST_PREFIX + id) : null;
}

// ─── Authorization codes ─────────────────────────────────────────────────────

async function createAuthorizationCode(pending, userId, { access } = {}) {
    const code = randomToken(32);
    await client.v4.set(
        CODE_PREFIX + sha256hex(code),
        JSON.stringify({
            clientId: pending.clientId,
            redirectUri: pending.redirectUri,
            redirectUriGiven: pending.redirectUriGiven,
            codeChallenge: pending.codeChallenge,
            scope: pending.scope,
            resource: pending.resource,
            userId: String(userId),
            access, // the level picked on the consent page
        }),
        { PX: CODE_TTL_MS }
    );
    return code;
}

/** RFC 7636 §4.1: 43–128 characters from the unreserved set. */
function verifierMatches(verifier, challenge) {
    if (typeof verifier !== "string" || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
    return safeEqualString(base64urlSha256(verifier), challenge);
}

async function redeemAuthorizationCode({ code, oauthClient, redirectUri, codeVerifier, resource, resourceMatches }) {
    if (typeof code !== "string" || !code) throw new OAuthError("invalid_request", "code is required");

    // Consumed before any check, so a failed attempt burns the code too.
    const record = await takeJson(CODE_PREFIX + sha256hex(code));
    if (!record) throw new OAuthError("invalid_grant", "Authorization code is invalid, expired or already used");

    if (record.clientId !== oauthClient.client_id) {
        throw new OAuthError("invalid_grant", "Authorization code was issued to a different client");
    }
    if (record.redirectUriGiven && redirectUri !== record.redirectUri) {
        throw new OAuthError("invalid_grant", "redirect_uri does not match the authorization request");
    }
    if (!verifierMatches(codeVerifier, record.codeChallenge)) {
        throw new OAuthError("invalid_grant", "PKCE code_verifier does not match the code_challenge");
    }
    if (resource && !resourceMatches(resource)) {
        throw new OAuthError("invalid_target", "Unknown resource");
    }

    return issueTokens({
        clientId: oauthClient.client_id,
        userId: record.userId,
        scope: record.scope,
        resource: record.resource,
        oauthClient,
        access: record.access,
    });
}

// ─── Tokens ──────────────────────────────────────────────────────────────────

/**
 * Issue an access + refresh token pair. A new authorization (no `connId`)
 * starts a connection the user can see and disconnect on the Profile page; a
 * refresh continues the existing one.
 */
async function issueTokens({ clientId, userId, scope, resource, oauthClient, connId, access }) {
    const jwtToken = await getOrCreateMcpToken(userId);

    if (!connId) {
        connId = await connections.createConnection(userId, {
            kind: "oauth",
            clientId,
            clientName: (oauthClient && oauthClient.client_name) || null,
            clientUri: (oauthClient && oauthClient.client_uri) || null,
            access,
            expiresAt: Date.now() + REFRESH_TTL_MS,
        });
    } else {
        await connections.extendConnection(userId, connId, Date.now() + REFRESH_TTL_MS);
    }

    const accessToken = `nk_${randomToken(32)}`;
    const refreshToken = `nr_${randomToken(32)}`;
    const accessHash = sha256hex(accessToken);
    const refreshHash = sha256hex(refreshToken);

    // Never outlive the JWT inside it — a token that resolves but whose every
    // call comes back 401 is worse than one the client knows to refresh.
    const accessTtl = Math.max(1000, Math.min(ACCESS_TTL_MS, remainingLifeMs(jwtToken)));

    await grants.save(
        accessHash,
        { token: jwtToken, createdAt: Date.now(), userId: String(userId), clientId, refreshHash, oauth: true, connId },
        accessTtl
    );
    await client.v4.set(
        REFRESH_PREFIX + refreshHash,
        JSON.stringify({ clientId, userId: String(userId), scope, resource, accessHash, connId, createdAt: Date.now() }),
        { PX: REFRESH_TTL_MS }
    );

    return {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: Math.floor(accessTtl / 1000),
        refresh_token: refreshToken,
        scope: scope || SCOPE,
    };
}

async function refreshTokens({ refreshToken, oauthClient, resource, resourceMatches }) {
    if (typeof refreshToken !== "string" || !refreshToken.startsWith("nr_")) {
        throw new OAuthError("invalid_grant", "Refresh token is invalid");
    }
    const key = REFRESH_PREFIX + sha256hex(refreshToken);
    const record = await getJson(key);
    if (!record) throw new OAuthError("invalid_grant", "Refresh token is invalid, expired or revoked");
    if (record.clientId !== oauthClient.client_id) {
        throw new OAuthError("invalid_grant", "Refresh token was issued to a different client");
    }
    if (resource && !resourceMatches(resource)) {
        throw new OAuthError("invalid_target", "Unknown resource");
    }

    // Disconnected from the Profile page → the whole family is dead.
    let connId = record.connId;
    if (connId) {
        if (!(await connections.getConnection(record.userId, connId))) {
            await client.v4.del(key);
            throw new OAuthError("invalid_grant", "This app was disconnected from NoteIt. Connect it again.");
        }
    } else {
        // Issued before connections existed: join the one its access token got
        // when it was last used, or start one and give it to that access token
        // too, so the pair never shows up as two connections.
        const grantKey = isHashLike(record.accessHash) ? `mcp_grant:${record.accessHash}` : null;
        const grant = grantKey ? await getJson(grantKey) : null;
        if (grant && grant.connId) {
            connId = grant.connId;
        } else {
            connId = await connections.createConnection(record.userId, {
                kind: "oauth",
                clientId: record.clientId,
                clientName: oauthClient.client_name || null,
                clientUri: oauthClient.client_uri || null,
                access: "full", // from before access levels: keeps what it had
                expiresAt: Date.now() + REFRESH_TTL_MS,
            });
            if (grant) {
                const ttl = await client.v4.pTTL(grantKey);
                if (ttl > 0) await client.v4.set(grantKey, JSON.stringify({ ...grant, connId }), { PX: ttl });
            }
        }
    }

    // Rotate (OAuth 2.1 §4.3.1 for public clients): the old token now only
    // survives the grace window.
    if (!record.rotatedAt) {
        await client.v4.set(key, JSON.stringify({ ...record, rotatedAt: Date.now() }), { PX: REFRESH_REUSE_GRACE_MS });
    }

    return issueTokens({
        clientId: record.clientId,
        userId: record.userId,
        scope: record.scope,
        resource: record.resource,
        oauthClient,
        connId,
    });
}

function isHashLike(value) {
    return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

/** RFC 7009. Unknown tokens are not an error — the result is the same either way. */
async function revokeToken({ token, oauthClient }) {
    if (typeof token !== "string" || !token) return;
    const hash = sha256hex(token);

    if (token.startsWith("nr_")) {
        const record = await getJson(REFRESH_PREFIX + hash);
        if (record && record.clientId === oauthClient.client_id) {
            await client.v4.del(REFRESH_PREFIX + hash);
            if (record.accessHash) await grants.delete(record.accessHash);
            // The client giving up its refresh token is the client signing out.
            if (record.connId) await connections.removeConnection(record.userId, record.connId);
        }
        return;
    }

    if (token.startsWith("nk_")) {
        const record = await grants.load(hash);
        // Only OAuth-issued grants belong to a client; leave device-flow grants alone.
        if (record && record.clientId === oauthClient.client_id) await grants.delete(hash);
    }
}

module.exports = {
    SCOPE,
    savePendingRequest,
    loadPendingRequest,
    takePendingRequest,
    createAuthorizationCode,
    redeemAuthorizationCode,
    refreshTokens,
    revokeToken,
    // exported for tests
    verifierMatches,
};
