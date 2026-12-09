const express = require("express");
const mongoose = require("mongoose");
const moment = require("moment-timezone");
const { protect } = require("../middleware/protect");
const { browserOnly, rejectCrossSite } = require("../middleware/browserSession");
const { Expenses, ExpenseDraft, GmailSeenMessage, ExpenseBudget, Income } = require("../config/models");
const { validateExpenseInput, validateIncomeInput } = require("../functions/validateExpense");
const { resolveTimezone, parseYear, yearRange } = require("../functions/periods");
const {
    checkBudgetAlerts, BUDGET_CATEGORIES, cleanLimits, monthSpendByCategory, staleAlertKeys, timeZone,
} = require("../functions/budgetAlerts");
const { detectRecurring, WINDOW_MONTHS } = require("../functions/recurringExpenses");
const router = express.Router();

// State-changing routes only the noteit website/app may call (not MCP clients), JSON only.
const appOnly = [protect, ...browserOnly];

// "Investments" is money set aside, not money spent: summaries report it separately.
const INVESTMENT_CATEGORY = "Investments";

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Savings rate: the share of income not spent. Investments are not spending, so money invested is
// part of what was saved. null without income (there is nothing to take a share of).
const savingsRate = (income, spent) => (income > 0 ? Math.round(((income - spent) / income) * 1000) / 10 : null);

const emptyTotals = () => ({ total: 0, spent: 0, invested: 0, count: 0 });

const addToTotals = (bucket, category, total, count) => {
    bucket.total += total;
    bucket.count += count;
    if (category === INVESTMENT_CATEGORY) bucket.invested += total;
    else bucket.spent += total;
};

const roundTotals = (bucket) => {
    bucket.total = round2(bucket.total);
    bucket.spent = round2(bucket.spent);
    bucket.invested = round2(bucket.invested);
    return bucket;
};

const categoryList = (map) =>
    Object.entries(map)
        .map(([category, v]) => ({ category, total: round2(v.total), count: v.count }))
        .sort((a, b) => b.total - a.total);

// Income fields added next to a bucket's spent/invested. `count` stays the number of expenses.
const addIncomeFields = (bucket, income, incomeCount) => {
    bucket.income = round2(income);
    bucket.incomeCount = incomeCount;
    bucket.saved = round2(income - bucket.spent);
    bucket.savingsRate = savingsRate(income, bucket.spent);
    return bucket;
};

// rows / incomeRows: [{ _id: { year, month, category }, total, count }] -> one year's month/category summary
const buildYearSummary = (year, rows, incomeRows = []) => {
    const summary = {
        year,
        ...emptyTotals(),
        months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, ...emptyTotals(), byCategory: {} })),
        categories: [],
    };
    const categories = {};

    rows.filter((r) => r._id.year === year).forEach(({ _id, total, count }) => {
        const month = summary.months[_id.month - 1];
        if (!month) return;
        addToTotals(summary, _id.category, total, count);
        addToTotals(month, _id.category, total, count);
        month.byCategory[_id.category] = (month.byCategory[_id.category] || 0) + total;
        if (!categories[_id.category]) categories[_id.category] = { total: 0, count: 0 };
        categories[_id.category].total += total;
        categories[_id.category].count += count;
    });

    const monthIncome = summary.months.map(() => ({ total: 0, count: 0 }));
    const incomeCategories = {};
    incomeRows.filter((r) => r._id.year === year).forEach(({ _id, total, count }) => {
        const m = monthIncome[_id.month - 1];
        if (!m) return;
        m.total += total;
        m.count += count;
        if (!incomeCategories[_id.category]) incomeCategories[_id.category] = { total: 0, count: 0 };
        incomeCategories[_id.category].total += total;
        incomeCategories[_id.category].count += count;
    });

    summary.months.forEach((m, i) => {
        roundTotals(m);
        Object.keys(m.byCategory).forEach((c) => { m.byCategory[c] = round2(m.byCategory[c]); });
        addIncomeFields(m, monthIncome[i].total, monthIncome[i].count);
    });
    summary.categories = categoryList(categories);
    summary.incomeCategories = categoryList(incomeCategories);
    roundTotals(summary);
    return addIncomeFields(
        summary,
        monthIncome.reduce((s, m) => s + m.total, 0),
        monthIncome.reduce((s, m) => s + m.count, 0),
    );
};


router.route("/add").post(protect, async (req, res) => {

    const { cost, category, description, date } = req.body;

    // Without this, a cost or date Mongoose cannot cast rejected inside an
    // un-awaited async handler and the request hung until the client gave up.
    const checked = validateExpenseInput({ cost, category, description, date });
    if (checked.error) {
        return res.status(400).json({ message: checked.error });
    }

    try {
        const expense = new Expenses({ user: req.user._id, cost: Number(cost), category, description, date });
        const saved = await expense.save();
        // Fire-and-forget: the response never waits on notifications (checkBudgetAlerts never throws).
        checkBudgetAlerts(req.user._id);
        saved.user = null;
        return res.status(201).json(saved);
    } catch (e) {
        return res.status(400).json({ message: e.message || "Could not save the expense" });
    }

})

// GET /api/expenses              -> every active expense (unchanged; used by the MCP get_expenses tool)
// GET /api/expenses?year=2026&tz=Asia/Kolkata -> only that calendar year, same array shape
router.route("/").get(protect, async (req, res) => {
    if (req.query.year === undefined) {
        const exp = await Expenses.find({ user: req.user._id, isActive: true }).sort({ date: -1, createdAt: -1 }).select("-createdAt").select("-updatedAt").select("-user");

        return res.status(200).json(exp);
    }

    const year = parseYear(req.query.year);
    if (year === null) {
        return res.status(400).json({ message: "Invalid year" });
    }

    try {
        const { start, end } = yearRange(year, resolveTimezone(req.query.tz));
        const exp = await Expenses.find({ user: req.user._id, isActive: true, date: { $gte: start, $lt: end } })
            .sort({ date: -1, createdAt: -1 })
            .select("-createdAt -updatedAt -user");

        return res.status(200).json(exp);
    } catch (e) {
        return res.status(500).json({ message: e.message || "Failed to load expenses" });
    }
})

// GET /api/expenses/summary?year=2026&tz=Asia/Kolkata
// Month/category aggregates for `year` and `year - 1`, per-year totals across all years,
// and (when `year` is the current year) last year's totals up to the same calendar day.
// Every bucket also carries income, incomeCount, saved (income − spent) and savingsRate (% of
// income not spent, null without income); `count` stays the number of expenses.
router.route("/summary").get(protect, async (req, res) => {
    const tz = resolveTimezone(req.query.tz);
    const now = moment.tz(tz);
    const year = req.query.year === undefined ? now.year() : parseYear(req.query.year);
    if (year === null) {
        return res.status(400).json({ message: "Invalid year" });
    }

    try {
        // Aggregation pipelines are not cast by Mongoose, and req.user may come from the Redis cache
        // with a string _id.
        const userId = new mongoose.Types.ObjectId(String(req.user._id));
        const base = { user: userId, isActive: true };
        const previous = yearRange(year - 1, tz);
        const current = yearRange(year, tz);
        const category = { $ifNull: ["$category", "Others"] };
        const inTz = (op) => ({ [op]: { date: "$date", timezone: tz } });

        const isCurrentYear = year === now.year();
        const today = now.clone().startOf("day");
        // Same period last year = Jan 1 .. same calendar day (inclusive).
        const samePeriodEnd = isCurrentYear ? today.clone().subtract(1, "year").add(1, "day") : null;

        const incomeCategory = { $ifNull: ["$category", "Other"] };

        const [yearRows, monthRows, samePeriodRows, incomeYearRows, incomeMonthRows, incomeSameRows] = await Promise.all([
            Expenses.aggregate([
                { $match: { ...base, date: { $type: "date" } } },
                { $group: { _id: { year: inTz("$year"), category }, total: { $sum: "$cost" }, count: { $sum: 1 } } },
            ]),
            Expenses.aggregate([
                { $match: { ...base, date: { $gte: previous.start, $lt: current.end } } },
                {
                    $group: {
                        _id: { year: inTz("$year"), month: inTz("$month"), category },
                        total: { $sum: "$cost" },
                        count: { $sum: 1 },
                    },
                },
            ]),
            samePeriodEnd
                ? Expenses.aggregate([
                    { $match: { ...base, date: { $gte: previous.start, $lt: samePeriodEnd.toDate() } } },
                    { $group: { _id: category, total: { $sum: "$cost" }, count: { $sum: 1 } } },
                ])
                : Promise.resolve(null),
            // Income, in the same shapes, so months can show income, saved and savings rate.
            Income.aggregate([
                { $match: { ...base, date: { $type: "date" } } },
                { $group: { _id: { year: inTz("$year") }, total: { $sum: "$amount" }, count: { $sum: 1 } } },
            ]),
            Income.aggregate([
                { $match: { ...base, date: { $gte: previous.start, $lt: current.end } } },
                {
                    $group: {
                        _id: { year: inTz("$year"), month: inTz("$month"), category: incomeCategory },
                        total: { $sum: "$amount" },
                        count: { $sum: 1 },
                    },
                },
            ]),
            samePeriodEnd
                ? Income.aggregate([
                    { $match: { ...base, date: { $gte: previous.start, $lt: samePeriodEnd.toDate() } } },
                    { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
                ])
                : Promise.resolve(null),
        ]);

        const years = {};
        yearRows.forEach(({ _id, total, count }) => {
            if (_id.year == null) return;
            if (!years[_id.year]) years[_id.year] = { year: _id.year, ...emptyTotals() };
            addToTotals(years[_id.year], _id.category, total, count);
        });
        const yearIncome = {};
        incomeYearRows.forEach(({ _id, total, count }) => {
            if (_id.year == null) return;
            yearIncome[_id.year] = { total, count };
            // A year with income but no expenses is still a year with data.
            if (!years[_id.year]) years[_id.year] = { year: _id.year, ...emptyTotals() };
        });

        let previousSamePeriod = null;
        if (samePeriodRows) {
            const totals = emptyTotals();
            const categories = {};
            samePeriodRows.forEach(({ _id, total, count }) => {
                addToTotals(totals, _id, total, count);
                categories[_id] = { total, count };
            });
            const sameIncome = (incomeSameRows && incomeSameRows[0]) || { total: 0, count: 0 };
            previousSamePeriod = addIncomeFields({
                from: `${year - 1}-01-01`,
                to: samePeriodEnd.clone().subtract(1, "day").format("YYYY-MM-DD"),
                ...roundTotals(totals),
                categories: categoryList(categories),
            }, sameIncome.total, sameIncome.count);
        }

        return res.status(200).json({
            year,
            timezone: tz,
            asOf: isCurrentYear ? today.format("YYYY-MM-DD") : null,
            years: Object.values(years)
                .map((y) => addIncomeFields(roundTotals(y), (yearIncome[y.year] || {}).total || 0, (yearIncome[y.year] || {}).count || 0))
                .sort((a, b) => a.year - b.year),
            current: buildYearSummary(year, monthRows, incomeMonthRows),
            previous: buildYearSummary(year - 1, monthRows, incomeMonthRows),
            previousSamePeriod,
        });
    } catch (e) {
        return res.status(500).json({ message: e.message || "Summary failed" });
    }
})

router.route("/remove/:id").delete(protect, async (req, res) => {
    const exp = await Expenses.findById(req.params.id);
    if (exp.user.toString() !== req.user._id.toString()) {
        res.status(401);
        throw new Error("No access!");
    }
    if (exp) {
        exp.isActive = false;
        await exp.save();
    } else {
        throw new Error({ message: "No expense Found" })
    }

    res.status(200).json({ message: "Deleted!" })
})

// ─── Gmail drafts ────────────────────────────────────────────────────────────
// Website/app sessions only (not MCP), JSON bodies, no cross-site requests.

const draftGuards = [protect, ...browserOnly];
const LEDGER_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const isObjectId = (id) => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id);

const presentDraft = (d) => ({
    _id: d._id,
    kind: d.kind === "income" ? "income" : "expense",
    cost: d.cost,
    currency: d.currency,
    category: d.category,
    description: d.description,
    merchant: d.merchant,
    date: d.date,
    transactionType: d.transactionType,
    paymentMethod: d.paymentMethod,
    paymentChannel: d.paymentChannel,
    bankName: d.bankName,
    cardId: d.cardId,
    senderDomain: d.senderDomain,
    extractionConfidence: d.extractionConfidence,
    categoryConfidence: d.categoryConfidence,
    needsReview: d.needsReview,
    createdAt: d.createdAt,
});

const settle = (userId, sourceRef, outcome) =>
    GmailSeenMessage.updateOne(
        { user: userId, sourceRef },
        { $set: { outcome, expiresAt: new Date(Date.now() + LEDGER_TTL_MS) } },
        { upsert: true },
    ).catch(() => {});

// Put a claimed draft back when saving it failed, so the user can retry.
const restoreDraft = (draft) => ExpenseDraft.create(draft.toObject()).catch(() => {});

router.get("/drafts", draftGuards, async (req, res) => {
    try {
        const drafts = await ExpenseDraft.find({ user: req.user._id }).sort({ date: -1, createdAt: -1 }).limit(200).lean();
        return res.status(200).json(drafts.map(presentDraft));
    } catch (e) {
        return res.status(500).json({ message: "Failed to load drafts" });
    }
});

// An income draft (a credit alert) accepted into Income: same claim / restore / ledger rules as an expense.
async function acceptIncomeDraft(req, res, body) {
    const edits = validateIncomeInput(
        { cost: body.cost, category: body.category, description: body.description, date: body.date },
        { partial: true, draft: true },
    );
    if (edits.error) return res.status(400).json({ message: edits.error });

    let draft;
    try {
        draft = await ExpenseDraft.findOneAndDelete({ _id: req.params.id, user: req.user._id, kind: "income" })
            .select("+sourceRef +generation");
    } catch (e) {
        return res.status(500).json({ message: "Could not accept the draft" });
    }
    if (!draft) return res.status(404).json({ message: "Draft not found" });

    const pick = (field, fallback) => (edits.value[field] !== undefined ? edits.value[field] : fallback);
    const final = validateIncomeInput({
        amount: pick("amount", draft.cost),
        category: pick("category", draft.category),
        description: pick("description", draft.description),
        date: pick("date", draft.date.toISOString()),
    }, { draft: true });
    if (final.error) {
        await restoreDraft(draft);
        return res.status(400).json({ message: final.error });
    }

    let income;
    try {
        income = await Income.create({
            user: req.user._id,
            amount: final.value.amount,
            category: final.value.category,
            description: final.value.description || final.value.category,
            date: final.value.date,
            source: "gmail",
            sourceRef: draft.sourceRef,
        });
    } catch (e) {
        if (e && e.code === 11000) {
            await settle(req.user._id, draft.sourceRef, "accepted");
            return res.status(200).json({ alreadyAccepted: true });
        }
        await restoreDraft(draft);
        return res.status(500).json({ message: "Could not save the income" });
    }

    await settle(req.user._id, draft.sourceRef, "accepted");
    const saved = income.toObject();
    delete saved.user;
    delete saved.sourceRef;
    return res.status(201).json({ kind: "income", income: saved });
}

// Accept: optional edits { cost, category, description, date }, then the draft
// becomes a real expense (or, for an income draft, an Income entry). Claiming
// with findOneAndDelete first means a double tap, or an accept racing a
// decline, can only ever win once.
router.post("/drafts/:id/accept", draftGuards, async (req, res) => {
    if (!isObjectId(req.params.id)) return res.status(404).json({ message: "Draft not found" });
    const body = req.body && typeof req.body === "object" ? req.body : {};

    // Which rules apply (and where it ends up) depends on the draft's kind.
    let kind;
    try {
        const found = await ExpenseDraft.findOne({ _id: req.params.id, user: req.user._id }).select("kind").lean();
        if (!found) return res.status(404).json({ message: "Draft not found" });
        kind = found.kind === "income" ? "income" : "expense";
    } catch (e) {
        return res.status(500).json({ message: "Could not accept the draft" });
    }
    if (kind === "income") return acceptIncomeDraft(req, res, body);

    const edits = validateExpenseInput(
        { cost: body.cost, category: body.category, description: body.description, date: body.date },
        { strict: true, partial: true },
    );
    if (edits.error) return res.status(400).json({ message: edits.error });

    let draft;
    try {
        // kind: older drafts have none, and they are expenses.
        draft = await ExpenseDraft.findOneAndDelete({ _id: req.params.id, user: req.user._id, kind: { $ne: "income" } })
            .select("+sourceRef +generation +embedding +modelVersion");
    } catch (e) {
        return res.status(500).json({ message: "Could not accept the draft" });
    }
    if (!draft) return res.status(404).json({ message: "Draft not found" });

    const merged = {
        cost: edits.value.cost !== undefined ? edits.value.cost : draft.cost,
        category: edits.value.category !== undefined ? edits.value.category : draft.category,
        description: edits.value.description !== undefined ? edits.value.description : draft.description,
        date: edits.value.date !== undefined ? edits.value.date : draft.date.toISOString(),
    };
    const final = validateExpenseInput(merged, { strict: true });
    if (final.error) {
        await restoreDraft(draft);
        return res.status(400).json({ message: final.error });
    }

    let expense;
    try {
        expense = await Expenses.create({
            user: req.user._id,
            cost: final.value.cost,
            category: final.value.category,
            description: final.value.description,
            date: final.value.date,
            source: "gmail",
            sourceRef: draft.sourceRef,
        });
    } catch (e) {
        if (e && e.code === 11000) {
            // This email was already accepted (a concurrent request won).
            await settle(req.user._id, draft.sourceRef, "accepted");
            return res.status(200).json({ alreadyAccepted: true });
        }
        await restoreDraft(draft);
        return res.status(500).json({ message: "Could not save the expense" });
    }

    await settle(req.user._id, draft.sourceRef, "accepted");
    checkBudgetAlerts(req.user._id); // fire-and-forget, never throws
    // Per-user learning: remember which category this user gives this merchant.
    require("../services/gmailExpenses/personalMemory")
        .remember(req.user._id, {
            modelVersion: draft.modelVersion,
            embedding: draft.embedding,
            category: final.value.category,
            merchant: draft.merchant,
        })
        .catch(() => {});

    const saved = expense.toObject();
    delete saved.user;
    delete saved.sourceRef;
    return res.status(201).json({ expense: saved });
});

// Decline: delete the draft; ?ignoreSender=1 also stops drafting from that sender.
router.delete("/drafts/:id", draftGuards, async (req, res) => {
    if (!isObjectId(req.params.id)) return res.status(404).json({ message: "Draft not found" });
    try {
        const draft = await ExpenseDraft.findOneAndDelete({ _id: req.params.id, user: req.user._id }).select("+sourceRef");
        if (!draft) return res.status(404).json({ message: "Draft not found" });
        await settle(req.user._id, draft.sourceRef, "declined");
        if (req.query.ignoreSender === "1" && draft.senderDomain) {
            await require("../services/gmailExpenses/accounts").addIgnoredSender(req.user._id, draft.senderDomain);
        }
        return res.status(200).json({ declined: true });
    } catch (e) {
        return res.status(500).json({ message: "Could not decline the draft" });
    }
});

// GET /api/expenses/analysis?tz=Asia/Kolkata — see functions/expenseAnalysis.js for the shape.
// The original keys (monthlyData, overview, healthScore, …) are still in the response.
router.route("/analysis").get(protect, async (req, res) => {
    try {
        const { computeFullAnalysis } = require("../functions/expenseAnalysis");
        const [expenses, incomes, budgetDoc] = await Promise.all([
            Expenses.find({ user: req.user._id, isActive: true })
                .sort({ date: -1, createdAt: -1 })
                .select("date description category cost")
                .lean(),
            Income.find({ user: req.user._id, isActive: true })
                .select("date description category amount")
                .lean(),
            ExpenseBudget.findOne({ user: req.user._id }).select("limits").lean(),
        ]);

        const analysis = computeFullAnalysis(expenses, {
            incomes,
            budgets: cleanLimits(budgetDoc && budgetDoc.limits),
            now: new Date(),
            tz: resolveTimezone(req.query.tz, timeZone()),
        });
        return res.status(200).json(analysis);
    } catch (e) {
        res.status(500).json({ message: e.message || "Analysis failed" });
    }
})

// ─── Monthly budgets ─────────────────────────────────────────────────────────
// { limits: { [category]: amount } }. They drive the page's budget bars and checkBudgetAlerts.

const MAX_BUDGET = 1e9;

// PUT replaces the whole set: a category that is missing, empty or 0 has no budget.
const parseLimits = (input) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "limits must be an object" };
    const limits = {};
    for (const [category, raw] of Object.entries(input)) {
        if (!BUDGET_CATEGORIES.includes(category)) {
            return { error: `Budgets can only be set for ${BUDGET_CATEGORIES.join(", ")}` };
        }
        if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) continue;
        const amount = typeof raw === "string" ? Number(raw.trim()) : raw;
        if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > MAX_BUDGET) {
            return { error: `${category}: budget must be more than 0 and at most 1,00,00,00,000` };
        }
        const rounded = round2(amount);
        if (rounded > 0) limits[category] = rounded;
    }
    return { value: limits };
};

router.get("/budgets", protect, async (req, res) => {
    try {
        const doc = await ExpenseBudget.findOne({ user: req.user._id }).select("limits").lean();
        return res.status(200).json({ limits: cleanLimits(doc && doc.limits), categories: BUDGET_CATEGORIES });
    } catch (e) {
        return res.status(500).json({ message: "Failed to load budgets" });
    }
});

router.put("/budgets", appOnly, async (req, res) => {
    const parsed = parseLimits(req.body && req.body.limits);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    const limits = parsed.value;

    try {
        const user = new mongoose.Types.ObjectId(String(req.user._id));
        const existing = await ExpenseBudget.findOne({ user }).select("alerted").lean();
        const update = { $set: { limits } };
        if (existing && existing.alerted && existing.alerted.length) {
            const now = moment.tz(timeZone());
            const spend = await monthSpendByCategory(user, now);
            const stale = staleAlertKeys(existing.alerted, limits, spend, now.format("YYYY-MM"));
            // $pull of exact keys, not a rewrite of the array: an alert claimed meanwhile survives.
            if (stale.length) update.$pull = { alerted: { $in: stale } };
        }

        const save = () => ExpenseBudget.findOneAndUpdate({ user }, update, { upsert: true, new: true }).select("limits").lean();
        let doc;
        try {
            doc = await save();
        } catch (e) {
            if (!(e && e.code === 11000)) throw e;
            doc = await save(); // two first-time saves raced on the unique user index; the doc exists now
        }
        return res.status(200).json({ limits: cleanLimits(doc && doc.limits), categories: BUDGET_CATEGORIES });
    } catch (e) {
        return res.status(500).json({ message: "Could not save budgets" });
    }
});

// ─── Export ──────────────────────────────────────────────────────────────────
// GET /api/expenses/export?format=csv|xlsx&year=2026&tz=Asia/Kolkata   (no year → every year)
// Columns: Date (local YYYY-MM-DD), Description, Category, Amount, Source; oldest first.

const EXPORT_HEADER = ["Date", "Description", "Category", "Amount", "Source"];
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
// Control characters are invalid in XLSX's XML and only ever got into a description by accident.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

const exportRow = (e, tz) => {
    const when = e.date ? moment(e.date) : null;
    return {
        date: when && when.isValid() ? when.tz(tz).format("YYYY-MM-DD") : "",
        description: (e.description == null ? "" : String(e.description)).replace(CONTROL_CHARS, "").slice(0, 32000),
        category: e.category || "Others",
        amount: round2(e.cost),
        source: e.source || "manual",
    };
};

// A spreadsheet runs a cell starting with = + - @ (or tab / CR) as a formula: a leading quote keeps
// a description like "=HYPERLINK(...)" plain text. Amounts are numbers and are written as-is.
const csvCell = (value) => {
    if (typeof value === "number") return String(value);
    let s = String(value);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// RFC 4180 (CRLF rows), with a UTF-8 BOM so Excel reads ₹ and other non-ASCII text correctly.
const toCsv = (rows) =>
    "﻿" +
    [EXPORT_HEADER, ...rows.map((r) => [r.date, r.description, r.category, r.amount, r.source])]
        .map((cells) => cells.map(csvCell).join(","))
        .join("\r\n") +
    "\r\n";

async function toXlsx(rows, sheetName) {
    const ExcelJS = require("exceljs");
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "noteit";
    workbook.created = new Date();
    const sheet = workbook.addWorksheet(sheetName, { views: [{ state: "frozen", ySplit: 1 }] });
    const amountFormat = '"₹"#,##0.00;-"₹"#,##0.00';
    sheet.columns = [
        { header: EXPORT_HEADER[0], key: "date", width: 12, style: { numFmt: "yyyy-mm-dd" } },
        { header: EXPORT_HEADER[1], key: "description", width: 42 },
        { header: EXPORT_HEADER[2], key: "category", width: 14 },
        { header: EXPORT_HEADER[3], key: "amount", width: 15, style: { numFmt: amountFormat } },
        { header: EXPORT_HEADER[4], key: "source", width: 10 },
    ];
    const header = sheet.getRow(1);
    header.font = { bold: true };
    header.alignment = { vertical: "middle" };
    header.eachCell((cell) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8E6FB" } };
        cell.border = { bottom: { style: "thin", color: { argb: "FF7A6FF0" } } };
    });

    rows.forEach((r) => {
        // A real date cell (sortable, filterable): the local calendar day at UTC midnight, which is
        // how exceljs turns a Date into an Excel serial.
        const [y, m, d] = r.date ? r.date.split("-").map(Number) : [];
        sheet.addRow({ ...r, date: r.date ? new Date(Date.UTC(y, m - 1, d)) : null });
    });
    if (!rows.length) return workbook.xlsx.writeBuffer();

    sheet.autoFilter = { from: "A1", to: `E${rows.length + 1}` };
    const range = (col) => `${col}2:${col}${rows.length + 1}`;
    const sum = (pick) => round2(rows.filter(pick).reduce((s, r) => s + r.amount, 0));
    sheet.addRow({});
    // Like the expenses page: Investments are reported apart from spending.
    const totals = [
        ["Total spent", `SUMIF(${range("C")},"<>${INVESTMENT_CATEGORY}",${range("D")})`, sum((r) => r.category !== INVESTMENT_CATEGORY)],
        ["Invested", `SUMIF(${range("C")},"${INVESTMENT_CATEGORY}",${range("D")})`, sum((r) => r.category === INVESTMENT_CATEGORY)],
        ["Total", `SUM(${range("D")})`, sum(() => true)],
    ];
    totals.forEach(([label, formula, result]) => {
        const row = sheet.addRow({ description: label, amount: { formula, result } });
        row.font = { bold: true };
    });
    return workbook.xlsx.writeBuffer();
}

router.get("/export", protect, rejectCrossSite, async (req, res) => {
    const format = req.query.format === undefined ? "csv" : String(req.query.format).toLowerCase();
    if (format !== "csv" && format !== "xlsx") {
        return res.status(400).json({ message: "format must be csv or xlsx" });
    }
    let year = null;
    if (req.query.year !== undefined && req.query.year !== "" && req.query.year !== "all") {
        year = parseYear(req.query.year);
        if (year === null) return res.status(400).json({ message: "Invalid year" });
    }
    const tz = resolveTimezone(req.query.tz);

    try {
        const filter = { user: req.user._id, isActive: true };
        if (year !== null) {
            const { start, end } = yearRange(year, tz);
            filter.date = { $gte: start, $lt: end };
        }
        const expenses = await Expenses.find(filter)
            .sort({ date: 1, createdAt: 1 })
            .select("date description category cost source")
            .lean();
        const rows = expenses.map((e) => exportRow(e, tz));
        const name = `noteit-expenses-${year === null ? "all" : year}.${format}`;
        const body = format === "csv"
            ? Buffer.from(toCsv(rows), "utf8")
            : Buffer.from(await toXlsx(rows, year === null ? "Expenses" : `Expenses ${year}`));

        // Headers only once the file is built, so a failure above still answers with plain JSON.
        res.set({
            "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : XLSX_TYPE,
            "Content-Disposition": `attachment; filename="${name}"`,
            "Cache-Control": "private, no-store",
        });
        return res.status(200).send(body);
    } catch (e) {
        return res.status(500).json({ message: "Export failed" });
    }
});

// ─── Recurring charges & subscriptions ──────────────────────────────────────
// GET /api/expenses/recurring?tz=Asia/Kolkata → see functions/recurringExpenses.js for the shape.
router.get("/recurring", protect, async (req, res) => {
    const tz = resolveTimezone(req.query.tz);
    try {
        const now = new Date();
        const since = moment.tz(now, tz).subtract(WINDOW_MONTHS, "months").startOf("day").toDate();
        const expenses = await Expenses.find({ user: req.user._id, isActive: true, date: { $gte: since } })
            .select("date description category cost")
            .lean();
        return res.status(200).json(detectRecurring(expenses, { now, tz }));
    } catch (e) {
        return res.status(500).json({ message: "Could not look for recurring payments" });
    }
});


module.exports = router;
