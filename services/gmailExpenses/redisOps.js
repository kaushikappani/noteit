/** Small Redis helpers: one-time values, locks with owner tokens, counters, cooldowns. */
const client = require("../../middleware/redis");
const { randomToken } = require("../../oauth/util");

// GET + DEL in one step (Lua: GETDEL needs Redis 6.2+, MULTI is missing from the legacy client's v4 API).
const TAKE_SCRIPT = "local v = redis.call('GET', KEYS[1]) if v then redis.call('DEL', KEYS[1]) end return v";
// Delete the lock only if we still own it — never a lock another run took after ours expired.
const RELEASE_SCRIPT = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";

async function putJson(key, value, ttlSeconds) {
    await client.v4.set(key, JSON.stringify(value), { EX: ttlSeconds });
}

async function takeJson(key) {
    const raw = await client.v4.sendCommand(["EVAL", TAKE_SCRIPT, "1", key]);
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch (_) {
        return null;
    }
}

async function acquireLock(key, ttlMs) {
    const token = randomToken(16);
    const ok = await client.v4.set(key, token, { NX: true, PX: ttlMs });
    return ok === "OK" ? { key, token } : null;
}

async function releaseLock(lock) {
    if (!lock) return;
    await client.v4.sendCommand(["EVAL", RELEASE_SCRIPT, "1", lock.key, lock.token]);
}

async function del(key) {
    await client.v4.del(key);
}

async function exists(key) {
    return (await client.v4.exists(key)) === 1;
}

/** Allow once per window. @returns {{ ok: true } | { ok: false, retryAfter: number }} */
async function cooldown(key, seconds) {
    const ok = await client.v4.set(key, "1", { NX: true, EX: seconds });
    if (ok === "OK") return { ok: true };
    const ttl = await client.v4.ttl(key);
    return { ok: false, retryAfter: ttl > 0 ? ttl : seconds };
}

/** INCR with an expiry set on first use. */
async function incrWithin(key, ttlSeconds) {
    const n = await client.v4.incr(key);
    if (n === 1) await client.v4.expire(key, ttlSeconds);
    return n;
}

module.exports = { putJson, takeJson, acquireLock, releaseLock, del, exists, cooldown, incrWithin };
