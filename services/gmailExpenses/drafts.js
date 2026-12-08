/**
 * What the model understood → an expense draft, or a reason not to make one.
 * Pure function: no I/O, fully unit-testable.
 */
const { CATEGORIES, DRAFT_TYPES } = require("./config");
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

module.exports = { buildDraft, thresholdsFrom, DEFAULT_THRESHOLDS };
