/**
 * Receipt photo → the fields of one expense, read by Gemini.
 *
 * The model's answer is untrusted input: every field is re-checked and clamped
 * here. A field that doesn't survive becomes null plus a warning rather than an
 * error, so the user still gets whatever was readable and fixes the rest in the
 * add-expense form before saving.
 *
 * The image only lives in memory for the one request; nothing is stored.
 */
const { GoogleGenerativeAI, FunctionDeclarationSchemaType: T } = require("@google/generative-ai");
const { EXPENSE_CATEGORIES } = require("../config/models");

// flash reads small print noticeably better; lite takes over when flash is
// overloaded, rate-limited or times out.
const MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite"];
const REQUEST_TIMEOUT_MS = 30000;
const MAX_COST = 1e9; // same cap as validateExpenseInput (strict) and the add form
const MIN_YEAR = 2000;
const TEXT_MAX = 80; // strict expense descriptions are capped at 80 chars
const LOW_CONFIDENCE = 0.6;

const AI_UNAVAILABLE = "Receipt scanning isn't available right now. Try again in a minute, or enter the expense by hand.";
const UNREADABLE = "Couldn't read this receipt. Try a sharper photo in good light, with the whole bill in the frame.";
const NOT_A_RECEIPT = "That doesn't look like a receipt. Take a photo of the bill or payment screen.";

class ReceiptScanError extends Error {
    constructor(code, message, status) {
        super(message);
        this.code = code;
        this.status = status;
    }
}

// ─── Image type ─────────────────────────────────────────────────────────────
// Decided from the bytes, not the client's Content-Type: phones often label
// HEIC photos application/octet-stream, and the header is the client's word.

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"]);
const HEIF_BRANDS = new Set(["mif1", "msf1"]);

function sniffImageType(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
    if (buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) return "image/png";
    if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
    if (buf.toString("ascii", 4, 8) === "ftyp") {
        const brand = buf.toString("ascii", 8, 12);
        if (HEIC_BRANDS.has(brand)) return "image/heic";
        if (HEIF_BRANDS.has(brand)) return "image/heif";
    }
    return null;
}

// ─── Gemini ─────────────────────────────────────────────────────────────────

const INSTRUCTIONS = `You read photos of purchase receipts, bills, invoices and payment screenshots, mostly from India, and extract the fields of ONE expense.

- isReceipt: true only for a receipt, bill, invoice, order summary or payment confirmation (UPI, card, wallet). False for anything else.
- total: the final amount actually paid: the grand total / net payable / bill amount after taxes, service charge, discounts and round-off. NOT the subtotal, a tax line, an item price, "cash tendered" or "change". A plain number without separators or symbols: "₹1,23,456.00" -> 123456, "Rs. 2,499/-" -> 2499. Null if no total is readable.
- totalText: that total exactly as printed, with its symbols and separators, e.g. "₹1,23,456.00". Null if none.
- currency: ISO 4217 code. INR when the bill shows ₹, Rs, INR, GST/GSTIN, an Indian address, or no currency at all.
- merchant: the shop, restaurant or company name as printed, without address. Null if none.
- description: a short label for an expense list, at most 80 characters, no amounts or dates, e.g. "Dinner at Paradise", "Groceries at DMart", "Petrol at HPCL", "Medicines at Apollo Pharmacy".
- category, by what was bought:
  Food: restaurants, cafés, food delivery, takeaway, sweets and snacks shops.
  Needs: groceries and supermarkets, utilities, phone and internet bills, rent, insurance, medicines and healthcare, fuel, local commute (cab, auto, metro), education, EMIs.
  Wants: shopping (clothes, electronics, online orders), entertainment, movies, subscriptions, travel and hotels, salons and personal care.
  Investments: mutual funds, stocks, gold bought as an investment, FD/RD, NPS, PPF.
  Others: anything else, or unclear.
- date: the purchase date as YYYY-MM-DD. Indian bills write dates day-first: 05/03/24 is 5 March 2024. Null if no date is printed.
- confidence: 0 to 1, how sure you are that total is correct. Low for blurry, cropped, faded or handwritten totals.

Never invent values that are not visible on the image.`;

const nullableString = (description) => ({ type: T.STRING, nullable: true, description });

const RESPONSE_SCHEMA = {
    type: T.OBJECT,
    properties: {
        isReceipt: { type: T.BOOLEAN },
        total: { type: T.NUMBER, nullable: true, description: "Grand total paid, plain number" },
        totalText: nullableString("The total exactly as printed"),
        currency: nullableString("ISO 4217 code"),
        merchant: nullableString("Merchant name"),
        description: nullableString("Short expense label, at most 80 characters"),
        category: { type: T.STRING, enum: EXPENSE_CATEGORIES },
        date: nullableString("YYYY-MM-DD"),
        confidence: { type: T.NUMBER, description: "0 to 1" },
    },
    required: ["isReceipt", "total", "totalText", "currency", "merchant", "description", "category", "date", "confidence"],
};

const GENERATION_CONFIG = {
    temperature: 0,
    maxOutputTokens: 1024,
    responseMimeType: "application/json",
    responseSchema: RESPONSE_SCHEMA,
    // Not in this SDK version's typings, but it forwards generationConfig to the
    // API as-is. Reading a receipt is perception, not reasoning: thinking only
    // adds seconds for someone waiting on a phone, and its tokens count against
    // maxOutputTokens, which could cut the JSON short.
    thinkingConfig: { thinkingBudget: 0 },
};

let genAI = null;
const getClient = () => {
    // Read at call time, not require time, so the key from .env is always seen.
    if (!process.env.GEMINI_API_KEY) throw new ReceiptScanError("ai_unavailable", AI_UNAVAILABLE, 503);
    if (!genAI) genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    return genAI;
};

// An answer about the image (blocked, empty) is final: another model won't do
// better. Anything else (bad JSON, cut-off output) throws a plain Error so the
// next model gets a try.
function readModelJson(response) {
    const candidate = response && response.candidates && response.candidates[0];
    const blocked = (response && response.promptFeedback && response.promptFeedback.blockReason)
        || (candidate && ["SAFETY", "RECITATION", "PROHIBITED_CONTENT", "BLOCKLIST", "IMAGE_SAFETY"].includes(candidate.finishReason));
    if (blocked) throw new ReceiptScanError("unreadable", UNREADABLE, 422);

    const text = response.text();
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("model returned no JSON object");
    return parsed;
}

async function askGemini(base64, mimeType) {
    const request = {
        contents: [{ role: "user", parts: [{ inlineData: { mimeType, data: base64 } }, { text: "Read this receipt." }] }],
    };
    for (const name of MODELS) {
        try {
            const model = getClient().getGenerativeModel(
                { model: name, systemInstruction: INSTRUCTIONS, generationConfig: GENERATION_CONFIG },
                { timeout: REQUEST_TIMEOUT_MS },
            );
            const result = await model.generateContent(request);
            return readModelJson(result.response);
        } catch (err) {
            if (err instanceof ReceiptScanError) throw err;
            // A 400 that isn't about the key means the API couldn't use the image
            // itself; the fallback model would refuse it too.
            if (err && err.status === 400 && !/api[ _-]?key/i.test(err.message || "")) {
                throw new ReceiptScanError("unreadable", "Couldn't open that image. Try another photo.", 422);
            }
            console.error(`receipt scan: ${name} failed:`, (err && err.message) || err);
        }
    }
    throw new ReceiptScanError("ai_unavailable", AI_UNAVAILABLE, 503);
}

// ─── Cleaning the model's answer ────────────────────────────────────────────

const round2 = (n) => Math.round(n * 100) / 100;

// Rounded before the range check, so 0.004 can't come back as a cost of 0.
const validCost = (n) => {
    if (typeof n !== "number" || !Number.isFinite(n)) return null;
    const r = round2(n);
    return r > 0 && r <= MAX_COST ? r : null;
};

/**
 * A printed amount → number. Handles Indian grouping ("₹1,23,456.00"),
 * "Rs. 2,499/-", and the odd foreign bill ("1.234,50"). NaN when unusable.
 */
function parsePrintedAmount(raw) {
    if (typeof raw !== "string") return NaN;
    // Keep digits and separators, then drop whatever leads or trails them
    // ("Rs." would otherwise leave a leading dot).
    let s = raw.replace(/[^\d.,]/g, "").replace(/^[^\d]+/, "").replace(/[^\d]+$/, "");
    if (!s) return NaN;
    const lastDot = s.lastIndexOf(".");
    const lastComma = s.lastIndexOf(",");
    if (lastDot !== -1 && lastComma !== -1) {
        // Both present: whichever comes last is the decimal point.
        const decimal = lastDot > lastComma ? "." : ",";
        const group = decimal === "." ? /,/g : /\./g;
        s = s.replace(group, "").replace(decimal, ".");
    } else if (lastComma !== -1) {
        // "12,50" is a decimal comma; "1,23,456" and "1,234" are grouping.
        s = (s.match(/,/g).length === 1 && /,\d{1,2}$/.test(s)) ? s.replace(",", ".") : s.replace(/,/g, "");
    } else if (lastDot !== -1 && s.indexOf(".") !== lastDot) {
        // Several dots: grouping ("1.234.567"), unless the last group is cents.
        s = /\.\d{3}$/.test(s) ? s.replace(/\./g, "") : s.slice(0, lastDot).replace(/\./g, "") + s.slice(lastDot);
    }
    return Number(s);
}

/** Single-line, control-free, at most `max` UTF-16 units (what validateExpenseInput counts). */
function cleanText(value, max = TEXT_MAX) {
    if (typeof value !== "string") return null;
    // eslint-disable-next-line no-control-regex
    let s = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    if (s.length > max) {
        s = s.slice(0, max);
        if (/[\ud800-\udbff]$/.test(s)) s = s.slice(0, -1); // don't leave half an emoji
        s = s.trim();
    }
    return s || null;
}

const CURRENCY_ALIASES = { "₹": "INR", RS: "INR", "RS.": "INR", RUPEE: "INR", RUPEES: "INR", $: "USD", "€": "EUR", "£": "GBP" };

function cleanCurrency(value) {
    if (typeof value !== "string") return "INR";
    const s = value.trim().toUpperCase();
    if (CURRENCY_ALIASES[s]) return CURRENCY_ALIASES[s];
    return /^[A-Z]{3}$/.test(s) ? s : "INR";
}

/**
 * YYYY-MM-DD that is a real calendar day, not before 2000 and not in the
 * future. "Future" allows one day past today in UTC: for someone in India the
 * local date runs up to 5½ hours ahead of the server's. The form clamps to the
 * user's own today as well.
 */
function cleanDate(value, now) {
    if (typeof value !== "string") return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (!m) return null;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const t = Date.UTC(y, mo - 1, d);
    const back = new Date(t);
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
    if (y < MIN_YEAR) return null;
    if (t > Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)) return null;
    return `${m[1]}-${m[2]}-${m[3]}`;
}

function normalise(raw, now = new Date()) {
    if (raw.isReceipt === false) throw new ReceiptScanError("not_receipt", NOT_A_RECEIPT, 422);
    const warnings = [];

    let confidence = typeof raw.confidence === "number" && Number.isFinite(raw.confidence)
        ? Math.min(1, Math.max(0, raw.confidence))
        : 0.5;

    // The number and the printed text are two readings of the same total; when
    // they disagree, one of them is wrong and the user should look.
    let cost = validCost(raw.total);
    const printed = validCost(parsePrintedAmount(raw.totalText));
    let amountDoubtful = false;
    if (cost === null && printed !== null) {
        cost = printed;
    } else if (cost !== null && printed !== null && Math.abs(cost - printed) > 0.01) {
        amountDoubtful = true;
        confidence = Math.min(confidence, 0.5);
    }

    const currency = cleanCurrency(raw.currency);
    const merchant = cleanText(raw.merchant);
    const description = cleanText(raw.description) || merchant;
    const category = EXPENSE_CATEGORIES.includes(raw.category) ? raw.category : "Others";
    const date = cleanDate(raw.date, now);

    if (cost === null && !merchant && !date) throw new ReceiptScanError("unreadable", UNREADABLE, 422);

    if (cost === null) warnings.push("Couldn't read the total. Enter the amount yourself.");
    else if (amountDoubtful || confidence < LOW_CONFIDENCE) warnings.push("The total was hard to read. Check the amount.");
    if (currency !== "INR") warnings.push(`This bill looks like it's in ${currency}. The amount was not converted to ₹.`);
    if (!date) {
        warnings.push(typeof raw.date === "string" && raw.date.trim()
            ? "The date on the receipt didn't look right, so today is used."
            : "No date found on the receipt, so today is used.");
    }

    return { cost, merchant, description, category, date, currency, confidence: round2(confidence), warnings };
}

/**
 * @param {Buffer} buffer   image bytes
 * @param {string} mimeType from sniffImageType
 * @returns {Promise<{cost: number|null, merchant: string|null, description: string|null, category: string,
 *   date: string|null, currency: string, confidence: number, warnings: string[]}>}
 * @throws {ReceiptScanError} code: not_receipt | unreadable | ai_unavailable
 */
async function scanReceipt(buffer, mimeType) {
    const raw = await askGemini(buffer.toString("base64"), mimeType);
    return normalise(raw);
}

module.exports = { scanReceipt, sniffImageType, ReceiptScanError, normalise, parsePrintedAmount };
