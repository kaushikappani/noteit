/**
 * private_key_jwt client authentication (RFC 7523 §2.2, OIDC Core §9).
 *
 * The client proves who it is by signing a short-lived JWT with a key it
 * publishes (in its metadata's `jwks` or at `jwks_uri`). ChatGPT authenticates
 * this way: its client metadata document at https://chatgpt.com/oauth/client.json
 * declares `private_key_jwt` with RS256 keys at https://chatgpt.com/oauth/jwks.json.
 *
 * Verified with node:crypto directly rather than a JWT library, so the accepted
 * algorithms are exactly the list below and `alg: none` cannot slip through.
 */
const crypto = require("crypto");
const client = require("../middleware/redis");
const { OAuthError, sha256hex } = require("./util");

const ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

const JTI_PREFIX = "oauth_jti:";
const CLOCK_SKEW_S = 60;
// An assertion is meant to be minted per request; refuse long-lived ones so a
// leaked assertion is worthless quickly and the replay cache stays small.
const MAX_LIFETIME_S = 60 * 60;

const ALGORITHMS = {
    RS256: { hash: "sha256", kty: "RSA" },
    RS384: { hash: "sha384", kty: "RSA" },
    RS512: { hash: "sha512", kty: "RSA" },
    PS256: { hash: "sha256", kty: "RSA", pss: true },
    PS384: { hash: "sha384", kty: "RSA", pss: true },
    PS512: { hash: "sha512", kty: "RSA", pss: true },
    ES256: { hash: "sha256", kty: "EC", crv: "P-256" },
    ES384: { hash: "sha384", kty: "EC", crv: "P-384" },
    ES512: { hash: "sha512", kty: "EC", crv: "P-521" },
    EdDSA: { hash: null, kty: "OKP" },
};
const SUPPORTED_ALGS = Object.keys(ALGORITHMS);

function decodePart(part) {
    try {
        return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    } catch (_) {
        return null;
    }
}

/** Split and decode without verifying — only to learn which client is asking. */
function peekAssertion(assertion) {
    if (typeof assertion !== "string" || assertion.length > 8192) return null;
    const parts = assertion.split(".");
    if (parts.length !== 3) return null;
    const header = decodePart(parts[0]);
    const payload = decodePart(parts[1]);
    if (!header || !payload || typeof header !== "object" || typeof payload !== "object") return null;
    return { header, payload, signingInput: `${parts[0]}.${parts[1]}`, signature: Buffer.from(parts[2], "base64url") };
}

function verifySignature({ header, signingInput, signature }, jwk) {
    const spec = ALGORITHMS[header.alg];
    if (!spec || jwk.kty !== spec.kty) return false;
    if (spec.crv && jwk.crv !== spec.crv) return false;
    if (jwk.alg && jwk.alg !== header.alg) return false;
    if (jwk.use && jwk.use !== "sig") return false;

    let key;
    try {
        const { kty, n, e, crv, x, y } = jwk;
        key = crypto.createPublicKey({ key: { kty, n, e, crv, x, y }, format: "jwk" });
    } catch (_) {
        return false;
    }

    const data = Buffer.from(signingInput);
    try {
        if (spec.kty === "OKP") return crypto.verify(null, data, key, signature);
        if (spec.kty === "EC") return crypto.verify(spec.hash, data, { key, dsaEncoding: "ieee-p1363" }, signature);
        if (spec.pss) {
            return crypto.verify(spec.hash, data, {
                key,
                padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
                saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
            }, signature);
        }
        return crypto.verify(spec.hash, data, key, signature);
    } catch (_) {
        return false;
    }
}

function audienceList(aud) {
    if (typeof aud === "string") return [aud];
    if (Array.isArray(aud)) return aud.filter((a) => typeof a === "string");
    return [];
}

/**
 * Verify a client assertion for `oauthClient`.
 *
 * `loadKeys(oauthClient, { refresh })` returns the client's JWK set; it is
 * called again with refresh=true once when no key matches, so a client that
 * rotated its keys is not locked out by our cache.
 * `audiences` are the values `aud` may hold: our issuer and endpoint URLs.
 */
async function verifyClientAssertion({ assertion, oauthClient, audiences, loadKeys }) {
    const fail = (why) => new OAuthError("invalid_client", `Client assertion rejected: ${why}`, 401);

    const jwt = peekAssertion(assertion);
    if (!jwt) throw fail("malformed JWT");
    const { header, payload } = jwt;

    if (!SUPPORTED_ALGS.includes(header.alg)) throw fail(`unsupported alg ${header.alg}`);
    const pinned = oauthClient.token_endpoint_auth_signing_alg;
    if (pinned && header.alg !== pinned) throw fail(`alg must be ${pinned}`);

    // Signature first: nothing in the payload is trustworthy until it checks out.
    const pick = (keys) =>
        (keys || []).filter((k) => k && typeof k === "object" && (!header.kid || k.kid === header.kid));
    let candidates = pick(await loadKeys(oauthClient, { refresh: false }));
    if (candidates.length === 0) candidates = pick(await loadKeys(oauthClient, { refresh: true }));
    if (candidates.length === 0) throw fail(header.kid ? `no published key with kid ${header.kid}` : "client has no keys");
    if (!candidates.some((jwk) => verifySignature(jwt, jwk))) throw fail("bad signature");

    if (payload.iss !== oauthClient.client_id || payload.sub !== oauthClient.client_id) {
        throw fail("iss and sub must both be the client_id");
    }
    if (!audienceList(payload.aud).some((a) => audiences.includes(a.replace(/\/+$/, "")))) {
        throw fail("aud does not name this authorization server");
    }

    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== "number") throw fail("exp is required");
    if (payload.exp + CLOCK_SKEW_S < now) throw fail("expired");
    if (typeof payload.nbf === "number" && payload.nbf - CLOCK_SKEW_S > now) throw fail("not yet valid");
    if (typeof payload.iat === "number" && payload.iat - CLOCK_SKEW_S > now) throw fail("issued in the future");
    const issuedAt = typeof payload.iat === "number" ? payload.iat : now;
    if (payload.exp - issuedAt > MAX_LIFETIME_S) throw fail("lifetime too long");

    // Single use (RFC 7523 §3 item 7): remember the jti until the assertion expires.
    if (typeof payload.jti !== "string" || !payload.jti || payload.jti.length > 256) throw fail("jti is required");
    const ttlMs = Math.max(1000, (payload.exp + CLOCK_SKEW_S - now) * 1000);
    const fresh = await client.v4.set(JTI_PREFIX + sha256hex(`${oauthClient.client_id}\n${payload.jti}`), "1", { NX: true, PX: ttlMs });
    if (fresh !== "OK") throw fail("assertion already used");
}

module.exports = { ASSERTION_TYPE, SUPPORTED_ALGS, peekAssertion, verifyClientAssertion };
