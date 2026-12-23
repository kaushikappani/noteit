/**
 * MCP connections: one entry per AI app a user has signed in to Noteit with,
 * so the Profile page can list them and disconnect any one of them.
 *
 *   mcp_conn:<userId>       hash  connId -> { id, kind, clientId, clientName, clientUri, access, createdAt, expiresAt }
 *   mcp_conn_seen:<userId>  hash  connId -> last time a token of it was used (ms)
 *
 * kind "oauth"  — a client that signed in through /oauth (ChatGPT, Claude, …);
 *                 one connection per authorization, surviving token refreshes.
 * kind "device" — the start_login / check_login browser flow.
 *
 * `access` is what the app may do, enforced on every tool call (mcp-server/src/access.js):
 * "read", "write" (add and edit) or "full" (also delete and share). New connections get "write"
 * unless the user picks otherwise; ones made before levels existed have none and count as "full".
 *
 * Every grant and refresh token carries its connId, and both the grant store
 * and the refresh endpoint check the connection still exists before honouring
 * them. Disconnecting is therefore just deleting the entry: every token of that
 * connection stops working at its next check (within a minute for an MCP
 * session that is open right now), without having to track the tokens down.
 */
const crypto = require("crypto");
const client = require("./redis");

const CONN_PREFIX = "mcp_conn:";
const SEEN_PREFIX = "mcp_conn_seen:";
// The hashes outlive their longest member; entries expire individually by `expiresAt`.
const KEY_TTL_MS = 400 * 24 * 60 * 60 * 1000;
// Writing "last used" on every token check would be a Redis write per request.
const SEEN_RESOLUTION_MS = 5 * 60 * 1000;

const ACCESS_LEVELS = ["read", "write", "full"];
const isAccess = (v) => ACCESS_LEVELS.includes(v);

const isUserId = (id) => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id);
const isConnId = (id) => typeof id === "string" && /^mc_[A-Za-z0-9_-]{16,40}$/.test(id);

function parse(raw) {
    try {
        return raw ? JSON.parse(raw) : null;
    } catch (_) {
        return null;
    }
}

async function createConnection(userId, { kind, clientId = null, clientName = null, clientUri = null, access, expiresAt }) {
    userId = String(userId);
    if (!isUserId(userId)) throw new Error("Invalid user id for MCP connection");
    const id = `mc_${crypto.randomBytes(16).toString("base64url")}`;
    const now = Date.now();
    const record = { id, kind, clientId, clientName, clientUri, access: isAccess(access) ? access : "write", createdAt: now, expiresAt: expiresAt || now + KEY_TTL_MS };
    await client.v4.hSet(CONN_PREFIX + userId, id, JSON.stringify(record));
    await client.v4.hSet(SEEN_PREFIX + userId, id, String(now));
    await client.v4.pExpire(CONN_PREFIX + userId, KEY_TTL_MS);
    await client.v4.pExpire(SEEN_PREFIX + userId, KEY_TTL_MS);
    return id;
}

/** The connection, or null when it was disconnected or has expired. */
async function getConnection(userId, connId) {
    userId = String(userId);
    if (!isUserId(userId) || !isConnId(connId)) return null;
    const record = parse(await client.v4.hGet(CONN_PREFIX + userId, connId));
    if (!record) return null;
    if (record.expiresAt && record.expiresAt <= Date.now()) {
        await removeConnection(userId, connId);
        return null;
    }
    return record;
}

/** Change what a connection may do. Open MCP sessions pick it up within a minute. */
async function setAccess(userId, connId, access) {
    if (!isAccess(access)) return false;
    const record = await getConnection(userId, connId);
    if (!record) return false;
    await client.v4.hSet(CONN_PREFIX + String(userId), connId, JSON.stringify({ ...record, access }));
    return true;
}

async function touchConnection(userId, connId) {
    userId = String(userId);
    if (!isUserId(userId) || !isConnId(connId)) return;
    const last = Number(await client.v4.hGet(SEEN_PREFIX + userId, connId)) || 0;
    if (Date.now() - last > SEEN_RESOLUTION_MS) {
        await client.v4.hSet(SEEN_PREFIX + userId, connId, String(Date.now()));
    }
}

/** A refresh pushes the connection's expiry out with the new refresh token. */
async function extendConnection(userId, connId, expiresAt) {
    const record = await getConnection(userId, connId);
    if (!record) return false;
    record.expiresAt = Math.max(record.expiresAt || 0, expiresAt);
    await client.v4.hSet(CONN_PREFIX + String(userId), connId, JSON.stringify(record));
    await client.v4.pExpire(CONN_PREFIX + String(userId), KEY_TTL_MS);
    await client.v4.pExpire(SEEN_PREFIX + String(userId), KEY_TTL_MS);
    await touchConnection(userId, connId);
    return true;
}

async function listConnections(userId) {
    userId = String(userId);
    if (!isUserId(userId)) return [];
    const [all, seen] = await Promise.all([
        client.v4.hGetAll(CONN_PREFIX + userId),
        client.v4.hGetAll(SEEN_PREFIX + userId),
    ]);
    const now = Date.now();
    const live = [];
    for (const [id, raw] of Object.entries(all || {})) {
        const record = parse(raw);
        if (!record || (record.expiresAt && record.expiresAt <= now)) {
            await removeConnection(userId, id);
            continue;
        }
        live.push({ ...record, access: record.access || "full", lastUsedAt: Number((seen || {})[id]) || record.createdAt });
    }
    return live.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

async function removeConnection(userId, connId) {
    userId = String(userId);
    if (!isUserId(userId) || typeof connId !== "string") return false;
    const removed = await client.v4.hDel(CONN_PREFIX + userId, connId);
    await client.v4.hDel(SEEN_PREFIX + userId, connId);
    return removed > 0;
}

async function removeAllConnections(userId) {
    userId = String(userId);
    if (!isUserId(userId)) return;
    await client.v4.del([CONN_PREFIX + userId, SEEN_PREFIX + userId]);
}

module.exports = {
    isAccess,
    setAccess,
    createConnection,
    getConnection,
    touchConnection,
    extendConnection,
    listConnections,
    removeConnection,
    removeAllConnections,
    isConnId,
};
