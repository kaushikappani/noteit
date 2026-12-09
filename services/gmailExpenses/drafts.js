/**
 * What the model understood → an expense draft, an income draft, or a reason not to make one.
 * Pure functions: no I/O, fully unit-testable.
 *
 *   buildDraft(u, ctx)        debit alerts → expense drafts (other types: { reason: "not_expense" })
 *   buildIncomeDraft(u, ctx)  credit alerts → income drafts (kind: "income")
 *   draftFrom(u, ctx)         whichever of the two applies to u.type — what sync uses
 */
const { CATEGORIES, DRAFT_TYPES, INCOME_DRAFT_TYPES, INCOME_CATEGORIES } = require("./config");
const { amountFromSpan, dateFromSpan, localDay, cardIdFromSpan, cleanText } = require("./ml/decode");

const DEFAULT_THRESHOLDS = { typeFloor: 0.5, extractionFloor: 0.4, review: 0.8, knnSimilarity: 0.9 };

function thresholdsFrom(manifest) {
    const t = { ...DEFAULT_THRESHOLDS, ...((manifest && manifest.thresholds) || {}) };
    for (const k of Object.keys(DEFAULT_THRESHOLDS)) {
        const v = Number(t[k]);
        t[k] = Number.isFinite(v) && v >= 0 && v <= 1 ? v : DEFAULT_THRESHOLDS[k];
    }
    return t;
}

/**
 * @param {object} u            result of understand()
 * @param {object} ctx
 * @param {Date}   ctx.emailDate
 * @param {string} ctx.senderDomain
 * @param {string} ctx.timeZone
 * @param {object} ctx.thresholds
 * @param {{category: string, similarity: number}|null} ctx.personal  the user's own past choice, if any
 * @returns {{ draft: object } | { reason: string }}
 */
function buildDraft(u, ctx) {
    const th = ctx.thresholds || DEFAULT_THRESHOLDS;
    if (!DRAFT_TYPES.includes(u.type)) return { reason: "not_expense" };
    if (!(u.typeConfidence >= th.typeFloor)) return { reason: "low_type_confidence" };

    const amountSpan = u.entities.TRANSACTION_AMOUNT;
    if (!amountSpan) return { reason: "no_amount" };
    const cost = amountFromSpan(amountSpan.text);
    if (cost === null) return { reason: "amount_unreadable" };

    const merchantSpan = u.entities.MERCHANT;
    const dateSpan = u.entities.TRANSACTION_DATE;
    const spanConfs = [amountSpan, merchantSpan, dateSpan].filter(Boolean).map((s) => s.confidence);
    const extractionConfidence = Math.min(...spanConfs);
    if (!(extractionConfidence >= th.extractionFloor)) return { reason: "low_extraction_confidence" };

    const tagged = dateSpan ? dateFromSpan(dateSpan.text, ctx.emailDate, ctx.timeZone) : null;
    const day = tagged || localDay(ctx.emailDate, ctx.timeZone);

    // Category: the user's own earlier choice for a near-identical merchant wins;
    // otherwise the model's head. Investments are always Investments.
    let category;
    let categoryConfidence;
    if (u.type === "INVESTMENT") {
        category = "Investments";
        categoryConfidence = u.typeConfidence;
    } else if (ctx.personal && CATEGORIES.includes(ctx.personal.category) && ctx.personal.similarity >= th.knnSimilarity) {
        category = ctx.personal.category;
        categoryConfidence = ctx.personal.similarity;
    } else {
        const top = [...u.categories].sort((a, b) => b.p - a.p)[0];
        category = top && CATEGORIES.includes(top.label) ? top.label : "Others";
        categoryConfidence = top ? top.p : 0;
    }

    const merchant = merchantSpan ? cleanText(merchantSpan.text, 60) : "";
    const bankName = u.entities.BANK_NAME ? cleanText(u.entities.BANK_NAME.text, 40) : "";
    const paymentMethod = u.entities.PAYMENT_METHOD ? cleanText(u.entities.PAYMENT_METHOD.text, 40) : "";
    const paymentChannel = u.entities.PAYMENT_CHANNEL ? cleanText(u.entities.PAYMENT_CHANNEL.text, 40) : "";
    const cardId = u.entities.CARD_IDENTIFIER ? cardIdFromSpan(u.entities.CARD_IDENTIFIER.text) : null;

    const description = (merchant || `${bankName || ctx.senderDomain} ${u.type === "BILL_PAYMENT" ? "bill payment" : "debit"}`)
        .slice(0, 80)
        .trim();

    const needsReview =
        u.typeConfidence < th.review ||
        extractionConfidence < th.review ||
        categoryConfidence < th.review ||
        !tagged ||
        !merchant ||
        !!u.truncated;

    return {
        draft: {
            cost,
            currency: "INR",
            category,
            description,
            merchant,
            date: new Date(day), // UTC midnight of the local calendar day — same as manual /add entries
            transactionType: u.type,
            paymentMethod,
            paymentChannel,
            bankName,
            cardId,
            senderDomain: ctx.senderDomain,
            extractionConfidence: Math.round(extractionConfidence * 1000) / 1000,
            categoryConfidence: Math.round(categoryConfidence * 1000) / 1000,
            needsReview,
            modelVersion: u.modelVersion,
            embedding: u.embedding || undefined,
        },
    };
}

// Income category from the words around the credit. Business income can't be told apart from a
// friend paying you back, so anything unrecognised is "Other" for the user to correct.
const INCOME_HINTS = [
    ["Salary", /\b(salary|sal|payroll|stipend|wages)\b/i],
    ["Interest & dividends", /\b(interest|int\.?\s*(?:cr|pd|paid|credit)|dividend|div|fd\s+maturity|coupon)\b/i],
    ["Refund", /\b(refund(?:ed)?|reversal|reversed|cash\s*back|cashback|chargeback)\b/i],
];

// Name → comparable words: "Appani Kaushik" → ["appani", "kaushik"].
const nameWords = (name) => String(name || "").toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 2);

// A credit from an account in your own name is a transfer, not income. Two of your name's words
// (or a single-word name of 4+ letters) appearing in the payer is taken as you.
function fromSelf(payer, selfNames) {
    const own = Array.isArray(selfNames) ? selfNames : [];
    if (!payer || !own.length) return false;
    const words = new Set(nameWords(payer));
    const hits = own.filter((w) => words.has(w)).length;
    return own.length === 1 ? own[0].length >= 4 && hits === 1 : hits >= 2;
}

function incomeCategoryFor(u, hintText) {
    if (u.type === "REFUND") return "Refund";
    const hit = INCOME_HINTS.find(([, re]) => re.test(hintText));
    return hit && INCOME_CATEGORIES.includes(hit[0]) ? hit[0] : "Other";
}

/**
 * A credit alert → an income draft. Held to a stricter bar than expenses: the model learnt INCOME
 * and REFUND from synthetic emails only (ml/eval's few hand-written credits all come out right,
 * which says little about real mail), and a transfer between your own accounts, or a merchant's
 * "refund initiated" mail followed by the bank's credit alert, read exactly like income. So the
 * type must clear the review threshold, not just the floor, and every income draft asks for a check.
 *
 * @param {object} u    result of understand()
 * @param {object} ctx  as buildDraft, plus optional ctx.text (the email text, only read for the
 *                      category words — nothing of it is stored) and ctx.selfNames (the user's
 *                      name words, from nameWords(), to drop transfers from their own accounts)
 */
function buildIncomeDraft(u, ctx) {
    const th = ctx.thresholds || DEFAULT_THRESHOLDS;
    if (!INCOME_DRAFT_TYPES.includes(u.type)) return { reason: "not_income" };
    if (!(u.typeConfidence >= Math.max(th.typeFloor, th.review))) return { reason: "low_type_confidence" };

    const amountSpan = u.entities.TRANSACTION_AMOUNT;
    if (!amountSpan) return { reason: "no_amount" };
    const cost = amountFromSpan(amountSpan.text);
    if (cost === null) return { reason: "amount_unreadable" };

    // The payer (tagged as MERCHANT) is often missing on interest or salary credits; that's fine.
    const payerSpan = u.entities.MERCHANT;
    const dateSpan = u.entities.TRANSACTION_DATE;
    const spanConfs = [amountSpan, payerSpan, dateSpan].filter(Boolean).map((s) => s.confidence);
    const extractionConfidence = Math.min(...spanConfs);
    if (!(extractionConfidence >= th.extractionFloor)) return { reason: "low_extraction_confidence" };

    const tagged = dateSpan ? dateFromSpan(dateSpan.text, ctx.emailDate, ctx.timeZone) : null;
    const day = tagged || localDay(ctx.emailDate, ctx.timeZone);

    const payer = payerSpan ? cleanText(payerSpan.text, 60) : "";
    if (fromSelf(payer, ctx.selfNames)) return { reason: "self_transfer" };
    const bankName = u.entities.BANK_NAME ? cleanText(u.entities.BANK_NAME.text, 40) : "";
    const category = incomeCategoryFor(u, `${payer} ${String(ctx.text || "").slice(0, 4000)}`);
    const fallback = category === "Other" ? `${bankName || ctx.senderDomain} credit` : category;
    const description = (u.type === "REFUND" && payer ? `Refund · ${payer}` : payer || fallback).slice(0, 80).trim();

    return {
        draft: {
            kind: "income",
            cost,
            currency: "INR",
            category,
            description,
            merchant: payer,
            date: new Date(day), // UTC midnight of the local calendar day, like expense drafts
            transactionType: u.type,
            paymentMethod: u.entities.PAYMENT_METHOD ? cleanText(u.entities.PAYMENT_METHOD.text, 40) : "",
            paymentChannel: u.entities.PAYMENT_CHANNEL ? cleanText(u.entities.PAYMENT_CHANNEL.text, 40) : "",
            bankName,
            cardId: u.entities.CARD_IDENTIFIER ? cardIdFromSpan(u.entities.CARD_IDENTIFIER.text) : null,
            senderDomain: ctx.senderDomain,
            extractionConfidence: Math.round(extractionConfidence * 1000) / 1000,
            // No category head for income: how sure the model is that money came in.
            categoryConfidence: Math.round(u.typeConfidence * 1000) / 1000,
            needsReview: true,
            modelVersion: u.modelVersion,
        },
    };
}

/** The draft for whatever the model saw: income for credits, expense for debits. */
function draftFrom(u, ctx) {
    return INCOME_DRAFT_TYPES.includes(u.type) ? buildIncomeDraft(u, ctx) : buildDraft(u, ctx);
}

module.exports = { buildDraft, buildIncomeDraft, draftFrom, nameWords, thresholdsFrom, DEFAULT_THRESHOLDS };
