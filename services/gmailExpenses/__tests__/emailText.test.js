const test = require("node:test");
const assert = require("node:assert/strict");
const { prepareEmailText } = require("../emailText");

test("HTML becomes readable text; scripts, styles and hidden text are dropped", () => {
    const html = `<html><head><title>T</title><style>.a{}</style></head><body>
      <span style="display:none;font-size:0">preheader junk</span>
      <table><tr><td>Amount</td><td>INR&nbsp;78.40</td></tr><tr><td>Available limit</td><td>INR 71,555.37</td></tr></table>
      <p>Thank&nbsp;you</p><script>alert(1)</script><img src="https://t.example/p.gif"></body></html>`;
    const t = prepareEmailText({ html });
    assert.ok(t.modelText.includes("Amount INR 78.40"), t.modelText);
    assert.ok(t.modelText.includes("Available limit INR 71,555.37"));
    assert.ok(!t.modelText.includes("preheader"));
    assert.ok(!t.modelText.includes("alert(1)"));
});

test("plain part preferred when it has content", () => {
    const t = prepareEmailText({ plain: "Rs 450 debited from a/c XX1234 to swiggy@icici", html: "<p>other</p>" });
    assert.equal(t.modelText, "Rs 450 debited from a/c XX1234 to swiggy@icici");
});

test("Cyrillic/Greek lookalikes are flagged; Indian scripts are not", () => {
    assert.equal(prepareEmailText({ plain: "Your ОТР is 1234" }).confusable, true);
    assert.equal(prepareEmailText({ plain: "आपके खाते से Rs.500 डेबिट" }).confusable, false);
});

test("output is capped", () => {
    assert.ok(prepareEmailText({ plain: "a ".repeat(100000) }).plain.length <= 20000);
});
