/**
 * Encryption at rest for Google refresh tokens.
 *
 * AES-256-GCM with a random 96-bit IV. The additional authenticated data binds
 * each ciphertext to its key version AND to the noteit user it belongs to, so a
 * token blob copied onto another user's record (or relabelled with another key
 * version) fails authentication instead of decrypting.
 *
 * Keys live only in the environment:
 *   GMAIL_TOKEN_ENC_KEY          base64 of exactly 32 random bytes (current key)
 *   GMAIL_TOKEN_ENC_KEY_VERSION  integer version of that key (default 1)
 *   GMAIL_TOKEN_ENC_KEYS_OLD     optional "2:base64,1:base64" — decrypt-only keys
 *                                kept during a rotation; tokens are re-encrypted
 *                                under the current key on their next sync.
 *
 * Generate a key: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
 */
const crypto = require("crypto");

class SecretBoxError extends Error {
    constructor(code) {
        super(code);
        this.name = "SecretBoxError";
        this.code = code;
    }
}

function decodeKey(b64) {
    if (typeof b64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64.trim())) return null;
    const key = Buffer.from(b64.trim(), "base64");
    return key.length === 32 ? key : null;
}

function loadKeys() {
    const currentVersion = Number(process.env.GMAIL_TOKEN_ENC_KEY_VERSION || 1);
    const current = decodeKey(process.env.GMAIL_TOKEN_ENC_KEY || "");
    const keys = new Map();
    if (current && Number.isInteger(currentVersion) && currentVersion > 0) keys.set(currentVersion, current);

    for (const entry of String(process.env.GMAIL_TOKEN_ENC_KEYS_OLD || "").split(",")) {
        const [v, b64] = entry.split(":");
        const version = Number(v);
        const key = decodeKey(b64 || "");
        if (Number.isInteger(version) && version > 0 && key && !keys.has(version)) keys.set(version, key);
    }
    return { currentVersion, current, keys };
}

function keyStatus() {
    const { current, currentVersion } = loadKeys();
    if (!current) return { ok: false, reason: "GMAIL_TOKEN_ENC_KEY must be base64 of 32 random bytes" };
    if (!Number.isInteger(currentVersion) || currentVersion < 1) {
        return { ok: false, reason: "GMAIL_TOKEN_ENC_KEY_VERSION must be a positive integer" };
    }
    return { ok: true };
}

const aad = (version, userId) => Buffer.from(`gmail-refresh-token:v${version}:${String(userId)}`, "utf8");

function encrypt(plaintext, userId) {
    if (typeof plaintext !== "string" || !plaintext) throw new SecretBoxError("empty_plaintext");
    if (!userId) throw new SecretBoxError("missing_user");
    const { current, currentVersion } = loadKeys();
    if (!current) throw new SecretBoxError("no_key");

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", current, iv);
    cipher.setAAD(aad(currentVersion, userId));
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return {
        kv: currentVersion,
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        ct: ct.toString("base64"),
    };
}

function decrypt(box, userId) {
    if (!box || typeof box !== "object" || !box.ct || !box.iv || !box.tag) throw new SecretBoxError("malformed");
    const { keys } = loadKeys();
    const key = keys.get(Number(box.kv));
    if (!key) throw new SecretBoxError("unknown_key_version");
    try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64"));
        decipher.setAAD(aad(Number(box.kv), userId));
        decipher.setAuthTag(Buffer.from(box.tag, "base64"));
        return Buffer.concat([decipher.update(Buffer.from(box.ct, "base64")), decipher.final()]).toString("utf8");
    } catch (_) {
        // Wrong user, wrong key, or tampered blob — deliberately indistinguishable.
        throw new SecretBoxError("decrypt_failed");
    }
}

/** True when the blob was sealed with an older key and should be re-encrypted. */
function needsRotation(box) {
    const { currentVersion } = loadKeys();
    return !!box && Number(box.kv) !== currentVersion;
}

module.exports = { encrypt, decrypt, needsRotation, keyStatus, SecretBoxError };
