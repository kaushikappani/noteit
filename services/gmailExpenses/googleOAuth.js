/**
 * Google OAuth (authorization-code + PKCE) and Gmail API clients.
 *
 * - Scope is exactly gmail.readonly. The mailbox address comes from
 *   users.getProfile, so no openid/email scope is needed.
 * - A NEW OAuth2 client is built for every operation. Never share one across
 *   users or call google.options({ auth }): concurrent syncs for two users would
 *   then race on setCredentials and one user's fetch could run as another.
 * - googleapis is required lazily: it is heavy, and its JWT dependency chain
 *   does not load on Node >= 25 (local dev), which must not break the server.
 * - Every Google error is converted by fromGoogleError() so tokens in
 *   err.config / err.response never reach logs or API responses.
 */
const crypto = require("crypto");
const { getConfig, SCOPE_GMAIL_READONLY } = require("./config");
const { fromGoogleError, GmailSyncError } = require("./errors");

let googleLib = null;
function google() {
    if (!googleLib) googleLib = require("googleapis").google;
    return googleLib;
}

const REQUEST_TIMEOUT_MS = 20000;

function newOAuthClient() {
    const c = getConfig();
    return new (google().auth.OAuth2)(c.clientId, c.clientSecret, c.redirectUri);
}

/** PKCE verifier (64 base64url chars) and its S256 challenge. */
function createPkcePair() {
    const verifier = crypto.randomBytes(48).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    return { verifier, challenge };
}

function buildAuthUrl({ state, codeChallenge }) {
    return newOAuthClient().generateAuthUrl({
        access_type: "offline",
        // consent: always return a refresh token; select_account: people with
        // several Google accounts choose deliberately instead of the default one.
        prompt: "consent select_account",
        scope: [SCOPE_GMAIL_READONLY],
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
    });
}

/** Scopes granted must be exactly what we asked for — no more, no less. */
function hasExactScope(scopeString) {
    const granted = String(scopeString || "").split(/\s+/).filter(Boolean);
    return granted.length === 1 && granted[0] === SCOPE_GMAIL_READONLY;
}

async function exchangeCode({ code, verifier }) {
    let tokens;
    try {
        // Keep only `tokens`: the `res` sibling holds the request body with the
        // client secret, the code and the PKCE verifier.
        ({ tokens } = await newOAuthClient().getToken({ code, codeVerifier: verifier }));
    } catch (err) {
        throw fromGoogleError(err, "exchange_failed");
    }
    return {
        accessToken: tokens.access_token || null,
        refreshToken: tokens.refresh_token || null,
        scope: tokens.scope || "",
    };
}

function gmailForAccessToken(accessToken) {
    const auth = newOAuthClient();
    auth.setCredentials({ access_token: accessToken });
    return google().gmail({ version: "v1", auth, timeout: REQUEST_TIMEOUT_MS });
}

/** A Gmail client for one sync. The access token is minted from the refresh token in memory only. */
function gmailForRefreshToken(refreshToken) {
    const auth = newOAuthClient();
    auth.setCredentials({ refresh_token: refreshToken });
    return google().gmail({ version: "v1", auth, timeout: REQUEST_TIMEOUT_MS });
}

async function getMailbox(gmail) {
    try {
        const { data } = await gmail.users.getProfile({ userId: "me" });
        const address = String((data && data.emailAddress) || "").trim().toLowerCase();
        if (!address || address.length > 254 || !address.includes("@")) throw new GmailSyncError("no_mailbox");
        return address;
    } catch (err) {
        throw fromGoogleError(err, "profile_failed");
    }
}

/**
 * Best-effort revocation. Google revokes the whole grant (every token this
 * client holds for that Google account), which is why callers only revoke when
 * the mailbox is going away for good.
 */
async function revoke(token) {
    if (!token) return false;
    try {
        await Promise.race([
            newOAuthClient().revokeToken(token),
            new Promise((_, reject) => setTimeout(() => reject(new GmailSyncError("revoke_timeout")), 8000)),
        ]);
        return true;
    } catch (_) {
        return false;
    }
}

module.exports = {
    createPkcePair,
    buildAuthUrl,
    hasExactScope,
    exchangeCode,
    gmailForAccessToken,
    gmailForRefreshToken,
    getMailbox,
    revoke,
};
