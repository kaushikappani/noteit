/**
 * Errors that are safe to log.
 *
 * googleapis/gaxios errors carry the full request config: the live
 * `Authorization: Bearer …` header (gaxios 6.1 only redacts a header named
 * "authentication"), and for token exchanges the client secret, code and PKCE
 * verifier in the body. Every Google call in this feature goes through
 * fromGoogleError(), which keeps only a code and an HTTP status and never
 * attaches the original error as `cause`.
 */
class GmailSyncError extends Error {
    constructor(code, { status = null, retryable = false } = {}) {
        super(code);
        this.name = "GmailSyncError";
        this.code = code;
        this.status = status;
        this.retryable = retryable;
    }
}

const NETWORK_CODES = new Set(["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "ECONNABORTED"]);

function fromGoogleError(err, fallbackCode = "google_error") {
    if (err instanceof GmailSyncError) return err;
    const status = Number(err && err.response && err.response.status) || null;
    const data = err && err.response && err.response.data;
    const oauthError = data && typeof data === "object" && typeof data.error === "string" ? data.error : null;

    if (oauthError === "invalid_grant") return new GmailSyncError("revoked", { status });
    if (oauthError === "invalid_client" || oauthError === "unauthorized_client") {
        return new GmailSyncError("client_misconfigured", { status });
    }
    if (status === 401) return new GmailSyncError("revoked", { status });
    if (status === 429) return new GmailSyncError("rate_limited", { status, retryable: true });
    if (status === 403) {
        // Gmail reports per-user rate limits as 403 rateLimitExceeded/userRateLimitExceeded.
        const reason = data && data.error && Array.isArray(data.error.errors) && data.error.errors[0]
            ? String(data.error.errors[0].reason || "")
            : "";
        if (/rateLimit/i.test(reason)) return new GmailSyncError("rate_limited", { status, retryable: true });
        return new GmailSyncError("forbidden", { status });
    }
    if (status && status >= 500) return new GmailSyncError("google_unavailable", { status, retryable: true });
    if (status === 404) return new GmailSyncError("not_found", { status });
    if (err && NETWORK_CODES.has(err.code)) return new GmailSyncError("network", { retryable: true });
    return new GmailSyncError(fallbackCode, { status });
}

/** A log line that can never contain a token, header, subject or body. */
function describe(err) {
    if (!err) return "unknown";
    if (err instanceof GmailSyncError) return `${err.code}${err.status ? `/${err.status}` : ""}`;
    if (err.name === "SecretBoxError") return `secretbox:${err.code}`;
    return err.name || "Error";
}

module.exports = { GmailSyncError, fromGoogleError, describe };
