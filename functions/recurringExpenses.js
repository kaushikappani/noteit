/**
 * Recurring charges & subscriptions, spotted from a user's own expense entries.
 *
 * Pure: no database, no clock of its own. GET /api/expenses/recurring feeds it roughly the last
 * WINDOW_MONTHS of active expenses.
 *
 *   detectRecurring(expenses, { now, tz }) → {
 *     asOf, timezone, monthlyTotal,
 *     items: [{ key, label, category, cadence, averageAmount, expectedAmount, lastAmount, lastDate,
 *               nextDate, occurrences, monthlyAmount, priceChange: { from, to, pct } | null }],
 *     upcoming: { total, count, items: [{ key, label, category, cadence, date, amount, overdue }] },
 *   }
 *
 * Rules:
 *   - Entries are grouped by a normalised description (case, digits, dates, reference numbers,
 *     punctuation and bank-alert filler words removed), so "UPI-NETFLIX.COM-REF 88231" and
 *     "Netflix" land together. Same-day entries of a group count as one payment.
 *   - Cadence comes from the median gap between payments: weekly 7±2 days (4+ payments),
 *     monthly 30±6 (3+), yearly 365±20 (2+). At least 75% of the gaps must fit the cadence;
 *     one skipped cycle (a gap of about two periods) still fits.
 *   - Amounts must be similar: median absolute deviation ≤ 25% of the median amount. That lets a
 *     one-off price change or a utility bill that moves a little through, but not groceries.
 *   - Investments are left out: the expenses page reports them as saved, not spent.
 *   - A charge that hasn't shown up for well over a cycle is treated as stopped and dropped.
 *   - Price up: the last one or two payments are ≥5% (and ≥₹10) above what was a steady amount.
 *   - Upcoming: expected payments dated in the current month that haven't been recorded yet,
 *     including ones a few days late ("overdue").
 */
const moment = require("moment-timezone");

const WINDOW_MONTHS = 15;
const INVESTMENT_CATEGORY = "Investments";
const DAY_MS = 24 * 60 * 60 * 1000;

const CADENCES = [
    { name: "weekly", period: 7, tolerance: 2, minOccurrences: 4, step: { days: 7 }, perMonth: 52 / 12 },
    { name: "monthly", period: 30, tolerance: 6, minOccurrences: 3, step: { months: 1 }, perMonth: 1 },
    { name: "yearly", period: 365, tolerance: 20, minOccurrences: 2, step: { years: 1 }, perMonth: 1 / 12 },
];

const REGULAR_SHARE = 0.75;
const MAX_AMOUNT_SPREAD = 0.25;
const STEADY_SPREAD = 0.05;
const SAME_PRICE = 0.02;
const PRICE_UP_PCT = 5;
const PRICE_UP_MIN = 10;

const MONTH_WORDS = new Set([
    "jan", "january", "feb", "february", "mar", "march", "apr", "april", "may", "jun", "june", "jul", "july",
    "aug", "august", "sep", "sept", "september", "oct", "october", "nov", "november", "dec", "december",
]);

// Words bank / UPI / card alerts wrap around the merchant name. Dropping them is what lets the
// same payment, described a little differently each month, group together.
const NOISE_WORDS = new Set([
    // rails and payment plumbing
    "upi", "imps", "neft", "rtgs", "nach", "ach", "ecs", "si", "mandate", "autopay", "auto", "autodebit", "emandate",
    "debit", "debited", "credit", "credited", "dr", "cr", "txn", "trxn", "tx", "transaction", "transfer", "trf",
    "ref", "refno", "rrn", "utr", "no", "num", "number", "id", "vpa", "pos", "ecom", "online", "card", "cc",
    "ac", "acct", "account", "bank", "inr", "rs", "payment", "payments", "paid", "pay", "pymt", "purchase",
    "spent", "sent", "info", "txnid",
    // UPI handles
    "ybl", "ibl", "axl", "okaxis", "okhdfcbank", "okicici", "oksbi", "apl", "paytm", "upiswiggy",
    // billing words
    "bill", "billing", "charge", "charges", "fee", "fees", "renewal", "recurring", "subscription",
    "monthly", "weekly", "yearly", "annual", "plan",
    // company / web suffixes
    "com", "www", "http", "https", "co", "pvt", "ltd", "private", "limited", "india", "llp", "inc",
    // filler
    "to", "for", "via", "from", "by", "at", "on", "of", "the", "your", "my", "in", "and", "towards", "with",
]);

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const median = (values) => {
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// Median absolute deviation relative to the median: a spread measure one odd payment can't skew.
const relativeSpread = (values) => {
    const m = median(values);
    if (m <= 0) return Infinity;
    return median(values.map((v) => Math.abs(v - m))) / m;
};

/** Grouping key for a description, or "" when nothing distinctive is left. */
const normalizeDescription = (text) => {
    const tokens = String(text || "")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        // Anything with a digit is a date, amount, card tail or reference number.
        .filter((t) => t.length > 1 && !/\d/.test(t) && !NOISE_WORDS.has(t) && !MONTH_WORDS.has(t));
    return Array.from(new Set(tokens)).join(" ");
};

// Words that date a payment or reference it: anything with a digit, or a month name.
const datedWord = (w) => /\d/.test(w) || MONTH_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, ""));

// The cleanest description the user gave this charge: fewest dated words, the latest among equals,
// with those words dropped. "Netflix subscription Nov" beats "UPI-NETFLIX.COM-REF 88231" and shows
// as "Netflix subscription"; "BESCOM electricity bill Nov-26" as "BESCOM electricity bill".
const labelFor = (occ, key) => {
    let best = null;
    occ.forEach((o) => {
        const words = String(o.description || "").split(/\s+/).filter(Boolean);
        const noisy = words.filter(datedWord).length;
        if (!best || noisy <= best.noisy) best = { noisy, words };
    });
    const label = best.words.filter((w) => !datedWord(w)).join(" ").trim().slice(0, 60);
    return label || key.replace(/\b[a-z]/g, (c) => c.toUpperCase());
};

// Calendar day number in `tz`, so gaps are whole days whatever the time of entry or DST.
const dayNumber = (m) => Date.UTC(m.year(), m.month(), m.date()) / DAY_MS;

const onCadence = (gap, cadence) => {
    // One missed cycle still counts (a gap of ~2 periods), except for yearly where it can't happen
    // inside the window anyway.
    const maxCycles = cadence.name === "yearly" ? 1 : 2;
    for (let k = 1; k <= maxCycles; k += 1) {
        if (Math.abs(gap - k * cadence.period) <= cadence.tolerance * k) return true;
    }
    return false;
};

const pickCadence = (gaps, occurrences) => {
    if (!gaps.length) return null;
    const typical = median(gaps);
    const cadence = CADENCES.find((c) => Math.abs(typical - c.period) <= c.tolerance && occurrences >= c.minOccurrences);
    if (!cadence) return null;
    const regular = gaps.filter((g) => onCadence(g, cadence)).length / gaps.length;
    return regular >= REGULAR_SHARE ? cadence : null;
};

// The last one or two payments are clearly above a price that had been steady.
const findPriceChange = (amounts, cadence) => {
    const last = amounts[amounts.length - 1];
    let runStart = amounts.length - 1;
    while (runStart > 0 && Math.abs(amounts[runStart - 1] - last) <= last * SAME_PRICE) runStart -= 1;
    const before = amounts.slice(0, runStart);
    const recentRun = amounts.length - runStart;
    if (recentRun > 2 || before.length < (cadence.name === "yearly" ? 1 : 2)) return null;
    if (relativeSpread(before) > STEADY_SPREAD) return null; // a bill that moves anyway
    const from = median(before);
    const pct = ((last - from) / from) * 100;
    if (pct < PRICE_UP_PCT || last - from < PRICE_UP_MIN) return null;
    return { from: round2(from), to: round2(last), pct: Math.round(pct * 10) / 10 };
};

function detectRecurring(expenses, { now = new Date(), tz = "UTC" } = {}) {
    const zone = typeof tz === "string" && moment.tz.zone(tz) ? tz : "UTC";
    const today = moment.tz(now, zone).startOf("day");
    const todayDay = dayNumber(today);
    const monthStart = today.clone().startOf("month");
    const monthEnd = monthStart.clone().endOf("month").startOf("day");

    // key → Map(day → occurrence)
    const groups = new Map();
    (Array.isArray(expenses) ? expenses : []).forEach((e) => {
        if (!e || e.category === INVESTMENT_CATEGORY) return;
        const amount = Number(e.cost);
        if (!Number.isFinite(amount) || amount <= 0 || !e.date) return;
        const when = moment.tz(e.date, zone);
        if (!when.isValid()) return;
        const key = normalizeDescription(e.description);
        if (!key) return;

        if (!groups.has(key)) groups.set(key, new Map());
        const days = groups.get(key);
        const day = dayNumber(when);
        const existing = days.get(day);
        if (existing) {
            existing.amount += amount;
            if (when.valueOf() >= existing.at) Object.assign(existing, { at: when.valueOf(), description: e.description, category: e.category });
        } else {
            days.set(day, { day, at: when.valueOf(), amount, description: e.description, category: e.category });
        }
    });

    const items = [];
    groups.forEach((days, key) => {
        const occ = [...days.values()].sort((a, b) => a.day - b.day);
        if (occ.length < 2) return;

        const gaps = occ.slice(1).map((o, i) => o.day - occ[i].day);
        const cadence = pickCadence(gaps, occ.length);
        if (!cadence) return;

        const amounts = occ.map((o) => o.amount);
        if (relativeSpread(amounts) > MAX_AMOUNT_SPREAD) return;

        const last = occ[occ.length - 1];
        const sinceLast = todayDay - last.day;
        if (sinceLast > cadence.period + Math.max(2 * cadence.tolerance, cadence.period / 2)) return; // stopped

        const lastDate = moment.tz(last.day * DAY_MS, "UTC");
        let next = lastDate.clone().add(cadence.step);
        // Skipped cycles: move on to the next date that is not already well past.
        while (dayNumber(next) < todayDay - cadence.tolerance) next = next.add(cadence.step);

        const priceChange = findPriceChange(amounts, cadence);
        const expected = priceChange ? last.amount : median(amounts.slice(-3));

        items.push({
            key,
            label: labelFor(occ, key),
            category: last.category || "Others",
            cadence: cadence.name,
            averageAmount: round2(amounts.reduce((s, a) => s + a, 0) / amounts.length),
            expectedAmount: round2(expected),
            lastAmount: round2(last.amount),
            lastDate: lastDate.format("YYYY-MM-DD"),
            nextDate: next.format("YYYY-MM-DD"),
            occurrences: occ.length,
            monthlyAmount: round2(expected * cadence.perMonth),
            priceChange,
            _cadence: cadence,
            _next: next,
        });
    });

    items.sort((a, b) => (a.nextDate < b.nextDate ? -1 : a.nextDate > b.nextDate ? 1 : b.expectedAmount - a.expectedAmount));

    // Still to come this month (weekly charges can be due several times).
    const upcomingItems = [];
    const monthStartDay = dayNumber(monthStart);
    const monthEndDay = dayNumber(monthEnd);
    items.forEach((item) => {
        for (let due = item._next.clone(); dayNumber(due) <= monthEndDay; due = due.add(item._cadence.step)) {
            const day = dayNumber(due);
            if (day < monthStartDay) continue;
            upcomingItems.push({
                key: item.key,
                label: item.label,
                category: item.category,
                cadence: item.cadence,
                date: due.format("YYYY-MM-DD"),
                amount: item.expectedAmount,
                overdue: day < todayDay,
            });
        }
    });
    upcomingItems.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    const clean = items.map(({ _cadence, _next, ...rest }) => rest);
    return {
        asOf: today.format("YYYY-MM-DD"),
        timezone: zone,
        monthlyTotal: round2(clean.reduce((s, i) => s + i.monthlyAmount, 0)),
        items: clean,
        upcoming: {
            total: round2(upcomingItems.reduce((s, i) => s + i.amount, 0)),
            count: upcomingItems.length,
            items: upcomingItems,
        },
    };
}

module.exports = { detectRecurring, normalizeDescription, WINDOW_MONTHS };
