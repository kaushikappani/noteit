const test = require("node:test");
const assert = require("node:assert/strict");
const { fromGoogleError, describe, GmailSyncError } = require("../errors");
const { validateExpenseInput } = require("../../../functions/validateExpense");
const { validRedirectUri } = require("../config");

// Shaped like a gaxios error: the request config carries the bearer token and
// the token-exchange body carries the client secret, code and PKCE verifier.
function gaxiosLike(status, data) {
    const err = new Error("Request failed with status code " + status);
    err.config = {
        headers: { Authorization: "Bearer ya29.LIVE-ACCESS-TOKEN" },
        data: "client_secret=SECRET&code=4/CODE&code_verifier=VERIFIER",
    };
    err.response = { status, data, config: err.config };
    return err;
}

test("Google errors become codes with no trace of secrets", () => {
    const cases = [
        [gaxiosLike(400, { error: "invalid_grant" }), "revoked"],
        [gaxiosLike(401, {}), "revoked"],
        [gaxiosLike(429, {}), "rate_limited"],
        [gaxiosLike(403, { error: { errors: [{ reason: "userRateLimitExceeded" }] } }), "rate_limited"],
        [gaxiosLike(503, {}), "google_unavailable"],
        [Object.assign(new Error("socket"), { code: "ECONNRESET" }), "network"],
    ];
    for (const [raw, code] of cases) {
        const e = fromGoogleError(raw);
        assert.ok(e instanceof GmailSyncError);
        assert.equal(e.code, code);
        assert.equal(e.cause, undefined);
        const everything = JSON.stringify({ e, msg: e.message, stack: e.stack, line: describe(e), keys: Object.keys(e) });
        for (const secret of ["ya29", "Bearer", "SECRET", "4/CODE", "VERIFIER"]) assert.ok(!everything.includes(secret), secret);
    }
});

test("redirect URI must be the static callback page", () => {
    assert.equal(validRedirectUri("https://noteit.example.com/gmail-callback.html"), true);
    assert.equal(validRedirectUri("http://localhost:3000/gmail-callback.html"), true);
    assert.equal(validRedirectUri("http://noteit.example.com/gmail-callback.html"), false);
    assert.equal(validRedirectUri("https://noteit.example.com/expensetracker"), false);
    assert.equal(validRedirectUri("https://noteit.example.com/gmail-callback.html?next=x"), false);
});

test("strict draft validation", () => {
    const ok = validateExpenseInput({ cost: "450.555", category: "Food", description: " Swiggy ", date: "2026-12-08" }, { strict: true });
    assert.deepEqual(ok.value, { cost: 450.56, category: "Food", description: "Swiggy", date: "2026-12-08" });
    assert.ok(validateExpenseInput({ cost: -5, category: "Food", description: "x", date: "2026-12-08" }, { strict: true }).error);
    assert.ok(validateExpenseInput({ cost: 5, category: "Travel", description: "x", date: "2026-12-08" }, { strict: true }).error);
    assert.ok(validateExpenseInput({ cost: 5, category: "Food", description: "x".repeat(81), date: "2026-12-08" }, { strict: true }).error);
    assert.ok(validateExpenseInput({ cost: 5, category: "Food", description: "x", date: "2999-01-01" }, { strict: true }).error);
    assert.ok(validateExpenseInput({ cost: true, category: "Food", description: "x", date: "2026-12-08" }, { strict: true }).error);
    assert.deepEqual(validateExpenseInput({ category: "Needs" }, { strict: true, partial: true }).value, { category: "Needs" });
});

test("legacy /add rules are unchanged apart from length caps", () => {
    assert.ok(validateExpenseInput({ cost: "abc" }).error);
    assert.ok(validateExpenseInput({ cost: 5, date: "nope" }).error);
    assert.deepEqual(validateExpenseInput({ cost: -20, category: "Travel", description: "refund" }).value, { cost: -20, category: "Travel", description: "refund" });
    assert.ok(validateExpenseInput({ cost: 5, description: "x".repeat(1001) }).error);
});
