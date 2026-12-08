const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");

const KEY_A = crypto.randomBytes(32).toString("base64");
const KEY_B = crypto.randomBytes(32).toString("base64");

function withKeys(env, fn) {
    const saved = {};
    for (const k of ["GMAIL_TOKEN_ENC_KEY", "GMAIL_TOKEN_ENC_KEY_VERSION", "GMAIL_TOKEN_ENC_KEYS_OLD"]) {
        saved[k] = process.env[k];
        if (env[k] === undefined) delete process.env[k];
        else process.env[k] = env[k];
    }
    try {
        return fn();
    } finally {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
}

const box = require("../secretBox");

test("round-trips for the same user", () => withKeys({ GMAIL_TOKEN_ENC_KEY: KEY_A }, () => {
    const sealed = box.encrypt("1//refresh-token", "user-1");
    assert.equal(box.decrypt(sealed, "user-1"), "1//refresh-token");
    assert.ok(!JSON.stringify(sealed).includes("refresh-token"));
}));

test("a blob copied to another user does not decrypt", () => withKeys({ GMAIL_TOKEN_ENC_KEY: KEY_A }, () => {
    const sealed = box.encrypt("secret", "user-1");
    assert.throws(() => box.decrypt(sealed, "user-2"), { code: "decrypt_failed" });
}));

test("tampered ciphertext or tag is rejected", () => withKeys({ GMAIL_TOKEN_ENC_KEY: KEY_A }, () => {
    const sealed = box.encrypt("secret", "u");
    const ct = Buffer.from(sealed.ct, "base64");
    ct[0] ^= 1;
    assert.throws(() => box.decrypt({ ...sealed, ct: ct.toString("base64") }, "u"), { code: "decrypt_failed" });
    const tag = Buffer.from(sealed.tag, "base64");
    tag[0] ^= 1;
    assert.throws(() => box.decrypt({ ...sealed, tag: tag.toString("base64") }, "u"), { code: "decrypt_failed" });
}));

test("relabelling the key version fails", () => withKeys({ GMAIL_TOKEN_ENC_KEY: KEY_A, GMAIL_TOKEN_ENC_KEYS_OLD: `2:${KEY_A}` }, () => {
    const sealed = box.encrypt("secret", "u");
    assert.equal(sealed.kv, 1);
    assert.throws(() => box.decrypt({ ...sealed, kv: 2 }, "u"), { code: "decrypt_failed" });
}));

test("rotation: old key still decrypts and is flagged for re-encryption", () => {
    const sealed = withKeys({ GMAIL_TOKEN_ENC_KEY: KEY_A }, () => box.encrypt("secret", "u"));
    withKeys({ GMAIL_TOKEN_ENC_KEY: KEY_B, GMAIL_TOKEN_ENC_KEY_VERSION: "2", GMAIL_TOKEN_ENC_KEYS_OLD: `1:${KEY_A}` }, () => {
        assert.equal(box.decrypt(sealed, "u"), "secret");
        assert.equal(box.needsRotation(sealed), true);
        assert.equal(box.needsRotation(box.encrypt("secret", "u")), false);
    });
});

test("missing or short key disables the feature", () => {
    withKeys({ GMAIL_TOKEN_ENC_KEY: undefined }, () => assert.equal(box.keyStatus().ok, false));
    withKeys({ GMAIL_TOKEN_ENC_KEY: crypto.randomBytes(16).toString("base64") }, () => assert.equal(box.keyStatus().ok, false));
    withKeys({ GMAIL_TOKEN_ENC_KEY: KEY_A }, () => assert.equal(box.keyStatus().ok, true));
});
