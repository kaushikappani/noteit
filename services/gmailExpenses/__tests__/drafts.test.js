const test = require("node:test");
const assert = require("node:assert/strict");
const { buildDraft, thresholdsFrom, DEFAULT_THRESHOLDS } = require("../drafts");

const ctx = {
    emailDate: new Date("2026-12-08T10:00:00+05:30"),
    senderDomain: "hdfcbank.net",
    timeZone: "Asia/Kolkata",
    thresholds: DEFAULT_THRESHOLDS,
    personal: null,
};

const understood = (over = {}) => ({
    modelVersion: "test-v1",
    type: "EXPENSE",
    typeConfidence: 0.97,
    categories: [
        { label: "Needs", p: 0.05 }, { label: "Wants", p: 0.03 }, { label: "Food", p: 0.9 },
        { label: "Investments", p: 0.01 }, { label: "Others", p: 0.01 },
    ],
    entities: {
        TRANSACTION_AMOUNT: { text: "Rs.450.00", confidence: 0.98 },
        AVAILABLE_BALANCE: { text: "Rs.12,000.00", confidence: 0.97 },
        MERCHANT: { text: "SWIGGY", confidence: 0.95 },
        TRANSACTION_DATE: { text: "08-12-26", confidence: 0.96 },
        CARD_IDENTIFIER: { text: "XX9876", confidence: 0.9 },
    },
    embedding: [0.6, 0.8],
    truncated: false,
    ...over,
});

test("a confident debit becomes a draft with the amount, never the balance", () => {
    const { draft } = buildDraft(understood(), ctx);
    assert.equal(draft.cost, 450);
    assert.equal(draft.category, "Food");
    assert.equal(draft.description, "SWIGGY");
    assert.equal(draft.cardId, "XX9876");
    assert.equal(draft.date.toISOString(), "2026-12-08T00:00:00.000Z");
    assert.equal(draft.needsReview, false);
});

test("non-expense types never become drafts", () => {
    for (const type of ["INCOME", "REFUND", "REVERSAL", "FAILED_TRANSACTION", "PENDING_TRANSACTION", "STATEMENT", "NON_FINANCIAL", "MERCHANT_RECEIPT"]) {
        assert.deepEqual(buildDraft(understood({ type }), ctx), { reason: "not_expense" });
    }
});

test("low confidence or no amount → no draft", () => {
    assert.equal(buildDraft(understood({ typeConfidence: 0.3 }), ctx).reason, "low_type_confidence");
    const u = understood();
    delete u.entities.TRANSACTION_AMOUNT;
    assert.equal(buildDraft(u, ctx).reason, "no_amount");
    const v = understood();
    v.entities.MERCHANT.confidence = 0.2;
    assert.equal(buildDraft(v, ctx).reason, "low_extraction_confidence");
    const w = understood();
    w.entities.TRANSACTION_AMOUNT.text = "Rs.";
    assert.equal(buildDraft(w, ctx).reason, "amount_unreadable");
});

test("the user's own earlier choice overrides the model's category", () => {
    const { draft } = buildDraft(understood(), { ...ctx, personal: { category: "Needs", similarity: 0.95 } });
    assert.equal(draft.category, "Needs");
    const weak = buildDraft(understood(), { ...ctx, personal: { category: "Needs", similarity: 0.5 } }).draft;
    assert.equal(weak.category, "Food");
});

test("investments are always Investments; missing pieces flag review", () => {
    assert.equal(buildDraft(understood({ type: "INVESTMENT" }), ctx).draft.category, "Investments");
    const u = understood();
    delete u.entities.TRANSACTION_DATE;
    delete u.entities.MERCHANT;
    const { draft } = buildDraft(u, ctx);
    assert.equal(draft.needsReview, true);
    assert.equal(draft.description, "hdfcbank.net debit");
    assert.equal(draft.date.toISOString(), "2026-12-08T00:00:00.000Z"); // falls back to the email's day
});

test("bad thresholds in a manifest fall back to defaults", () => {
    assert.deepEqual(thresholdsFrom({ thresholds: { typeFloor: 7, review: "x" } }), DEFAULT_THRESHOLDS);
});
