const test = require("node:test");
const assert = require("node:assert/strict");
const { checkAuthenticity, looksLikeOtp, parseFromDomain } = require("../guard");
const { prepareEmailText } = require("../emailText");

const goodAuth = (domain) =>
    `mx.google.com; dkim=pass header.i=@${domain} header.s=s1 header.b=AbC; spf=pass (google.com: domain of alerts@${domain} designates 1.2.3.4 as permitted sender) smtp.mailfrom=alerts@${domain}; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${domain}`;

test("genuine bank alert passes", () => {
    const r = checkAuthenticity({ from: ["HDFC Bank InstaAlerts <alerts@hdfcbank.net>"], authResults: [goodAuth("hdfcbank.net")] });
    assert.deepEqual(r, { ok: true, fromDomain: "hdfcbank.net" });
});

test("display-name spoof uses the real address's domain", () => {
    assert.equal(parseFromDomain(["\"alerts@hdfcbank.net\" <x@attacker.tld>"]), "attacker.tld");
    const r = checkAuthenticity({ from: ["\"alerts@hdfcbank.net\" <x@attacker.tld>"], authResults: [goodAuth("attacker.tld")] });
    assert.equal(r.fromDomain, "attacker.tld"); // authenticated as the attacker, never as the bank
});

test("forged second Authentication-Results header is ignored", () => {
    const r = checkAuthenticity({
        from: ["alerts@hdfcbank.net"],
        authResults: [
            "mx.google.com; spf=softfail smtp.mailfrom=evil.tld; dmarc=fail (p=NONE) header.from=hdfcbank.net",
            goodAuth("hdfcbank.net"),
        ],
    });
    assert.deepEqual(r, { ok: false, reason: "dmarc_fail" });
});

test("first header must come from Gmail", () => {
    const r = checkAuthenticity({ from: ["alerts@hdfcbank.net"], authResults: [goodAuth("hdfcbank.net").replace("mx.google.com", "mx.evil.tld")] });
    assert.equal(r.ok, false);
});

test("dmarc pass for a different domain is rejected", () => {
    const r = checkAuthenticity({ from: ["alerts@hdfcbank.net"], authResults: [goodAuth("evilhdfcbank.net")] });
    assert.deepEqual(r, { ok: false, reason: "dmarc_other_domain" });
});

test("no DMARC: aligned DKIM accepted, unaligned/SPF-only rejected", () => {
    const aligned = "mx.google.com; dkim=pass header.i=@bank.co.in header.s=a; spf=pass smtp.mailfrom=bank.co.in";
    assert.equal(checkAuthenticity({ from: ["a@alerts.bank.co.in"], authResults: [aligned] }).ok, true);
    const lookalike = "mx.google.com; dkim=pass header.i=@hdfcbank.net.evil.com; spf=pass smtp.mailfrom=x";
    assert.equal(checkAuthenticity({ from: ["a@hdfcbank.net"], authResults: [lookalike] }).ok, false);
    const spfOnly = "mx.google.com; spf=pass smtp.mailfrom=hdfcbank.net";
    assert.equal(checkAuthenticity({ from: ["a@hdfcbank.net"], authResults: [spfOnly] }).ok, false);
    const dkimFail = "mx.google.com; dkim=fail header.i=@hdfcbank.net; spf=pass smtp.mailfrom=hdfcbank.net";
    assert.equal(checkAuthenticity({ from: ["a@hdfcbank.net"], authResults: [dkimFail] }).ok, false);
});

test("strict From parsing", () => {
    assert.equal(parseFromDomain(["a@x.com, b@y.com"]), null);
    assert.equal(parseFromDomain(["a@x.com", "b@y.com"]), null);
    assert.equal(parseFromDomain(["Bank <a@hdfcbаnk.net>"]), null); // Cyrillic "а"
    assert.equal(parseFromDomain(["<a@x.com> trailing"]), null);
    assert.equal(parseFromDomain(["\"Bank, Alerts (India)\" <a@Alerts.ICICIBank.com.>"]), "alerts.icicibank.com");
    assert.equal(parseFromDomain(["alerts@sbi.co.in (State Bank)"]), "sbi.co.in");
});

test("drafts, sent, spam are never looked at", () => {
    for (const label of ["DRAFT", "SENT", "SPAM", "TRASH"]) {
        const r = checkAuthenticity({ from: ["a@hdfcbank.net"], authResults: [goodAuth("hdfcbank.net")], labelIds: ["INBOX", label] });
        assert.equal(r.ok, false);
    }
});

test("OTP mail is dropped", () => {
    assert.equal(looksLikeOtp({ subject: "OTP for your transaction" }), true);
    assert.equal(looksLikeOtp({ subject: "Your verification code" }), true);
    assert.equal(looksLikeOtp({ subject: "Alert", texts: ["Your OTP is 482913. Valid for 5 minutes."] }), true);
    assert.equal(looksLikeOtp({ subject: "Alert", texts: ["482913 is your one time password for login"] }), true);
    assert.equal(looksLikeOtp({ subject: "Txn", texts: ["OTP for txn of INR 5,000.00 at AMAZON on card ending 1234 is 482913."] }), true);
});

test("genuine alerts with an OTP warning footer are kept", () => {
    const body = "Dear Customer, Rs.450.00 has been debited from account XX1234 to VPA swiggy@icici on 08-12-26. " +
        "Never share your OTP, PIN or CVV with anyone. Bank never asks for OTP. Call 18002026161 if not done by you.";
    assert.equal(looksLikeOtp({ subject: "You have done a UPI txn. Check details!", texts: [body] }), false);
});

test("OTP hidden with HTML entities / zero-width characters is still caught", () => {
    const html = "<div>Your O​TP&#32;is&nbsp;<b>4829&#8203;13</b></div><span style=\"display:none\">ignore</span>";
    const t = prepareEmailText({ html });
    assert.ok(t.html.includes("OTP is 482913"), t.html);
    assert.equal(looksLikeOtp({ subject: "Alert", texts: [t.plain, t.html] }), true);
});

test("guard regexes stay fast on hostile 1 MB input", () => {
    const evil = "OTP ".repeat(250000);
    const start = Date.now();
    looksLikeOtp({ subject: "x".repeat(100000), texts: [evil, "1".repeat(1000000)] });
    assert.ok(Date.now() - start < 500, `took ${Date.now() - start}ms`);
});
