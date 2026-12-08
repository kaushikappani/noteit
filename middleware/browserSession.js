/**
 * Guards for routes that touch a user's Gmail link or Gmail-derived drafts.
 *
 * requireBrowserSession — only the noteit website/app (login:web / login:mobile
 *   tokens). AI clients connected over MCP authenticate through the same
 *   `protect`, and must not be able to link, delink, sync or accept on a
 *   user's behalf. Fails closed when the slot is unknown.
 * requireJson — state-changing requests must be JSON. A cross-site HTML form can
 *   only send urlencoded/multipart/text bodies, and a cross-site fetch with a
 *   JSON body needs a CORS preflight that cookies can't pass.
 * rejectCrossSite — browsers label cross-site requests with Sec-Fetch-Site.
 * userRateLimit — per-user counters in Redis (the global limiter can't tell
 *   users apart behind Render's proxy).
 */
const client = require("./redis");

function requireBrowserSession(req, res, next) {
    if (req.authVia === "web" || req.authVia === "mobile") return next();
    return res.status(403).json({ message: "This can only be done from the noteit app or website." });
}

function requireJson(req, res, next) {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS" || req.method === "DELETE") return next();
    if (!req.is("application/json")) return res.status(415).json({ message: "Content-Type must be application/json" });
    return next();
}

function rejectCrossSite(req, res, next) {
    if (String(req.get("sec-fetch-site") || "").toLowerCase() === "cross-site") {
        return res.status(403).json({ message: "Cross-site request refused" });
    }
    return next();
}

function userRateLimit({ name, max, windowSeconds }) {
    return async function limit(req, res, next) {
        try {
            const key = `rl:${name}:${String(req.user._id)}`;
            const n = await client.v4.incr(key);
            if (n === 1) await client.v4.expire(key, windowSeconds);
            if (n > max) {
                const ttl = await client.v4.ttl(key);
                res.set("Retry-After", String(ttl > 0 ? ttl : windowSeconds));
                return res.status(429).json({ message: "Too many requests, please wait a moment", retryAfterSeconds: ttl > 0 ? ttl : windowSeconds });
            }
            return next();
        } catch (_) {
            return next(); // Redis trouble should not lock users out
        }
    };
}

/** protect + every guard above, for routers that are browser-only. */
const browserOnly = [rejectCrossSite, requireBrowserSession, requireJson];

module.exports = { requireBrowserSession, requireJson, rejectCrossSite, userRateLimit, browserOnly };
