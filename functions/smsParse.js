/**
 * A bank, card or UPI alert (an SMS, or the text of a payment-app notification) → the fields of
 * one expense. Rules only, on this server: like the Gmail drafts, the message never goes to an
 * outside AI service.
 *
 *   parseTransactionText(text, { now = new Date(), tz }) →
 *     { ok: true, cost, description, merchant, date: "YYYY-MM-DD", category, paymentMethod,
 *       bankName, accountTail, reference, confidence: 0..1, needsReview, warnings: [string] }
 *     { ok: false, reason: "empty" | "otp" | "credit" | "no_amount" | "not_transaction", message }
 *
 * Shapes it understands (the common Indian formats):
 *   Rs.450.00 debited from A/c XX1234 on 05-12-25 to VPA swiggy@ybl. UPI Ref No 1234. -SBI
 *   INR 1,250.00 spent on HDFC Bank Card x1234 at AMAZON on 2025-12-05:14:22:10. Avl bal …
 *   Your a/c XX1234 is debited for Rs 500.00 on 05-Dec-25 and credited to a/c XX5678 (UPI Ref …)
 *   Paid Rs.299 to Netflix via PhonePe UPI. Txn ID …        ₹350 sent to Zomato on Google Pay
 *   Dear Customer, Rs 2,000.00 has been debited … towards ATM withdrawal …
 */
const moment = require("moment-timezone");
const { guessCategory } = require("../services/telegram/parse");

const MAX_TEXT = 2000;
const MAX_MERCHANT = 60;
const DEFAULT_TZ = "Asia/Kolkata";

const DEBIT_RE = /\b(debited|debit(?:ed)?|spent|paid|payment\s+of|payment\s+to|sent|withdrawn|withdrawal|purchase(?:d)?|charged|deducted|used\s+for|txn\s+of|transaction\s+of|transferred)\b/i;
const CREDIT_RE = /\b(credited\s+(?:to\s+)?(?:your|ur)\b|credited\s+with|received|refund(?:ed)?|deposited|cashback\s+of|has\s+been\s+credited)\b/i;
const OTP_RE = /\b(otp|one[\s-]*time[\s-]*password|verification\s+code|passcode)\b/i;
const NOT_TXN_RE = /\b(apply\s+now|pre-?approved|offer\s+valid|download\s+the\s+app|congratulations|win\s+a|t&c\s+apply|loan\s+offer|emi\s+offer|due\s+on|is\s+due|outstanding\s+balance|minimum\s+amount\s+due|statement\s+is\s+ready)\b/i;
const BALANCE_CLAUSE = /\b(?:avl|avail|available|total|closing|a\/?c|account|updated|cur(?:rent)?|clr|clear)?\.?\s*(?:bal(?:ance)?|limit|lmt)\b/i;

// Amount, with or without paise, in Indian or western grouping; a currency mark before or after.
const NUM = String.raw`(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`;
const AMOUNT_BEFORE = new RegExp(String.raw`(?:rs\.?|inr|₹|rupees?)\s*:?\s*${NUM}(?!\d)`, "gi");
const AMOUNT_AFTER = new RegExp(String.raw`(?<![\d.,])${NUM}\s*(?:rs\.?|inr|₹|rupees)(?![a-z])`, "gi");

const BANKS = [
    [/\b(state\s+bank(?:\s+of\s+india)?|sbi)\b/i, "SBI"],
    [/\bhdfc\b/i, "HDFC Bank"],
    [/\bicici\b/i, "ICICI Bank"],
    [/\baxis\b/i, "Axis Bank"],
    [/\bkotak\b/i, "Kotak Bank"],
    [/\b(punjab\s+national|pnb)\b/i, "PNB"],
    [/\b(bank\s+of\s+baroda|bob)\b/i, "Bank of Baroda"],
    [/\bcanara\b/i, "Canara Bank"],
    [/\bunion\s+bank\b/i, "Union Bank"],
    [/\bidfc\b/i, "IDFC First Bank"],
    [/\bindusind\b/i, "IndusInd Bank"],
    [/\byes\s+bank\b/i, "Yes Bank"],
    [/\bfederal\s+bank\b/i, "Federal Bank"],
    [/\bidbi\b/i, "IDBI Bank"],
    [/\bciti(?:bank)?\b/i, "Citi"],
    [/\bhsbc\b/i, "HSBC"],
    [/\b(standard\s+chartered|stanchart|scb)\b/i, "Standard Chartered"],
    [/\brbl\b/i, "RBL Bank"],
    [/\bau\s+(?:small\s+finance\s+)?bank\b/i, "AU Bank"],
    [/\bbandhan\b/i, "Bandhan Bank"],
    [/\bdbs\b/i, "DBS"],
    [/\bone\s*card\b/i, "OneCard"],
    [/\bslice\b/i, "Slice"],
    [/\bpaytm\s+payments\s+bank\b/i, "Paytm Payments Bank"],
    [/\bairtel\s+payments\s+bank\b/i, "Airtel Payments Bank"],
    [/\bphonepe\b/i, "PhonePe"],
    [/\b(google\s*pay|gpay|g\s*pay)\b/i, "Google Pay"],
    [/\bpaytm\b/i, "Paytm"],
    [/\bamazon\s*pay\b/i, "Amazon Pay"],
    [/\bcred\b/i, "CRED"],
    [/\bbhim\b/i, "BHIM"],
];

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

// Words that end a merchant name when the message runs on.
const STOP = String.raw`(?:on|dated|dt|via|using|thru|through|from|for|ref|refno|txn|trxn|transaction|upi|imps|neft|avl|avail|available|bal|balance|info|not\s+you|if\s+not|call|sms|to\s+block|a\/c|ac|acct|card|limit|is|was|has)`;
// A name never starts with a filler word, a currency mark, a number or the user's own account.
const NOT_START = String.raw`(?!(?:your|ur|a\/c|ac|acct|account|vpa|card|upi|the|an?|rs|inr|rupees?|from|on|via|using|by|of|is|was|has|been|with|at|to|for|dispute|help|support|queries|query|assistance|details|more|info)\b|₹|\d)`;
const NAME = String.raw`${NOT_START}([A-Za-z][A-Za-z0-9&'’.,*\-/ ]{1,59}?)`;
const END = String.raw`(?=\s+${STOP}\b|\s*[.;:()\[\]|]|\s+-\s|$)`;
// "Paid Rs.299 to Netflix": the amount between the verb and the name is skipped.
const AMT = String.raw`(?:(?:rs\.?|inr|₹|rupees?)\s*:?\s*[\d,]+(?:\.\d{1,2})?\s+)?`;
const URL_RE = /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|in|co|net|org|io|app|me|bank)\b\S*/gi;

const MERCHANT_RULES = [
    // "to VPA swiggy@ybl", "VPA: x@y", "UPI ID y@z"
    { re: /(?:to\s+)?(?:vpa|upi\s*id)\s*[:\-]?\s*([a-z0-9][a-z0-9._-]*)@[a-z0-9.-]+/i, pick: 1, vpa: true },
    // "to swiggy@ybl" / "sent to rahul.k@okaxis"
    { re: /\b(?:to|towards|for)\s+([a-z0-9][a-z0-9._-]*)@[a-z0-9.-]+/i, pick: 1, vpa: true },
    // "paid to Netflix", "Paid Rs.299 to Netflix", "sent to", "towards Jio Fiber"
    { re: new RegExp(String.raw`\b(?:paid|payment|sent|transferred|towards|trf)\s+${AMT}(?:to\s+)?${NAME}${END}`, "i"), pick: 1 },
    // "at AMAZON on", "@ Big Bazaar."
    { re: new RegExp(String.raw`\b(?:at|@)\s+${NAME}${END}`, "i"), pick: 1 },
    // ICICI: "debited for Rs 1,299.00 on 05-Dec-25; APOLLO PHARMACY credited."
    { re: /(?:^|[;.,]\s*)([A-Z][A-Z0-9&'. -]{2,40}?)\s+credited\b/, pick: 1 },
    // "to Zomato on" (plain "to NAME"), "for Uber"
    { re: new RegExp(String.raw`\b(?:to|for)\s+${NAME}${END}`, "i"), pick: 1 },
    // SBI "Info: UPI/DR/1234/SWIGGY" — the last segment of a slash-separated code
    { re: /\binfo[:\-\s]+([a-z0-9*\-/ ]{3,60}?)(?=[.;]|\s*$)/i, pick: 1, segment: true },
    // "UPI/P2M/123456/Blinkit"
    { re: /\bupi\/(?:p2[am]|dr|cr)?\/?\d*\/?([a-z][a-z0-9 .&'-]{2,40}?)(?=[./;]|\s+(?:on|ref|avl|bal)\b|$)/i, pick: 1 },
];

// Zero-width / bidi / format characters (U+200B–U+200F, U+202A–U+202E, U+2060–U+206F, U+FEFF) and
// the no-break space, written as escapes so nothing invisible sits in the source.
const INVISIBLE_RE = new RegExp("[\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\ufeff]", "g");
const SPACES_RE = new RegExp("[ \\t\\f\\v\\u00a0]+", "g");

const normalise = (text) =>
    String(text || "")
        .normalize("NFKC")
        .replace(INVISIBLE_RE, "")
        .replace(/\r\n?/g, "\n")
        .replace(SPACES_RE, " ")
        .trim()
        .slice(0, MAX_TEXT);

const titleCase = (s) =>
    s.replace(/\S+/g, (w) => (w.length > 2 || !/^[A-Z]+$/.test(w) ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w));

/** A merchant name as the add form wants it: no code noise, Title Case when it was all caps. */
function cleanMerchant(raw, { vpa = false, segment = false } = {}) {
    let s = String(raw || "").trim();
    if (segment) s = s.split("/").filter((p) => /[a-z]/i.test(p)).pop() || "";
    if (vpa) s = titleCase(s.replace(/[._-]+/g, " ").replace(/\d{4,}/g, " "));
    s = s
        .replace(/\s+/g, " ")
        .replace(/^[\s,.:;*\-/]+|[\s,.:;*\-/]+$/g, "")
        .replace(/\b(pvt|private|ltd|limited|llp|inc)\b\.?/gi, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!s || !/[a-z]/i.test(s)) return "";
    if (s === s.toUpperCase()) s = titleCase(s.toLowerCase());
    return s.slice(0, MAX_MERCHANT).trim();
}

function findMerchant(raw) {
    // Links ("Report at help.phonepe.com") would read as "at <merchant>".
    const text = raw.replace(URL_RE, " ");
    for (const rule of MERCHANT_RULES) {
        const m = text.match(rule.re);
        if (!m) continue;
        const name = cleanMerchant(m[rule.pick], rule);
        // Account masks and bare numbers aren't merchants.
        if (!name || /^(?:x+\d+|\d+)$/i.test(name) || /\b(?:account|a\/c)\b/i.test(name)) continue;
        return name;
    }
    return "";
}

/** The transaction amount: the first money figure that isn't a balance or a limit. */
function findAmount(text) {
    const found = [];
    for (const re of [AMOUNT_BEFORE, AMOUNT_AFTER]) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(text))) {
            const before = text.slice(Math.max(0, m.index - 32), m.index);
            if (BALANCE_CLAUSE.test(before)) continue;
            const n = Number(m[1].replace(/,/g, ""));
            if (Number.isFinite(n) && n > 0 && n <= 1e9) found.push({ n, index: m.index });
        }
    }
    if (!found.length) return null;
    found.sort((a, b) => a.index - b.index);
    return found[0].n;
}

/** The transaction date as YYYY-MM-DD in `tz`, or null; never later than tomorrow. */
function findDate(text, now, tz) {
    const today = moment.tz(now, tz).startOf("day");
    const year2 = (y) => (y.length === 2 ? 2000 + Number(y) : Number(y));
    let m;
    let parts = null;
    // 05-12-25, 05/12/2025, 5.12.25 (day first, as written in India)
    if ((m = text.match(/(?<![\d/-])(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?![\d/-])/))) {
        parts = { y: year2(m[3]), mo: Number(m[2]) - 1, d: Number(m[1]) };
    } else if ((m = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/))) {
        parts = { y: Number(m[1]), mo: Number(m[2]) - 1, d: Number(m[3]) };
    } else if ((m = text.match(/\b(\d{1,2})[-\s]?([a-z]{3,9})[-\s,]*(\d{4}|\d{2})\b/i)) && MONTHS[m[2].slice(0, 3).toLowerCase()] !== undefined) {
        parts = { y: year2(m[3]), mo: MONTHS[m[2].slice(0, 3).toLowerCase()], d: Number(m[1]) };
    } else if ((m = text.match(/\b(\d{1,2})[-\s]?([a-z]{3,9})\b/i)) && MONTHS[m[2].slice(0, 3).toLowerCase()] !== undefined) {
        parts = { y: today.year(), mo: MONTHS[m[2].slice(0, 3).toLowerCase()], d: Number(m[1]), noYear: true };
    } else if ((m = text.match(/(?<![\d/-])(\d{1,2})[/-](\d{1,2})(?![\d/-])/))) {
        parts = { y: today.year(), mo: Number(m[2]) - 1, d: Number(m[1]), noYear: true };
    }
    if (!parts) return null;
    if (parts.y < 2000 || parts.y > today.year() + 1) return null;
    const d = moment.tz({ year: parts.y, month: parts.mo, date: parts.d }, tz);
    if (!d.isValid() || d.date() !== parts.d) return null;
    if (parts.noYear && d.isAfter(today.clone().add(1, "day"))) d.subtract(1, "year");
    if (d.isAfter(today.clone().add(1, "day"))) return null;
    return d.format("YYYY-MM-DD");
}

function findBank(text) {
    // A trailing signature ("-SBI", "- HDFC Bank") names the sender best; otherwise the first mention.
    const tail = text.slice(-40);
    for (const [re, name] of BANKS) if (re.test(tail)) return name;
    for (const [re, name] of BANKS) if (re.test(text)) return name;
    return "";
}

function findMethod(text) {
    if (/\bupi\b|\bvpa\b|[a-z0-9.-]+@[a-z]{2,}/i.test(text)) return "UPI";
    if (/\bcredit\s+card\b/i.test(text)) return "Credit card";
    if (/\bdebit\s+card\b/i.test(text)) return "Debit card";
    if (/\bcard\b/i.test(text)) return "Card";
    if (/\bimps\b/i.test(text)) return "IMPS";
    if (/\bneft\b/i.test(text)) return "NEFT";
    if (/\brtgs\b/i.test(text)) return "RTGS";
    if (/\batm\b|\bwithdraw/i.test(text)) return "ATM";
    if (/\bwallet\b/i.test(text)) return "Wallet";
    if (/\bnet\s*banking\b/i.test(text)) return "Net banking";
    return "";
}

function findAccountTail(text) {
    const m = text.match(/\b(?:a\/c|ac|acct|account|card|cc|dc)\b[^0-9a-z]{0,6}(?:no\.?\s*)?[x*]*\s*(\d{4})\b/i) || text.match(/\b[x*]{2,}(\d{4})\b/i);
    return m ? m[1] : "";
}

function findReference(text) {
    const m = text.match(/\b(?:ref(?:erence)?(?:\s*(?:no|num|number|id))?|txn\s*(?:id|no)?|transaction\s*(?:id|no)|utr|rrn)\b[\s.:#-]*([a-z0-9]{6,24})\b/i);
    return m ? m[1] : "";
}

/**
 * @param {string} text
 * @param {{ now?: Date, tz?: string }} opts
 */
function parseTransactionText(text, { now = new Date(), tz = DEFAULT_TZ } = {}) {
    const t = normalise(text);
    if (!t) return { ok: false, reason: "empty", message: "Paste the text of a bank or UPI message." };
    if (OTP_RE.test(t)) return { ok: false, reason: "otp", message: "That looks like an OTP message, not a payment." };

    const debit = DEBIT_RE.test(t);
    const credit = CREDIT_RE.test(t);
    if (!debit && credit) {
        return { ok: false, reason: "credit", message: "That's money coming in, not an expense." };
    }
    const cost = findAmount(t);
    if (cost === null) return { ok: false, reason: "no_amount", message: "Couldn't find an amount in that message." };
    if (!debit && NOT_TXN_RE.test(t)) {
        return { ok: false, reason: "not_transaction", message: "That doesn't look like a payment alert." };
    }

    const warnings = [];
    const merchant = findMerchant(t);
    const date = findDate(t, now, tz);
    const bankName = findBank(t);
    const paymentMethod = findMethod(t);
    const accountTail = findAccountTail(t);
    const reference = findReference(t);

    let confidence = debit ? 0.5 : 0.3;
    if (merchant) confidence += 0.25;
    else warnings.push("Couldn't tell who was paid — add a description.");
    if (date) confidence += 0.15;
    else warnings.push("No date in the message, so today is used.");
    if (paymentMethod) confidence += 0.05;
    if (bankName) confidence += 0.05;
    confidence = Math.min(0.95, Math.round(confidence * 100) / 100);

    let category = merchant ? guessCategory(merchant) : "Others";
    if (paymentMethod === "ATM") category = "Others";
    if (/\b(mutual\s*fund|sip|zerodha|groww|kuvera|coin|nps|ppf|elss)\b/i.test(t)) category = "Investments";
    else if (/\b(electricity|power|water|gas|broadband|postpaid|recharge|bill\s*payment|billdesk|bbps)\b/i.test(t)) category = "Needs";

    const description = (merchant || `${bankName || "Bank"} ${paymentMethod || "payment"}`.trim()).slice(0, 80);

    return {
        ok: true,
        cost: Math.round(cost * 100) / 100,
        description,
        merchant,
        date: date || moment.tz(now, tz).format("YYYY-MM-DD"),
        category,
        paymentMethod,
        bankName,
        accountTail,
        reference,
        confidence,
        needsReview: confidence < 0.8 || !merchant,
        warnings,
    };
}

module.exports = { parseTransactionText, normalise, MAX_TEXT };
