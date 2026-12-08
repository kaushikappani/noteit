/**
 * Turning model outputs into values. Pure functions.
 *
 * The model decides WHERE the amount, merchant, date… are. The helpers at the
 * bottom only convert a span the model already tagged into a typed value
 * ("INR 71,555.37" → 71555.37). Nothing here searches an email for anything.
 */
const moment = require("moment-timezone");

function softmax(logits, temperature = 1) {
    const t = Number(temperature) > 0 ? Number(temperature) : 1;
    let max = -Infinity;
    for (const v of logits) if (v / t > max) max = v / t;
    const exps = Array.from(logits, (v) => Math.exp(v / t - max));
    const sum = exps.reduce((a, b) => a + b, 0) || 1;
    return exps.map((e) => e / sum);
}

function argmax(arr) {
    let best = 0;
    for (let i = 1; i < arr.length; i += 1) if (arr[i] > arr[best]) best = i;
    return best;
}

/**
 * BIO decoding. Special/padding tokens (offset null) end any open span.
 * @param {{ offsets: Array<[number,number]|null>, tokenProbs: number[][], labels: string[] }} input
 * @returns {Array<{ type, start, end, tokenStart, tokenEnd, confidence }>}
 */
function decodeEntities({ offsets, tokenProbs, labels }) {
    const tags = offsets.map((off, i) => {
        if (!off || !tokenProbs[i]) return null;
        const k = argmax(tokenProbs[i]);
        return { label: labels[k] || "O", p: tokenProbs[i][k] };
    });

    // Repair a one-token hole inside a single word: "78" B-AMOUNT, "." other, "40" I-AMOUNT
    // → the model says "40" continues the amount, and nothing separates the three pieces in
    // the text, so "." belongs to it too. Only bridges what the model itself tagged.
    for (let i = 1; i + 1 < tags.length; i += 1) {
        const [before, gap, after] = [tags[i - 1], tags[i], tags[i + 1]];
        if (!before || !gap || !after || !after.label.startsWith("I-")) continue;
        const type = after.label.slice(2);
        if (before.label.slice(2) !== type || gap.label.slice(2) === type) continue;
        if (offsets[i - 1][1] !== offsets[i][0] || offsets[i][1] !== offsets[i + 1][0]) continue;
        const k = labels.indexOf(`I-${type}`);
        tags[i] = { label: `I-${type}`, p: tokenProbs[i][k] };
    }

    const spans = [];
    let cur = null;
    const close = () => {
        if (cur) {
            cur.confidence = cur.probSum / cur.count;
            delete cur.probSum;
            delete cur.count;
            spans.push(cur);
        }
        cur = null;
    };
    for (let i = 0; i < offsets.length; i += 1) {
        const off = offsets[i];
        if (!tags[i]) {
            close();
            continue;
        }
        const { label, p } = tags[i];
        if (label === "O") {
            close();
            continue;
        }
        const [tag, type] = [label.slice(0, 2), label.slice(2)];
        if (tag === "I-" && cur && cur.type === type) {
            cur.end = off[1];
            cur.tokenEnd = i;
            cur.probSum += p;
            cur.count += 1;
            continue;
        }
        close(); // B-, or an I- that doesn't continue the open span (lenient: starts one)
        cur = { type, start: off[0], end: off[1], tokenStart: i, tokenEnd: i, probSum: p, count: 1 };
    }
    close();
    return spans;
}

/** Highest-confidence span of each entity type. */
function bestSpans(spans) {
    const best = {};
    for (const s of spans) if (!best[s.type] || s.confidence > best[s.type].confidence) best[s.type] = s;
    return best;
}

/** Mean-pool hidden rows over [from, to] and L2-normalise → plain number array. */
function poolEmbedding(hidden, width, from, to) {
    const out = new Float64Array(width);
    let n = 0;
    for (let t = from; t <= to; t += 1) {
        const base = t * width;
        if (base + width > hidden.length) break;
        for (let j = 0; j < width; j += 1) out[j] += hidden[base + j];
        n += 1;
    }
    if (!n) return null;
    let norm = 0;
    for (let j = 0; j < width; j += 1) {
        out[j] /= n;
        norm += out[j] * out[j];
    }
    norm = Math.sqrt(norm) || 1;
    return Array.from(out, (v) => Math.round((v / norm) * 1e5) / 1e5);
}

// ─── Span → value conversion ────────────────────────────────────────────────

/** "INR 71,555.37" / "Rs.1,23,456/-" / "₹ 500" → number, or null. */
function amountFromSpan(spanText) {
    const s = String(spanText || "");
    const firstDigit = s.search(/\d/);
    if (firstDigit === -1) return null;
    const digits = s.slice(firstDigit).replace(/[^\d.,]/g, "").replace(/,/g, "").replace(/\.+$/, "");
    if (!/^\d+(\.\d+)?$/.test(digits)) return null;
    const n = Number(digits);
    if (!Number.isFinite(n) || n <= 0 || n > 1e9) return null;
    return Math.round(n * 100) / 100;
}

const DATE_FORMATS = [
    "DD-MM-YYYY", "DD/MM/YYYY", "DD.MM.YYYY", "DD-MM-YY", "DD/MM/YY", "DD.MM.YY",
    "DD-MMM-YYYY", "DD-MMM-YY", "DD MMM YYYY", "DD MMM YY", "DD MMM, YYYY", "DDMMMYY", "DDMMMYYYY",
    "D MMM YYYY", "D-MMM-YYYY", "MMM DD, YYYY", "MMM D, YYYY", "MMMM DD, YYYY", "DD MMMM YYYY",
    "YYYY-MM-DD", "YYYY/MM/DD",
    "DD-MM-YYYY HH:mm:ss", "DD-MM-YYYY HH:mm", "DD/MM/YYYY HH:mm:ss", "DD/MM/YYYY HH:mm",
    "YYYY-MM-DD HH:mm:ss", "DD-MMM-YYYY HH:mm", "DD MMM YYYY HH:mm",
];

/**
 * Date span → "YYYY-MM-DD" (calendar date in `tz`), only when it is plausibly
 * the transaction date: within 45 days before / 1 day after the email arrived.
 */
function dateFromSpan(spanText, emailDate, tz) {
    const s = String(spanText || "").trim().replace(/\s+/g, " ").replace(/(\d)(st|nd|rd|th)\b/i, "$1");
    if (!s || s.length > 40) return null;
    const m = moment.tz(s, DATE_FORMATS, true, tz);
    if (!m.isValid()) return null;
    const ref = moment.tz(emailDate, tz);
    if (m.isBefore(ref.clone().subtract(45, "days").startOf("day")) || m.isAfter(ref.clone().add(1, "day").endOf("day"))) {
        return null;
    }
    return m.format("YYYY-MM-DD");
}

function localDay(date, tz) {
    return moment.tz(date, tz).format("YYYY-MM-DD");
}

/** Card/account identifier span → "XX1234" (never more than the last four digits). */
function cardIdFromSpan(spanText) {
    const digits = String(spanText || "").replace(/\D/g, "");
    return digits.length >= 4 ? `XX${digits.slice(-4)}` : null;
}

/**
 * Free-text span (merchant, bank, method…) → safe display text. These strings
 * end up in Expenses.description, which MCP clients read, so keep them plain.
 */
function cleanText(spanText, max) {
    return String(spanText || "")
        .replace(/https?:\/\/\S+|www\.\S+/gi, " ")
        .replace(/\d{6,}/g, " ") // reference / account numbers never belong in a label
        .replace(/[^\p{L}\p{N} &.,'@()/_+-]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}).]+$/gu, "")
        .slice(0, max)
        .trim();
}

module.exports = {
    softmax,
    argmax,
    decodeEntities,
    bestSpans,
    poolEmbedding,
    amountFromSpan,
    dateFromSpan,
    localDay,
    cardIdFromSpan,
    cleanText,
};
