/**
 * End-to-end through the real inference path (tokenizer → onnxruntime → BIO
 * decoding → draft) using the tiny fake model in fixtures/fake-model, which
 * follows the same manifest/ONNX contract as a trained export.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "fixtures", "fake-model");
const sha = crypto.createHash("sha256").update(fs.readFileSync(path.join(DIR, "model.onnx"))).digest("hex");

let ortAvailable = true;
try {
    require.resolve("onnxruntime-node");
} catch (_) {
    ortAvailable = false;
}

const model = require("../ml/model");
const { understand } = require("../ml/understand");
const { buildDraft, thresholdsFrom } = require("../drafts");

function env(vars) {
    Object.assign(process.env, vars);
    model._reset();
}

test("refuses a model whose hash isn't pinned in production", { skip: !ortAvailable }, async () => {
    env({ GMAIL_MODEL_DIR: DIR, NODE_ENV: "production", GMAIL_MODEL_SHA256: "" });
    assert.equal(await model.ensureLoaded(), false);
});

test("refuses a model that doesn't match the pinned hash", { skip: !ortAvailable }, async () => {
    env({ GMAIL_MODEL_DIR: DIR, NODE_ENV: "production", GMAIL_MODEL_SHA256: "0".repeat(64) });
    assert.equal(await model.ensureLoaded(), false);
});

test("loads a pinned model and turns an alert into a draft", { skip: !ortAvailable }, async () => {
    env({ GMAIL_MODEL_DIR: DIR, NODE_ENV: "production", GMAIL_MODEL_SHA256: sha });
    assert.equal(await model.ensureLoaded(), true);

    const text = "Rs.450 debited to SWIGGY on 08-12-26. Avl Bal 12000. Card XX9876";
    const u = await understand(text);
    assert.equal(u.type, "EXPENSE");
    assert.equal(u.entities.TRANSACTION_AMOUNT.text, "Rs.450");
    assert.equal(u.entities.AVAILABLE_BALANCE.text, "12000");
    assert.equal(u.entities.MERCHANT.text, "SWIGGY");
    assert.equal(u.entities.TRANSACTION_DATE.text, "08-12-26");
    assert.equal(u.entities.CARD_IDENTIFIER.text, "XX9876");
    assert.ok(Array.isArray(u.embedding) && u.embedding.length > 0);

    const { draft } = buildDraft(u, {
        emailDate: new Date("2026-12-08T10:00:00+05:30"),
        senderDomain: "hdfcbank.net",
        timeZone: "Asia/Kolkata",
        thresholds: thresholdsFrom(model.getManifest()),
        personal: null,
    });
    assert.equal(draft.cost, 450);
    assert.equal(draft.category, "Food");
    assert.equal(draft.merchant, "SWIGGY");
    assert.equal(draft.cardId, "XX9876");
    assert.equal(draft.date.toISOString(), "2026-12-08T00:00:00.000Z");
    assert.equal(draft.modelVersion, "fake-test-model");
});

test("manifest validation rejects unsafe or mismatched manifests", () => {
    const good = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
    assert.equal(model.validateManifest(good), null);
    assert.ok(model.validateManifest({ ...good, onnxFile: "../../etc/passwd" }));
    assert.ok(model.validateManifest({ ...good, categoryLabels: ["Food", "Travel"] }));
    assert.ok(model.validateManifest({ ...good, typeLabels: ["INCOME"] }));
});
