/**
 * OAuth clients: who is allowed to ask for a Noteit token, and where the answer
 * may be sent.
 *
 * Two ways a client can identify itself, both from the MCP authorization spec:
 *
 *   Dynamic Client Registration (RFC 7591) — the client POSTs its metadata to
 *     /oauth/register and gets an opaque client_id back. ChatGPT, Claude,
 *     Cursor, VS Code and the MCP Inspector all do this today.
 *
 *   Client ID Metadata Documents — the client_id *is* an https URL serving
 *     the client's metadata as JSON. Newer clients use this instead of
 *     registering, so nothing has to be stored for them. ChatGPT does this,
 *     with https://chatgpt.com/oauth/client.json, and authenticates with
 *     private_key_jwt (see clientAssertion.js).
 */
const dns = require("dns");
const https = require("https");
const net = require("net");
const client = require("../middleware/redis");
const { OAuthError, sha256hex, randomToken, safeEqualHex } = require("./util");
const { ASSERTION_TYPE, SUPPORTED_ALGS, peekAssertion, verifyClientAssertion } = require("./clientAssertion");

const CLIENT_PREFIX = "oauth_client:";
const CIMD_CACHE_PREFIX = "oauth_cimd:";
const JWKS_CACHE_PREFIX = "oauth_jwks:";
// Registrations are refreshed every time the client gets a token, so this only
// ever removes clients nobody has used for a year.
const CLIENT_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const CIMD_CACHE_MS = 60 * 60 * 1000;
const JWKS_CACHE_MS = 60 * 60 * 1000;
const CIMD_MAX_BYTES = 16 * 1024;
const JWKS_MAX_BYTES = 64 * 1024;
const CIMD_TIMEOUT_MS = 5000;

const MAX_REDIRECT_URIS = 10;
const MAX_URI_LENGTH = 2000;
const MAX_NAME_LENGTH = 200;
const MAX_INLINE_JWKS_BYTES = 16 * 1024;

const AUTH_METHODS = new Set(["none", "client_secret_post", "client_secret_basic", "private_key_jwt"]);
const SECRET_METHODS = new Set(["client_secret_post", "client_secret_basic"]);
const SUPPORTED_GRANTS = new Set(["authorization_code", "refresh_token"]);

// Schemes that must never be a redirect target. Anything else that is not http
// is a native app's private-use scheme (RFC 8252 §7.1), e.g. cursor://.
const BLOCKED_SCHEMES = new Set(["javascript", "data", "file", "vbscript", "about", "blob", "ftp", "ws", "wss"]);

// ─── Redirect URIs ───────────────────────────────────────────────────────────

function isLoopbackHost(hostname) {
    const h = String(hostname).toLowerCase();
    return h === "localhost" || h === "[::1]" || /^127(\.\d{1,3}){3}$/.test(h);
}

/** Returns an error string, or null when the URI is acceptable to register. */
function redirectUriProblem(uri) {
    if (typeof uri !== "string" || !uri || uri.length > MAX_URI_LENGTH) return "must be a non-empty string";
    let url;
    try {
        url = new URL(uri);
    } catch (_) {
        return "is not an absolute URL";
    }
    if (url.hash) return "must not contain a fragment";

    const scheme = url.protocol.slice(0, -1).toLowerCase();
    if (scheme === "https") return null;
    // Desktop and CLI clients (Claude Code, Cursor, VS Code) listen on a
    // loopback port they pick at run time.
    if (scheme === "http") return isLoopbackHost(url.hostname) ? null : "may only use http on a loopback address";
    if (BLOCKED_SCHEMES.has(scheme)) return `may not use the ${scheme}: scheme`;
    return null;
}

/**
 * Does a requested redirect_uri match a registered one?
 *
 * Exact string match, except that a loopback http URI matches on any port —
 * RFC 8252 §7.3. Native clients register http://127.0.0.1/callback (or
 * localhost) and come back with whatever port they managed to bind.
 */
function redirectUriMatches(registered, requested) {
    if (registered === requested) return true;
    let a;
    let b;
    try {
        a = new URL(registered);
        b = new URL(requested);
    } catch (_) {
        return false;
    }
    return (
        a.protocol === "http:" &&
        b.protocol === "http:" &&
        isLoopbackHost(a.hostname) &&
        a.hostname.toLowerCase() === b.hostname.toLowerCase() &&
        a.pathname === b.pathname &&
        a.search === b.search &&
        !b.hash &&
        !b.username &&
        !b.password
    );
}

/**
 * Pick the redirect URI for an authorization request.
 * Returns the URI to redirect to, or null when it cannot be trusted — in which
 * case the error must be shown to the user rather than redirected anywhere.
 */
function resolveRedirectUri(oauthClient, requested) {
    const registered = oauthClient.redirect_uris || [];
    if (!requested) {
        // OAuth 2.1: may be omitted only when exactly one is registered.
        return registered.length === 1 ? registered[0] : null;
    }
    return registered.some((r) => redirectUriMatches(r, requested)) ? requested : null;
}

// ─── Dynamic Client Registration (RFC 7591) ──────────────────────────────────

function asStringArray(value, field) {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
        throw new OAuthError("invalid_client_metadata", `${field} must be an array of strings`);
    }
    return value;
}

function optionalString(value, field, max = MAX_URI_LENGTH) {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string" || value.length > max) {
        throw new OAuthError("invalid_client_metadata", `${field} must be a string of at most ${max} characters`);
    }
    return value;
}

/** Validate a registration request body into the metadata we store. */
function validateRegistration(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new OAuthError("invalid_client_metadata", "Expected a JSON object");
    }

    const redirectUris = asStringArray(body.redirect_uris, "redirect_uris");
    if (!redirectUris || redirectUris.length === 0) {
        throw new OAuthError("invalid_redirect_uri", "At least one redirect_uri is required");
    }
    if (redirectUris.length > MAX_REDIRECT_URIS) {
        throw new OAuthError("invalid_redirect_uri", `At most ${MAX_REDIRECT_URIS} redirect_uris are allowed`);
    }
    for (const uri of redirectUris) {
        const problem = redirectUriProblem(uri);
        if (problem) throw new OAuthError("invalid_redirect_uri", `redirect_uri ${problem}: ${String(uri).slice(0, 200)}`);
    }

    // RFC 7591 §2: the default is client_secret_basic.
    const authMethod = body.token_endpoint_auth_method || "client_secret_basic";
    if (!AUTH_METHODS.has(authMethod)) {
        throw new OAuthError(
            "invalid_client_metadata",
            `token_endpoint_auth_method must be one of ${[...AUTH_METHODS].join(", ")}`
        );
    }

    // Grant types we don't offer are dropped rather than refused (RFC 7591 §3.2.1
    // lets the server register less than asked) — ChatGPT's metadata lists a
    // jwt-bearer grant it never uses here. Only the code grant is essential.
    const requestedGrants = asStringArray(body.grant_types, "grant_types") || ["authorization_code"];
    const grantTypes = requestedGrants.filter((g) => SUPPORTED_GRANTS.has(g));
    if (!grantTypes.includes("authorization_code")) {
        throw new OAuthError("invalid_client_metadata", "grant_types must include authorization_code");
    }
    const responseTypes = (asStringArray(body.response_types, "response_types") || ["code"]).filter((r) => r === "code");
    if (responseTypes.length === 0) {
        throw new OAuthError("invalid_client_metadata", "response_types must include code");
    }

    // Keys for private_key_jwt: inline `jwks` or an https `jwks_uri`, not both.
    let jwks;
    let jwksUri;
    if (body.jwks !== undefined) {
        if (!body.jwks || !Array.isArray(body.jwks.keys) || JSON.stringify(body.jwks).length > MAX_INLINE_JWKS_BYTES) {
            throw new OAuthError("invalid_client_metadata", "jwks must be a JWK set with a keys array");
        }
        jwks = { keys: body.jwks.keys };
    }
    if (body.jwks_uri !== undefined) {
        jwksUri = optionalString(body.jwks_uri, "jwks_uri");
        let parsed;
        try {
            parsed = new URL(jwksUri);
        } catch (_) {
            parsed = null;
        }
        if (!parsed || parsed.protocol !== "https:") throw new OAuthError("invalid_client_metadata", "jwks_uri must be an https URL");
    }
    if (jwks && jwksUri) throw new OAuthError("invalid_client_metadata", "Use jwks or jwks_uri, not both");
    if (authMethod === "private_key_jwt" && !jwks && !jwksUri) {
        throw new OAuthError("invalid_client_metadata", "private_key_jwt needs jwks or jwks_uri");
    }
    const signingAlg = optionalString(body.token_endpoint_auth_signing_alg, "token_endpoint_auth_signing_alg", 20);
    if (signingAlg && !SUPPORTED_ALGS.includes(signingAlg)) {
        throw new OAuthError("invalid_client_metadata", `token_endpoint_auth_signing_alg must be one of ${SUPPORTED_ALGS.join(", ")}`);
    }

    return {
        redirect_uris: redirectUris,
        token_endpoint_auth_method: authMethod,
        token_endpoint_auth_signing_alg: signingAlg,
        jwks,
        jwks_uri: jwksUri,
        grant_types: grantTypes,
        response_types: responseTypes,
        client_name: optionalString(body.client_name, "client_name", MAX_NAME_LENGTH),
        client_uri: optionalString(body.client_uri, "client_uri"),
        logo_uri: optionalString(body.logo_uri, "logo_uri"),
        scope: optionalString(body.scope, "scope", 500),
        software_id: optionalString(body.software_id, "software_id", MAX_NAME_LENGTH),
        software_version: optionalString(body.software_version, "software_version", MAX_NAME_LENGTH),
    };
}

async function registerClient(body) {
    const metadata = validateRegistration(body);
    const clientId = `nc_${randomToken(16)}`;
    const issuedAt = Math.floor(Date.now() / 1000);

    let clientSecret;
    const record = { ...metadata, client_id: clientId, client_id_issued_at: issuedAt };
    if (SECRET_METHODS.has(metadata.token_endpoint_auth_method)) {
        clientSecret = `ns_${randomToken(32)}`;
        record.client_secret_hash = sha256hex(clientSecret);
    }

    await client.v4.set(CLIENT_PREFIX + clientId, JSON.stringify(record), { PX: CLIENT_TTL_MS });

    // Echo back what was registered, minus our internal fields (RFC 7591 §3.2.1).
    const { client_secret_hash, ...publicRecord } = record;
    const response = Object.fromEntries(Object.entries(publicRecord).filter(([, v]) => v !== undefined));
    if (clientSecret) {
        response.client_secret = clientSecret;
        response.client_secret_expires_at = 0;
    }
    return response;
}

async function loadRegisteredClient(clientId) {
    if (typeof clientId !== "string" || !/^nc_[A-Za-z0-9_-]{8,64}$/.test(clientId)) return null;
    const raw = await client.v4.get(CLIENT_PREFIX + clientId);
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch (_) {
        return null;
    }
}

/** Keep an in-use registration from expiring. */
async function touchClient(oauthClient) {
    if (oauthClient && !oauthClient.metadata_document) {
        await client.v4.pExpire(CLIENT_PREFIX + oauthClient.client_id, CLIENT_TTL_MS);
    }
}

// ─── Client ID Metadata Documents ────────────────────────────────────────────

/** A client_id that is an https URL with a path is a metadata document URL. */
function isMetadataDocumentId(clientId) {
    if (typeof clientId !== "string" || clientId.length > MAX_URI_LENGTH) return false;
    try {
        const url = new URL(clientId);
        return url.protocol === "https:" && url.pathname !== "/" && !url.hash && !url.username && !url.password;
    } catch (_) {
        return false;
    }
}

// The server fetches a URL the client chose, so it must not be talked into
// fetching something on the private network.
const privateRanges = new net.BlockList();
for (const [addr, prefix] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
    ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) privateRanges.addSubnet(addr, prefix, "ipv4");
for (const [addr, prefix] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]]) {
    privateRanges.addSubnet(addr, prefix, "ipv6");
}

function isPublicAddress(address, family) {
    const type = family === 6 || family === "IPv6" ? "ipv6" : "ipv4";
    if (type === "ipv6") {
        const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
        if (mapped) return !privateRanges.check(mapped[1], "ipv4");
    }
    return !privateRanges.check(address, type);
}

/** DNS lookup that refuses private addresses. Pinned into the request, so a rebind after the check is not possible. */
function publicOnlyLookup(hostname, options, callback) {
    dns.lookup(hostname, options, (err, address, family) => {
        if (err) return callback(err);
        const list = Array.isArray(address) ? address : [{ address, family }];
        if (list.length === 0 || !list.every((a) => isPublicAddress(a.address, a.family))) {
            return callback(new Error(`${hostname} resolves to a private address`));
        }
        return callback(null, address, family);
    });
}

function fetchJson(url, { maxBytes = CIMD_MAX_BYTES, what = "metadata document" } = {}) {
    return new Promise((resolve, reject) => {
        const req = https.get(
            url,
            { lookup: publicOnlyLookup, timeout: CIMD_TIMEOUT_MS, headers: { Accept: "application/json" } },
            (res) => {
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(new Error(`${what} answered HTTP ${res.statusCode}`));
                }
                const chunks = [];
                let size = 0;
                res.on("data", (chunk) => {
                    size += chunk.length;
                    if (size > maxBytes) {
                        req.destroy(new Error(`${what} is too large`));
                        return;
                    }
                    chunks.push(chunk);
                });
                res.on("end", () => {
                    try {
                        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
                    } catch (_) {
                        reject(new Error(`${what} is not valid JSON`));
                    }
                });
                res.on("error", reject);
            }
        );
        req.on("timeout", () => req.destroy(new Error(`${what} timed out`)));
        req.on("error", reject);
    });
}

async function loadMetadataDocumentClient(clientId) {
    const cacheKey = CIMD_CACHE_PREFIX + sha256hex(clientId);
    const cached = await client.v4.get(cacheKey);
    if (cached) {
        try {
            return JSON.parse(cached);
        } catch (_) {
            // fall through and refetch
        }
    }

    let doc;
    try {
        doc = await fetchJson(clientId);
    } catch (e) {
        throw new OAuthError("invalid_client", `Could not load client metadata: ${e.message}`);
    }
    if (!doc || typeof doc !== "object" || doc.client_id !== clientId) {
        throw new OAuthError("invalid_client", "Client metadata document's client_id does not match its URL");
    }
    if (doc.client_secret !== undefined) {
        throw new OAuthError("invalid_client", "Client metadata documents must not contain a client_secret");
    }
    // There is nowhere to keep a shared secret for a client nobody registered,
    // so a metadata document client is either public or proves itself with a
    // key it publishes.
    const authMethod = doc.token_endpoint_auth_method || "none";
    if (authMethod !== "none" && authMethod !== "private_key_jwt") {
        throw new OAuthError("invalid_client", `Unsupported token_endpoint_auth_method ${authMethod} for a metadata document client`);
    }

    let metadata;
    try {
        metadata = validateRegistration({ ...doc, token_endpoint_auth_method: authMethod });
    } catch (e) {
        throw new OAuthError("invalid_client", `Client metadata document is invalid: ${e.description || e.message}`);
    }

    // Some clients (ChatGPT) also list the methods they can fall back to. If
    // "none" is among them, an unauthenticated token request is the client's
    // own declared choice rather than an impersonation attempt.
    const alsoSupported = Array.isArray(doc.token_endpoint_auth_methods_supported)
        ? doc.token_endpoint_auth_methods_supported.filter((m) => typeof m === "string" && AUTH_METHODS.has(m))
        : undefined;

    const record = { ...metadata, auth_methods_supported: alsoSupported, client_id: clientId, metadata_document: true };
    await client.v4.set(cacheKey, JSON.stringify(record), { PX: CIMD_CACHE_MS });
    return record;
}

/** Resolve a client_id of either kind. Returns null for an unknown registered id. */
async function resolveClient(clientId) {
    if (isMetadataDocumentId(clientId)) return loadMetadataDocumentClient(clientId);
    return loadRegisteredClient(clientId);
}

// ─── Client authentication at the token endpoint ─────────────────────────────

function decodeFormComponent(value) {
    try {
        return decodeURIComponent(String(value).replace(/\+/g, " "));
    } catch (_) {
        return null;
    }
}

/** client_id/secret from HTTP Basic (RFC 6749 §2.3.1) or the form body. */
function readClientCredentials(req) {
    const header = String(req.headers.authorization || "");
    const body = req.body || {};
    const basic = /^basic\s+(.+)$/i.exec(header);
    if (basic) {
        const decoded = Buffer.from(basic[1].trim(), "base64").toString("utf8");
        const sep = decoded.indexOf(":");
        if (sep < 0) throw new OAuthError("invalid_client", "Malformed Basic credentials", 401);
        const clientId = decodeFormComponent(decoded.slice(0, sep));
        const secret = decodeFormComponent(decoded.slice(sep + 1));
        if (body.client_id && body.client_id !== clientId) {
            throw new OAuthError("invalid_request", "client_id in the body does not match the Authorization header");
        }
        return { clientId, secret, viaBasic: true };
    }
    return { clientId: body.client_id, secret: body.client_secret, viaBasic: false };
}

/**
 * A client's JWK set for private_key_jwt: inline, or fetched from jwks_uri and
 * cached. `refresh` bypasses the cache (when no key matched, i.e. the client
 * may have rotated), at most once a minute per URI so a stream of assertions
 * with made-up key ids cannot turn this server into a fetch amplifier.
 */
async function loadClientKeys(oauthClient, { refresh = false } = {}) {
    if (oauthClient.jwks) return oauthClient.jwks.keys;
    if (!oauthClient.jwks_uri) return [];

    const uriHash = sha256hex(oauthClient.jwks_uri);
    const cacheKey = JWKS_CACHE_PREFIX + uriHash;
    const cached = await client.v4.get(cacheKey);
    if (cached) {
        if (!refresh) {
            try {
                return JSON.parse(cached).keys || [];
            } catch (_) {
                // refetch below
            }
        } else {
            const allowed = await client.v4.set(`${JWKS_CACHE_PREFIX}refresh:${uriHash}`, "1", { NX: true, PX: 60 * 1000 });
            if (allowed !== "OK") return [];
        }
    }

    let jwks;
    try {
        jwks = await fetchJson(oauthClient.jwks_uri, { maxBytes: JWKS_MAX_BYTES, what: "jwks_uri" });
    } catch (e) {
        throw new OAuthError("invalid_client", `Could not load the client's keys: ${e.message}`, 401);
    }
    if (!jwks || !Array.isArray(jwks.keys)) throw new OAuthError("invalid_client", "jwks_uri did not return a JWK set", 401);
    await client.v4.set(cacheKey, JSON.stringify({ keys: jwks.keys }), { PX: JWKS_CACHE_MS });
    return jwks.keys;
}

/**
 * Authenticate the client at the token / revocation endpoint.
 *
 * `audiences` are the values a private_key_jwt assertion's `aud` may carry:
 * this server's issuer and the endpoint URL being called.
 */
async function authenticateClient(req, { audiences = [] } = {}) {
    const body = req.body || {};

    // private_key_jwt (RFC 7523 §2.2)
    if (body.client_assertion !== undefined || body.client_assertion_type !== undefined) {
        if (body.client_assertion_type !== ASSERTION_TYPE) {
            throw new OAuthError("invalid_client", `client_assertion_type must be ${ASSERTION_TYPE}`, 401);
        }
        const peeked = peekAssertion(body.client_assertion);
        if (!peeked) throw new OAuthError("invalid_client", "client_assertion is not a JWT", 401);
        const clientId = body.client_id || peeked.payload.sub || peeked.payload.iss;
        if (typeof clientId !== "string") throw new OAuthError("invalid_client", "client_assertion names no client", 401);

        const oauthClient = await resolveClient(clientId);
        if (!oauthClient) throw new OAuthError("invalid_client", "Unknown client", 401);
        if (!oauthClient.jwks && !oauthClient.jwks_uri) {
            throw new OAuthError("invalid_client", "Client has no published keys for private_key_jwt", 401);
        }
        await verifyClientAssertion({ assertion: body.client_assertion, oauthClient, audiences, loadKeys: loadClientKeys });
        return oauthClient;
    }

    const { clientId, secret, viaBasic } = readClientCredentials(req);
    if (!clientId) throw new OAuthError("invalid_client", "client_id is required", 401);

    const oauthClient = await resolveClient(clientId);
    if (!oauthClient) throw new OAuthError("invalid_client", "Unknown client", 401, viaBasic);

    if (oauthClient.client_secret_hash) {
        if (typeof secret !== "string" || !safeEqualHex(oauthClient.client_secret_hash, sha256hex(secret))) {
            throw new OAuthError("invalid_client", "Client authentication failed", 401, viaBasic);
        }
    } else if (
        oauthClient.token_endpoint_auth_method === "private_key_jwt" &&
        !(oauthClient.auth_methods_supported || []).includes("none")
    ) {
        throw new OAuthError("invalid_client", "This client must authenticate with private_key_jwt", 401);
    }
    return oauthClient;
}

/** What the consent screen shows: the client's chosen name, and where the code will actually go. */
function describeClient(oauthClient, redirectUri) {
    let redirectHost = redirectUri;
    try {
        const url = new URL(redirectUri);
        redirectHost = url.protocol === "http:" || url.protocol === "https:" ? url.host : `${url.protocol}//`;
    } catch (_) {
        // keep the raw value
    }
    return {
        client_name: oauthClient.client_name || (oauthClient.metadata_document ? new URL(oauthClient.client_id).host : "An MCP client"),
        client_uri: oauthClient.client_uri || null,
        redirect_host: redirectHost,
    };
}

module.exports = {
    registerClient,
    resolveClient,
    resolveRedirectUri,
    authenticateClient,
    touchClient,
    describeClient,
    // exported for tests
    redirectUriProblem,
    redirectUriMatches,
    isMetadataDocumentId,
    isPublicAddress,
};
