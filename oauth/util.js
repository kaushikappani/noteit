const crypto = require("crypto");

/**
 * An OAuth protocol error (RFC 6749 §4.1.2.1 / §5.2, RFC 7591 §3.2.2).
 * `error` is the registered code clients branch on; `description` is for humans.
 */
class OAuthError extends Error {
    constructor(error, description, status = 400, basicChallenge = false) {
        super(description || error);
        this.error = error;
        this.description = description;
        this.status = status;
        this.basicChallenge = basicChallenge;
    }
}

function sha256hex(value) {
    return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function base64urlSha256(value) {
    return crypto.createHash("sha256").update(String(value)).digest("base64url");
}

function randomToken(bytes = 32) {
    return crypto.randomBytes(bytes).toString("base64url");
}

function safeEqualHex(a, b) {
    const x = Buffer.from(String(a), "hex");
    const y = Buffer.from(String(b), "hex");
    return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function safeEqualString(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Append query parameters to a redirect URI without disturbing the ones it already has. */
function withQuery(uri, params) {
    const url = new URL(uri);
    for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
    }
    return url.toString();
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

module.exports = {
    OAuthError,
    sha256hex,
    base64urlSha256,
    randomToken,
    safeEqualHex,
    safeEqualString,
    withQuery,
    escapeHtml,
};
