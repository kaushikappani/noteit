const test = require("node:test");
const assert = require("node:assert/strict");
const d = require("../ml/decode");

const LABELS = ["O", "B-TRANSACTION_AMOUNT", "I-TRANSACTION_AMOUNT", "B-AVAILABLE_CREDIT_LIMIT", "I-AVAILABLE_CREDIT_LIMIT"];
const onehot = (k, p = 0.9) => LABELS.map((_, i) => (i === k ? p : (1 - p) / (LABELS.length - 1)));

test("BIO decoding keeps amount and credit limit apart", () => {
    // [CLS] INR 78.40 ... limit INR 71,555.37 [SEP]
    const offsets = [null, [0, 3], [4, 6], [6, 7], [7, 9], [10, 15], [16, 19], [20, 22], [22, 23], [23, 26], [26, 27], [27, 29], null];
    const tokenProbs = [null, onehot(1), onehot(2), onehot(2), onehot(2), onehot(0), onehot(3), onehot(4), onehot(4), onehot(4), onehot(4), onehot(4), null];
    const spans = d.decodeEntities({ offsets, tokenProbs, labels: LABELS });
    assert.equal(spans.length, 2);
    assert.deepEqual([spans[0].type, spans[0].start, spans[0].end], ["TRANSACTION_AMOUNT", 0, 9]);
    assert.deepEqual([spans[1].type, spans[1].start, spans[1].end], ["AVAILABLE_CREDIT_LIMIT", 16, 29]);
    assert.ok(Math.abs(spans[0].confidence - 0.9) < 1e-9);
});

test("a stray I- tag starts a span; special tokens end spans", () => {
    const offsets = [null, [0, 2], null, [5, 7]];
    const spans = d.decodeEntities({ offsets, tokenProbs: [null, onehot(2), null, onehot(2)], labels: LABELS });
    assert.equal(spans.length, 2);
});

test("amount conversion of a tagged span", () => {
    assert.equal(d.amountFromSpan("INR 71,555.37"), 71555.37);
    assert.equal(d.amountFromSpan("Rs.1,23,456.00"), 123456);
    assert.equal(d.amountFromSpan("Rs.1,555/-"), 1555);
    assert.equal(d.amountFromSpan("₹ 78.40"), 78.4);
    assert.equal(d.amountFromSpan("Rs."), null);
    assert.equal(d.amountFromSpan("0.00"), null);
    assert.equal(d.amountFromSpan("1.2.3"), null);
});

test("date conversion stays near the email date", () => {
    const email = new Date("2026-12-08T10:00:00+05:30");
    assert.equal(d.dateFromSpan("08-Dec-26", email, "Asia/Kolkata"), "2026-12-08");
    assert.equal(d.dateFromSpan("07/12/2026", email, "Asia/Kolkata"), "2026-12-07");
    assert.equal(d.dateFromSpan("Dec 6, 2026", email, "Asia/Kolkata"), "2026-12-06");
    assert.equal(d.dateFromSpan("01-01-2020", email, "Asia/Kolkata"), null);
    assert.equal(d.dateFromSpan("not a date", email, "Asia/Kolkata"), null);
});

test("card ids keep only the last four digits", () => {
    assert.equal(d.cardIdFromSpan("XX1234"), "XX1234");
    assert.equal(d.cardIdFromSpan("4111 1111 1111 1234"), "XX1234");
    assert.equal(d.cardIdFromSpan("XX"), null);
});

test("labels are cleaned of links, long numbers and odd characters", () => {
    assert.equal(d.cleanText("SWIGGY https://evil.example/x <b>", 60), "SWIGGY b");
    assert.equal(d.cleanText("UPI/P2M/412345678901/ZOMATO LTD", 60), "UPI/P2M/ /ZOMATO LTD");
    assert.equal(d.cleanText("swiggy@icici", 60), "swiggy@icici");
    assert.equal(d.cleanText("A".repeat(100), 60).length, 60);
});

test("softmax and embeddings", () => {
    const p = d.softmax([1, 2, 3]);
    assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-9);
    assert.ok(d.softmax([1, 2], 10)[1] < d.softmax([1, 2], 1)[1]); // temperature flattens
    const e = d.poolEmbedding(new Float32Array([3, 4, 0, 0, 3, 4]), 2, 1, 2);
    assert.deepEqual(e, [0.6, 0.8]);
});
