/**
 * Financial analysis for GET /api/expenses/analysis: a few clear, actionable sections instead of
 * a wall of charts. Pure — no database, no clock of its own (the route passes `now`).
 *
 *   computeFullAnalysis(expenses, { incomes, budgets, now, tz }) → {
 *     ...the original keys (./expenseAnalysisLegacy.js), unchanged for API compatibility,
 *     version: 2, asOf, timezone, empty, hasIncome, history: { firstMonth, months },
 *     glance, rule503020, trend, changes, commitments, budgets, outlook, insights,
 *   }
 *
 * Definitions (the page says the same in words):
 *   spent        expenses except Investments.
 *   invested     the Investments category: money set aside, so it is part of what was saved.
 *   saved        income − spent.  savingsRate = saved / income (null without income).
 *   50/30/20     needs = Needs + Food (eating is essential and the app can't tell groceries from
 *                delivery), wants = Wants + Others (unlabelled spending treated as discretionary),
 *                savings = what is left of income — invested money included.
 *   "usual"      the average of up to 6 earlier complete months. Mid-month, "what changed"
 *                compares the 1st–today of this month with the 1st–same day of those months, so
 *                a rent paid on the 1st or a salary-week splurge is compared like with like.
 */
const moment = require("moment-timezone");
const { detectRecurring, normalizeDescription, WINDOW_MONTHS } = require("./recurringExpenses");
const { computeLegacyAnalysis } = require("./expenseAnalysisLegacy");

const DEFAULT_TZ = "Asia/Kolkata";
const INVESTMENTS = "Investments";
const NEEDS_BUCKET = ["Needs", "Food"];
const WANTS_BUCKET = ["Wants", "Others"];
const TARGETS = { needs: 50, wants: 30, savings: 20 };

const TREND_MONTHS = 12;
const BASELINE_MONTHS = 6;
const RULE_MONTHS = 3;
// Before this day of the month there is too little of it to compare; "what changed" then looks at
// last month instead, and pace-based insights stay quiet.
const MIN_DAYS_FOR_PACE = 7;
const MAX_INSIGHTS = 5;

// ─── small helpers ─────────────────────────────────────────────────────────

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const sum = (list) => list.reduce((s, r) => s + r.amount, 0);
const pctOf = (part, whole) => (whole > 0 ? round1((part / whole) * 100) : null);
const pctChange = (now, before) => (before > 0 ? round1(((now - before) / before) * 100) : null);
const rate = (income, spent) => (income > 0 ? round1(((income - spent) / income) * 100) : null);

const inrFormat = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const inr = (n) => inrFormat.format(Math.round(Number(n) || 0));
const pctWord = (p) => `${Math.round(Math.abs(p))}%`;
// Past doubling, a percentage ("up 2750%") reads worse than a multiple ("28×").
const timesWord = (now, before) => {
    const x = now / before;
    return `${x >= 10 ? Math.round(x) : Math.round(x * 10) / 10}×`;
};

const median = (values) => {
    if (!values.length) return 0;
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const quantile = (values, q) => {
    if (!values.length) return 0;
    const s = [...values].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

/** Raw documents → { m, key, day, amount, category, description } in the user's timezone. */
function toRows(list, amountField, fallbackCategory, tz) {
    const out = [];
    (Array.isArray(list) ? list : []).forEach((doc) => {
        if (!doc || !doc.date) return;
        const amount = Number(doc[amountField]);
        if (!Number.isFinite(amount) || amount === 0) return;
        const m = moment.tz(doc.date, tz);
        if (!m.isValid()) return;
        out.push({
            m,
            key: m.format("YYYY-MM"),
            day: m.date(),
            amount,
            category: doc.category || fallbackCategory,
            description: String(doc.description || "").trim(),
        });
    });
    return out;
}

// ─── the analysis ──────────────────────────────────────────────────────────

function analyse(expenses, { incomes = [], budgets = {}, now = new Date(), tz = DEFAULT_TZ } = {}) {
    const zone = typeof tz === "string" && moment.tz.zone(tz) ? tz : DEFAULT_TZ;
    const today = moment.tz(now, zone);
    const currentKey = today.format("YYYY-MM");
    const day = today.date();
    const daysInMonth = today.daysInMonth();

    const monthStart = (key) => moment.tz(`${key}-01`, "YYYY-MM-DD", zone);
    const addMonths = (key, n) => monthStart(key).add(n, "months").format("YYYY-MM");
    const shortLabel = (key) => monthStart(key).format("MMM");
    const longLabel = (key) => monthStart(key).format("MMMM");
    const monthLabel = (key) => monthStart(key).format("MMM YYYY");
    const rangeLabel = (keys) => {
        if (!keys.length) return "";
        const first = monthStart(keys[0]);
        const last = monthStart(keys[keys.length - 1]);
        if (keys.length === 1) return last.format("MMM YYYY");
        return first.year() === last.year()
            ? `${first.format("MMM")}–${last.format("MMM YYYY")}`
            : `${first.format("MMM YYYY")}–${last.format("MMM YYYY")}`;
    };

    // Entries dated after this month (typos, planned payments) stay out of every figure.
    const exp = toRows(expenses, "cost", "Others", zone).filter((r) => r.key <= currentKey);
    const inc = toRows(incomes, "amount", "Other", zone).filter((r) => r.key <= currentKey);

    const months = new Map();
    const bucketOf = (key) => {
        if (!months.has(key)) months.set(key, { exp: [], inc: [] });
        return months.get(key);
    };
    exp.forEach((r) => bucketOf(r.key).exp.push(r));
    inc.forEach((r) => bucketOf(r.key).inc.push(r));

    const base = { version: 2, asOf: today.format("YYYY-MM-DD"), timezone: zone };
    const keys = [...months.keys()].sort();
    if (!keys.length) {
        return {
            ...base,
            empty: true,
            hasIncome: false,
            history: { firstMonth: null, months: 0 },
            insights: [{ id: "start", tone: "neutral", text: "Add a few expenses (and your income) and this page will show where your money goes." }],
        };
    }

    const firstKey = keys[0];
    const historyMonths = monthStart(currentKey).diff(monthStart(firstKey), "months") + 1;
    const entriesOf = (key) => months.get(key) || { exp: [], inc: [] };

    /** Totals of one month, optionally only its days 1..maxDay. */
    const totals = (key, maxDay = 31) => {
        const b = entriesOf(key);
        let spent = 0;
        let invested = 0;
        let income = 0;
        const byCategory = {};
        b.exp.forEach((r) => {
            if (r.day > maxDay) return;
            if (r.category === INVESTMENTS) invested += r.amount;
            else {
                spent += r.amount;
                byCategory[r.category] = (byCategory[r.category] || 0) + r.amount;
            }
        });
        b.inc.forEach((r) => {
            if (r.day <= maxDay) income += r.amount;
        });
        return { key, income, spent, invested, byCategory };
    };

    /** Up to n complete months before `key`, oldest first, never before the first month with data. */
    const monthsBefore = (key, n) => {
        const out = [];
        for (let k = addMonths(key, -1); out.length < n && k >= firstKey; k = addMonths(k, -1)) out.unshift(k);
        return out;
    };

    const present = (t) => ({
        key: t.key,
        label: monthLabel(t.key),
        income: round2(t.income),
        spent: round2(t.spent),
        invested: round2(t.invested),
        saved: round2(t.income - t.spent),
        savingsRate: rate(t.income, t.spent),
    });

    // Average of several months. Savings rate only over months that had income: a month before
    // income was being recorded would otherwise read as -100%.
    const average = (list) => {
        if (!list.length) return null;
        const n = list.length;
        const withIncome = list.filter((t) => t.income > 0);
        const income = withIncome.reduce((s, t) => s + t.income, 0);
        const spentWithIncome = withIncome.reduce((s, t) => s + t.spent, 0);
        return {
            months: n,
            label: rangeLabel(list.map((t) => t.key)),
            income: withIncome.length ? round2(income / withIncome.length) : 0,
            incomeMonths: withIncome.length,
            spent: round2(list.reduce((s, t) => s + t.spent, 0) / n),
            invested: round2(list.reduce((s, t) => s + t.invested, 0) / n),
            saved: withIncome.length ? round2((income - spentWithIncome) / withIncome.length) : null,
            savingsRate: rate(income, spentWithIncome),
        };
    };

    // Month-end spend at the current daily pace; single big payments (rent, insurance) are counted
    // once instead of being extrapolated. Same rule as the expenses page's projection.
    const projectSpent = (rows, elapsed, total) => {
        const spending = rows.filter((r) => r.category !== INVESTMENTS && r.day <= elapsed);
        const spent = sum(spending);
        if (elapsed >= total || elapsed <= 0) return spent;
        const oneOffAt = Math.max(1000, spent * 0.25);
        const oneOff = sum(spending.filter((r) => r.amount >= oneOffAt));
        return spent + ((spent - oneOff) / elapsed) * (total - elapsed);
    };

    const hasIncome = inc.some((r) => r.key >= addMonths(currentKey, -(TREND_MONTHS - 1)));
    const current = totals(currentKey);
    const projectedSpent = projectSpent(entriesOf(currentKey).exp, day, daysInMonth);
    const baselineKeys = monthsBefore(currentKey, BASELINE_MONTHS);
    const baselineTotals = baselineKeys.map((k) => totals(k));
    const usual = average(baselineTotals);
    const lastKey = baselineKeys.length ? baselineKeys[baselineKeys.length - 1] : null;
    const last = lastKey ? present(totals(lastKey)) : null;

    // ─── 1. This month at a glance ───
    const projectedRate = rate(current.income, projectedSpent);
    const glance = {
        ...present(current),
        label: today.format("MMMM YYYY"),
        partial: true,
        day,
        daysInMonth,
        projectedSpent: round2(projectedSpent),
        projectedSaved: current.income > 0 ? round2(current.income - projectedSpent) : null,
        projectedSavingsRate: projectedRate,
        lastMonth: last,
        average: usual,
        vsLastMonth: last ? {
            spentPct: pctChange(projectedSpent, last.spent),
            savingsRatePoints: projectedRate !== null && last.savingsRate !== null ? round1(projectedRate - last.savingsRate) : null,
        } : null,
        vsAverage: usual ? {
            spentPct: pctChange(projectedSpent, usual.spent),
            savingsRatePoints: projectedRate !== null && usual.savingsRate !== null ? round1(projectedRate - usual.savingsRate) : null,
        } : null,
    };

    // ─── 2. 50/30/20 ───
    const bucketsOf = (t) => {
        const needs = NEEDS_BUCKET.reduce((s, c) => s + (t.byCategory[c] || 0), 0);
        const wants = t.spent - needs; // Wants, Others and any category the app doesn't know
        return { needs, wants };
    };
    let rule503020;
    {
        const recent = monthsBefore(currentKey, RULE_MONTHS).map((k) => totals(k));
        let basis = recent.filter((t) => t.income > 0);
        let basisInfo;
        if (basis.length) {
            basisInfo = { label: rangeLabel(basis.map((t) => t.key)), months: basis.length, partial: false };
        } else if (current.income > 0) {
            // Only this month has income so far: use it, with spending projected to month end.
            const scale = current.spent > 0 ? projectedSpent / current.spent : 1;
            const byCategory = {};
            Object.entries(current.byCategory).forEach(([c, v]) => { byCategory[c] = v * scale; });
            basis = [{ ...current, spent: projectedSpent, byCategory }];
            basisInfo = { label: `${today.format("MMMM")} (projected)`, months: 1, partial: true };
        }

        if (basis.length) {
            const n = basis.length;
            const income = basis.reduce((s, t) => s + t.income, 0) / n;
            const split = basis.map(bucketsOf);
            const needs = split.reduce((s, b) => s + b.needs, 0) / n;
            const wants = split.reduce((s, b) => s + b.wants, 0) / n;
            const invested = basis.reduce((s, t) => s + t.invested, 0) / n;
            const saved = income - needs - wants;
            const needsPct = pctOf(needs, income);
            const wantsPct = pctOf(wants, income);
            const savedPct = pctOf(saved, income);
            const status = {
                needs: needsPct <= TARGETS.needs ? "ok" : needsPct <= TARGETS.needs + 10 ? "warn" : "bad",
                wants: wantsPct <= TARGETS.wants ? "ok" : wantsPct <= TARGETS.wants + 10 ? "warn" : "bad",
                savings: savedPct >= TARGETS.savings ? "ok" : savedPct >= TARGETS.savings / 2 ? "warn" : "bad",
            };

            let verdict;
            const shortBy = (TARGETS.savings / 100) * income - saved;
            const wantsOver = wants - (TARGETS.wants / 100) * income;
            if (status.savings === "ok" && status.needs === "ok" && status.wants === "ok") {
                verdict = { tone: "good", text: `On the 50/30/20 guide: needs ${Math.round(needsPct)}%, wants ${Math.round(wantsPct)}%, saving ${Math.round(savedPct)}% of income.` };
            } else if (status.savings === "ok") {
                verdict = {
                    tone: "good",
                    text: `You save ${Math.round(savedPct)}% of income, above the 20% guide${status.wants !== "ok" ? `, so wants at ${Math.round(wantsPct)}% are affordable` : ""}${status.needs !== "ok" ? `. Needs at ${Math.round(needsPct)}% are on the high side` : ""}.`,
                };
            } else {
                const now = saved < 0
                    ? `You spend ${inr(-saved)} a month more than comes in`
                    : `You save ${Math.round(savedPct)}% of income, ${Math.round(TARGETS.savings - savedPct)} points short of 20%`;
                if (wantsOver > 0) {
                    const cut = Math.min(wantsOver, shortBy);
                    verdict = {
                        tone: "bad",
                        text: `${now}. Wants are ${Math.round(wantsPct)}% (guide 30%): trimming ${inr(cut)} a month there ${cut >= shortBy ? "gets you to 20%" : "closes part of the gap"}.`,
                    };
                } else {
                    verdict = {
                        tone: "bad",
                        text: `${now}. Needs take ${Math.round(needsPct)}%, so reaching 20% means ${inr(shortBy)} a month less spending or more income.`,
                    };
                }
            }

            rule503020 = {
                available: true,
                basis: basisInfo,
                income: round2(income),
                buckets: [
                    { key: "needs", label: "Needs", categories: NEEDS_BUCKET, amount: round2(needs), pct: needsPct, target: TARGETS.needs, direction: "max", status: status.needs },
                    { key: "wants", label: "Wants", categories: WANTS_BUCKET, amount: round2(wants), pct: wantsPct, target: TARGETS.wants, direction: "max", status: status.wants },
                    { key: "savings", label: "Savings", categories: [], amount: round2(saved), pct: savedPct, target: TARGETS.savings, direction: "min", status: status.savings, invested: round2(invested) },
                ],
                verdict,
            };
        } else {
            // No income anywhere near: still useful to see how spending splits.
            const spendBasis = recent.length ? recent : [current];
            const split = spendBasis.map(bucketsOf);
            const needs = split.reduce((s, b) => s + b.needs, 0);
            const wants = split.reduce((s, b) => s + b.wants, 0);
            rule503020 = {
                available: false,
                basis: { label: recent.length ? rangeLabel(recent.map((t) => t.key)) : `${today.format("MMMM")} so far`, months: spendBasis.length },
                spending: {
                    needs: round2(needs / spendBasis.length),
                    wants: round2(wants / spendBasis.length),
                    needsPct: pctOf(needs, needs + wants),
                    wantsPct: pctOf(wants, needs + wants),
                },
            };
        }
    }

    // ─── 3. Trend (savings rate, or spending without income) ───
    const trendKeys = [];
    for (let k = addMonths(currentKey, -(TREND_MONTHS - 1)); k <= currentKey; k = addMonths(k, 1)) {
        if (k >= firstKey) trendKeys.push(k);
    }
    const trendMonths = trendKeys.map((k) => ({ ...present(totals(k)), short: shortLabel(k), partial: k === currentKey }));
    const completeTrend = trendKeys.filter((k) => k !== currentKey).map((k) => totals(k));
    const trend = {
        months: trendMonths,
        average: average(completeTrend),
        target: TARGETS.savings,
    };

    // ─── 4. What changed ───
    let changes;
    {
        let focusKey;
        let throughDay;
        let partial;
        if (day >= MIN_DAYS_FOR_PACE) {
            focusKey = currentKey;
            throughDay = day;
            partial = day < daysInMonth;
        } else {
            focusKey = lastKey;
            throughDay = 31;
            partial = false;
        }
        const compareKeys = focusKey ? monthsBefore(focusKey, BASELINE_MONTHS) : [];
        if (!focusKey || compareKeys.length < 2) {
            changes = { available: false, reason: "Needs at least two earlier months of expenses to compare with." };
        } else {
            const focusRows = entriesOf(focusKey).exp.filter((r) => r.day <= throughDay && r.category !== INVESTMENTS);
            const windowRows = (k) => entriesOf(k).exp.filter((r) => r.category !== INVESTMENTS && r.day <= Math.min(throughDay, monthStart(k).daysInMonth()));
            const n = compareKeys.length;

            const group = (rows, keyOf) => {
                const map = new Map();
                rows.forEach((r) => {
                    const k = keyOf(r);
                    if (!k) return;
                    map.set(k, (map.get(k) || 0) + r.amount);
                });
                return map;
            };
            const nowCat = group(focusRows, (r) => r.category);
            const usualCat = new Map();
            compareKeys.forEach((k) => group(windowRows(k), (r) => r.category).forEach((v, c) => usualCat.set(c, (usualCat.get(c) || 0) + v / n)));

            const movers = (nowMap, usualMap, minDiff, minPct) => [...new Set([...nowMap.keys(), ...usualMap.keys()])]
                .map((k) => {
                    const a = nowMap.get(k) || 0;
                    const b = usualMap.get(k) || 0;
                    return { key: k, now: round2(a), usual: round2(b), diff: round2(a - b), pct: pctChange(a, b) };
                })
                .filter((x) => Math.abs(x.diff) >= minDiff && (x.usual === 0 ? x.now >= minDiff * 2 : Math.abs(x.pct) >= minPct))
                .sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff));

            const categories = movers(nowCat, usualCat, 500, 15).slice(0, 3).map(({ key, ...rest }) => ({ category: key, ...rest }));

            // Merchants: descriptions grouped the way recurring payments are ("Swiggy order 123" = "swiggy order").
            const labels = new Map();
            const keyOf = (r) => {
                const k = normalizeDescription(r.description);
                if (k && (!labels.has(k) || r.m.isAfter(labels.get(k).m))) labels.set(k, r);
                return k;
            };
            const nowMerchant = group(focusRows, keyOf);
            const usualMerchant = new Map();
            compareKeys.forEach((k) => group(windowRows(k), keyOf).forEach((v, m) => usualMerchant.set(m, (usualMerchant.get(m) || 0) + v / n)));
            const merchantMovers = movers(nowMerchant, usualMerchant, 500, 25);

            // One-off spends: far above that category's usual transaction size, and not a payment
            // that comes round anyway (rent, recurring bills, or a similar amount seen before).
            const recurringKeys = new Set();
            try {
                detectRecurring(expenses, { now, tz: zone }).items.forEach((i) => recurringKeys.add(i.key));
            } catch (_) {
                // detection is a nicety here; without it outliers just skip the exclusion
            }
            const history = compareKeys.flatMap((k) => entriesOf(k).exp.filter((r) => r.category !== INVESTMENTS && r.amount > 0));
            const seenBefore = (r, k) => history.some((h) => normalizeDescription(h.description) === k && h.amount >= r.amount * 0.6);
            const outliers = focusRows
                .filter((r) => r.amount >= 2000)
                .map((r) => {
                    const sizes = history.filter((h) => h.category === r.category).map((h) => h.amount);
                    if (sizes.length < 4) return null;
                    const typical = median(sizes);
                    const k = normalizeDescription(r.description);
                    if (r.amount < 3 * typical || r.amount < quantile(sizes, 0.9)) return null;
                    if (k && (recurringKeys.has(k) || seenBefore(r, k))) return null;
                    return {
                        key: k,
                        date: r.m.format("YYYY-MM-DD"),
                        description: r.description.slice(0, 60) || r.category,
                        category: r.category,
                        amount: round2(r.amount),
                        typical: round2(typical),
                        times: round1(r.amount / typical),
                    };
                })
                .filter(Boolean)
                .sort((a, b) => b.amount - a.amount)
                .slice(0, 3);
            // A one-off is listed once, under one-off spends, not again as a merchant that moved.
            const outlierKeys = new Set(outliers.map((o) => o.key).filter(Boolean));
            outliers.forEach((o) => { delete o.key; });
            const merchants = merchantMovers.filter((m) => !outlierKeys.has(m.key)).slice(0, 3).map(({ key, ...rest }) => ({
                name: (labels.get(key) && labels.get(key).description.slice(0, 40)) || key,
                category: labels.get(key) ? labels.get(key).category : null,
                ...rest,
            }));

            const nowTotal = sum(focusRows);
            const usualTotal = compareKeys.reduce((s, k) => s + sum(windowRows(k)), 0) / n;
            const focusStart = monthStart(focusKey);
            changes = {
                available: true,
                focus: {
                    key: focusKey,
                    partial,
                    throughDay: partial ? throughDay : focusStart.daysInMonth(),
                    label: partial ? `${focusStart.format("MMM")} 1–${throughDay}` : focusStart.format("MMMM"),
                },
                baseline: { months: n, label: rangeLabel(compareKeys) },
                total: { now: round2(nowTotal), usual: round2(usualTotal), diff: round2(nowTotal - usualTotal), pct: pctChange(nowTotal, usualTotal) },
                categories,
                merchants,
                outliers,
            };
        }
    }

    // ─── 5. Fixed vs variable: recurring commitments ───
    let commitments = null;
    try {
        const since = today.clone().subtract(WINDOW_MONTHS, "months").startOf("day");
        const recent = (Array.isArray(expenses) ? expenses : []).filter((e) => e && e.date && moment(e.date).isSameOrAfter(since));
        const rec = detectRecurring(recent, { now, tz: zone });
        if (rec.items.length) {
            const spendBase = usual && usual.spent > 0 ? usual.spent : projectedSpent;
            const incomeBase = usual && usual.income > 0 ? usual.income : current.income;
            commitments = {
                monthlyTotal: rec.monthlyTotal,
                count: rec.items.length,
                shareOfSpending: pctOf(rec.monthlyTotal, spendBase),
                shareOfIncome: pctOf(rec.monthlyTotal, incomeBase),
                items: [...rec.items]
                    .sort((a, b) => b.monthlyAmount - a.monthlyAmount)
                    .slice(0, 5)
                    .map((i) => ({
                        label: i.label, category: i.category, cadence: i.cadence, monthlyAmount: i.monthlyAmount,
                        expectedAmount: i.expectedAmount, nextDate: i.nextDate, priceChange: i.priceChange,
                    })),
                priceHikes: rec.items.filter((i) => i.priceChange).map((i) => ({ label: i.label, ...i.priceChange })),
                upcoming: { total: rec.upcoming.total, count: rec.upcoming.count },
            };
        }
    } catch (_) {
        commitments = null;
    }

    // ─── 6. Budgets ───
    let budgetReport = null;
    const limits = Object.entries(budgets || {}).filter(([c, v]) => c !== INVESTMENTS && Number(v) > 0);
    if (limits.length) {
        const recentKeys = monthsBefore(currentKey, RULE_MONTHS);
        const recentTotals = recentKeys.map((k) => totals(k));
        const items = limits.map(([category, raw]) => {
            const limit = Number(raw);
            const rows = entriesOf(currentKey).exp.filter((r) => r.category === category);
            const used = sum(rows);
            const projected = projectSpent(rows, day, daysInMonth);
            const status = used > limit ? "over" : projected > limit * 1.02 ? "at_risk" : used >= limit * 0.8 ? "warning" : "ok";
            return {
                category,
                limit: round2(limit),
                used: round2(used),
                projected: round2(projected),
                pct: pctOf(used, limit),
                status,
                kept: recentTotals.filter((t) => (t.byCategory[category] || 0) <= limit).length,
                of: recentTotals.length,
            };
        }).sort((a, b) => b.pct - a.pct);
        budgetReport = {
            month: today.format("MMMM"),
            daysLeft: daysInMonth - day,
            items,
            total: {
                limit: round2(items.reduce((s, i) => s + i.limit, 0)),
                used: round2(items.reduce((s, i) => s + i.used, 0)),
                projected: round2(items.reduce((s, i) => s + i.projected, 0)),
            },
        };
    }

    // ─── 7. Outlook ───
    const savingMonths = monthsBefore(currentKey, RULE_MONTHS).map((k) => totals(k)).filter((t) => t.income > 0);
    const recentSaving = average(savingMonths);
    const essentials = baselineTotals.length
        ? baselineTotals.reduce((s, t) => s + NEEDS_BUCKET.reduce((x, c) => x + (t.byCategory[c] || 0), 0), 0) / baselineTotals.length
        : NEEDS_BUCKET.reduce((x, c) => x + (current.byCategory[c] || 0), 0);
    const outlook = {
        projectedSpent: round2(projectedSpent),
        projectedSaved: current.income > 0 ? round2(current.income - projectedSpent) : null,
        monthlySaved: recentSaving ? recentSaving.saved : null,
        savingsRate: recentSaving ? recentSaving.savingsRate : null,
        basisLabel: recentSaving ? recentSaving.label : null,
        yearlySaved: recentSaving && recentSaving.saved !== null ? round2(recentSaving.saved * 12) : null,
        essentialsMonthly: round2(essentials),
        emergencyTarget: round2(essentials * 6),
    };

    // ─── 8. Insights: a few plain sentences, most useful first ───
    const insights = [];
    const add = (id, tone, text) => insights.push({ id, tone, text });
    const paceReady = day >= MIN_DAYS_FOR_PACE;
    const monthName = today.format("MMMM");

    // Categories an insight already talks about, so the next one says something new.
    const mentioned = new Set();

    if (current.income > 0 && paceReady) {
        if (projectedRate < 0) {
            add("savings-rate", "bad", `${monthName} is on pace to spend ${inr(projectedSpent - current.income)} more than its income (${inr(current.income)}).`);
        } else {
            const usualRate = recentSaving ? recentSaving.savingsRate : null;
            const usualWords = recentSaving && recentSaving.months === 1 ? "last month's" : "your usual";
            const vs = usualRate === null ? ""
                : Math.abs(projectedRate - usualRate) < 2 ? `, about ${usualWords} ${Math.round(usualRate)}%`
                    : `, ${projectedRate > usualRate ? "up" : "down"} from ${usualWords} ${Math.round(usualRate)}%`;
            const tone = usualRate !== null && projectedRate < usualRate - 5 ? "bad"
                : projectedRate >= TARGETS.savings ? "good" : "neutral";
            add("savings-rate", tone, `On pace to save ${Math.round(projectedRate)}% of ${monthName}'s income (${inr(current.income - projectedSpent)})${vs}.`);
        }
    }

    if (paceReady && usual && usual.spent > 0) {
        const p = pctChange(projectedSpent, usual.spent);
        if (p !== null && Math.abs(p) >= 15) {
            const what = usual.months === 1 ? `last month's ${inr(usual.spent)}` : `your ${usual.months}-month average of ${inr(usual.spent)}`;
            const how = p >= 100 ? `${timesWord(projectedSpent, usual.spent)}` : `${pctWord(p)} ${p > 0 ? "above" : "below"}`;
            add("pace", p > 0 ? "bad" : "good", `At this pace ${monthName} ends at ${inr(projectedSpent)} spent, ${how} ${what}.`);
        }
    }

    if (budgetReport) {
        const worst = budgetReport.items.find((i) => i.status === "over") || budgetReport.items.find((i) => i.status === "at_risk");
        if (worst && worst.status === "over") {
            mentioned.add(worst.category);
            const left = budgetReport.daysLeft ? ` with ${budgetReport.daysLeft} day${budgetReport.daysLeft === 1 ? "" : "s"} to go` : "";
            add("budget", "bad", `The ${worst.category} budget is overspent by ${inr(worst.used - worst.limit)} (${inr(worst.used)} of ${inr(worst.limit)})${left}.`);
        } else if (worst && paceReady) {
            mentioned.add(worst.category);
            add("budget", "bad", `${worst.category}: ${inr(worst.used)} of the ${inr(worst.limit)} budget used, on pace for ${inr(worst.projected)} by month end.`);
        }
    }

    if (changes && changes.available) {
        const when = changes.focus.partial ? `for ${changes.focus.label}` : `in ${changes.focus.label}`;
        const top = changes.categories.find((c) => !mentioned.has(c.category));
        if (top) {
            mentioned.add(top.category);
            let how;
            if (top.usual <= 0) how = `is ${inr(top.now)} ${when}, where you usually spend nothing`;
            else if (top.pct >= 100) how = `is ${timesWord(top.now, top.usual)} your usual ${when} (${inr(top.usual)} → ${inr(top.now)})`;
            else how = `is ${top.diff > 0 ? "up" : "down"} ${pctWord(top.pct)} on your usual ${when} (${inr(top.usual)} → ${inr(top.now)})`;
            add("category", top.diff > 0 ? "bad" : "good", `${top.category} spending ${how}.`);
        }
        const outlier = changes.outliers[0];
        if (outlier) {
            add("outlier", "neutral", `One-off: ${inr(outlier.amount)} on "${outlier.description}" (${outlier.category}), about ${Math.round(outlier.times)}× your typical ${outlier.category} spend.`);
        }
        const merchant = changes.merchants.find((m) => m.diff > 0 && !mentioned.has(m.category)
            && !(outlier && m.name === outlier.description));
        if (merchant) {
            const when2 = changes.focus.partial ? "so far this month" : `in ${changes.focus.label}`;
            add("merchant", "neutral", merchant.usual < 1
                ? `New: ${inr(merchant.now)} on ${merchant.name} ${when2}.`
                : `${merchant.name}: ${inr(merchant.now)} ${when2} vs ${inr(merchant.usual)} usually.`);
        }
    }

    if (commitments && commitments.priceHikes.length) {
        const h = commitments.priceHikes[0];
        add("price-hike", "bad", `${h.label} went up from ${inr(h.from)} to ${inr(h.to)} (+${Math.round(h.pct)}%).`);
    }

    if (commitments && commitments.monthlyTotal > 0) {
        const share = commitments.shareOfIncome !== null ? `${Math.round(commitments.shareOfIncome)}% of your income` : commitments.shareOfSpending !== null ? `${Math.round(commitments.shareOfSpending)}% of your spending` : null;
        add("committed", "neutral", `${inr(commitments.monthlyTotal)} a month is committed to ${commitments.count} recurring payment${commitments.count === 1 ? "" : "s"}${share ? `, ${share}` : ""}.`);
    }

    if (paceReady && current.invested === 0 && baselineKeys.length) {
        const usualByNow = baselineKeys.reduce((s, k) => s + totals(k, day).invested, 0) / baselineKeys.length;
        if (usualByNow >= 500) add("invest", "neutral", `No investments recorded yet this month; by the ${moment.localeData().ordinal(day)} you've usually put away ${inr(usualByNow)}.`);
    }

    if (rule503020.available) {
        const wants = rule503020.buckets[1];
        if (wants.status === "bad") add("wants", "bad", `Wants take ${Math.round(wants.pct)}% of income (${rule503020.basis.label}), against the 30% guide.`);
    }

    const picked = insights.slice(0, MAX_INSIGHTS);
    if (!hasIncome) {
        const nudge = { id: "add-income", tone: "neutral", text: "Add your income (+ → Income) to see your savings rate and how your spending fits 50/30/20." };
        if (picked.length >= MAX_INSIGHTS) picked[MAX_INSIGHTS - 1] = nudge;
        else picked.push(nudge);
    }

    return {
        ...base,
        empty: false,
        hasIncome,
        history: { firstMonth: firstKey, months: historyMonths },
        glance,
        rule503020,
        trend,
        changes,
        commitments,
        budgets: budgetReport,
        outlook,
        insights: picked,
    };
}

/**
 * @param {object[]} expenses  active expenses: { date, description, category, cost }
 * @param {object}   [options]
 * @param {object[]} [options.incomes]  active income: { date, description, category, amount }
 * @param {object}   [options.budgets]  { [category]: monthly limit }
 * @param {Date}     [options.now]
 * @param {string}   [options.tz]       IANA timezone that decides where months start
 */
const computeFullAnalysis = (expenses, options = {}) => {
    const list = Array.isArray(expenses) ? expenses : [];
    return { ...computeLegacyAnalysis(list), ...analyse(list, options) };
};

module.exports = { computeFullAnalysis, TARGETS, NEEDS_BUCKET, WANTS_BUCKET };
