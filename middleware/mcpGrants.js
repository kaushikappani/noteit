/**
 * Redis-backed store for durable MCP logins.
 *
 * See mcp-server/src/grants.js for what a grant is and why it exists. The short
 * version: the MCP session map lives in process memory, this app runs on a plan
 * that stops the process whenever it goes idle, and until now the user's JWT
 * lived only in that map. Every cold start was a silent mass logout. Redis is
 * already here holding the login tokens, so the grant goes there too and the
 * login stops caring how many times the web service restarts.
 *
 * Stored under sha256(key), so a Redis dump yields no usable credentials — the
 * only copy of the key itself is the one the client kept.
 *
 * Every grant belongs to an MCP connection (middleware/mcpConnections.js), the
 * thing the Profile page lists and can disconnect. A grant whose connection is
 * gone does not load.
 */
const jwt = require("jsonwebtoken");
const client = require("./redis");
const connections = require("./mcpConnections");

const KEY_PREFIX = "mcp_grant:";
// Owned by oauth/tokens.js; named here only so deleting a grant can take its
// refresh token with it.
const REFRESH_PREFIX = "oauth_refresh:";
// Long enough to hold a key nobody would want truncated, short enough that a
// junk Authorization header can't be used to write a huge Redis key.
const MAX_HASH_LEN = 128;

// The Profile page tags these "Browser sign-in"; the name doesn't need to repeat it.
const DEVICE_CLIENT_NAME = "AI assistant";

function redisKey(hash) {
    return `${KEY_PREFIX}${hash}`;
}

/** sha256 hex, and nothing else — this string goes straight into a Redis key. */
function isHash(hash) {
    return typeof hash === "string" && hash.length <= MAX_HASH_LEN && /^[a-f0-9]{64}$/.test(hash);
}

/** The account a grant acts for: recorded on newer grants, otherwise read from the JWT it wraps. */
function userIdOf(record) {
    if (record.userId) return String(record.userId);
    const decoded = record.token ? jwt.decode(record.token) : null;
    return decoded && decoded.id ? String(decoded.id) : null;
}

async function getJson(key) {
    const raw = await client.v4.get(key);
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch (_) {
        return null;
    }
}

/** Rewrite a record without changing how long it has left. */
async function rewrite(key, record) {
    const ttl = await client.v4.pTTL(key);
    if (ttl > 0) await client.v4.set(key, JSON.stringify(record), { PX: ttl });
}

/**
 * Give a grant issued before connections existed one now, so it shows up on
 * the Profile page and can be disconnected. An OAuth grant shares it with its
 * refresh token, so the pair stays one connection rather than becoming two.
 */
async function attachConnection(hash, record) {
    const userId = userIdOf(record);
    if (!userId) return record;

    let connId = null;
    let refresh = null;
    if (record.oauth && isHash(record.refreshHash)) {
        refresh = await getJson(REFRESH_PREFIX + record.refreshHash);
        if (refresh && refresh.connId) connId = refresh.connId;
    }
    if (!connId) {
        const ttl = await client.v4.pTTL(redisKey(hash));
        connId = await connections.createConnection(userId, {
            kind: record.oauth ? "oauth" : "device",
            clientId: record.clientId || null,
            clientName: record.oauth ? null : DEVICE_CLIENT_NAME,
            // OAuth: as long as its refresh token can live. Device flow: the grant itself.
            access: "full", // signed in before access levels existed: keeps what it had
            expiresAt: Date.now() + (record.oauth ? 365 * 24 * 60 * 60 * 1000 : Math.max(ttl, 0)),
        });
    }

    const updated = { ...record, userId, connId };
    await rewrite(redisKey(hash), updated);
    if (refresh && !refresh.connId) await rewrite(REFRESH_PREFIX + record.refreshHash, { ...refresh, connId });
    return updated;
}

function createRedisGrantStore() {
    return {
        durable: true,

        async save(hash, record, ttlMs) {
            if (!isHash(hash)) throw new Error("Invalid grant hash");
            let toStore = record;
            // check_login grants arrive from mcp-server/, which knows nothing
            // about users or connections — attach both here.
            if (!record.connId) {
                const userId = userIdOf(record);
                if (userId) {
                    const connId = await connections.createConnection(userId, {
                        kind: record.oauth ? "oauth" : "device",
                        clientId: record.clientId || null,
                        clientName: record.oauth ? null : DEVICE_CLIENT_NAME,
                        expiresAt: Date.now() + ttlMs,
                    });
                    toStore = { ...record, userId, connId };
                }
            }
            await client.v4.set(redisKey(hash), JSON.stringify(toStore), { PX: ttlMs });
        },

        async load(hash) {
            if (!isHash(hash)) return null;
            const raw = await client.v4.get(redisKey(hash));
            if (!raw) return null;
            let record;
            try {
                record = JSON.parse(raw);
            } catch (_) {
                // Corrupt entry: drop it rather than wedging the client on it forever.
                await client.v4.del(redisKey(hash));
                return null;
            }

            if (!record.connId) record = await attachConnection(hash, record);
            if (record.connId) {
                const live = await connections.getConnection(record.userId, record.connId);
                if (!live) {
                    // Disconnected from the Profile page (or expired): this token is dead.
                    await client.v4.del(redisKey(hash));
                    return null;
                }
                await connections.touchConnection(record.userId, record.connId);
                // For the MCP session: who this is and what it may do. Not stored with the grant.
                return { ...record, access: live.access || "full", agentName: live.kind === "oauth" ? live.clientName : null };
            }
            return record;
        },

        async delete(hash) {
            if (!isHash(hash)) return;
            const raw = await client.v4.get(redisKey(hash));
            await client.v4.del(redisKey(hash));
            let record = {};
            try {
                record = JSON.parse(raw || "{}");
            } catch (_) {
                // nothing linked
            }
            // An OAuth access token carries the refresh token it was issued
            // with. Revoke that too, or a client told it is logged out could
            // just refresh its way back in.
            if (isHash(record.refreshHash)) await client.v4.del(REFRESH_PREFIX + record.refreshHash);
            // Logging out ends the whole connection, so it leaves the Profile list too.
            if (record.connId && record.userId) await connections.removeConnection(record.userId, record.connId);
        },
    };
}

module.exports = { createRedisGrantStore };
