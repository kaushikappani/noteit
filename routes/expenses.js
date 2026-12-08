const express = require("express");
const mongoose = require("mongoose");
const moment = require("moment-timezone");
const { protect } = require("../middleware/protect");
const { Expenses } = require("../config/models");
const router = express.Router();

// "Investments" is money set aside, not money spent: summaries report it separately.
const INVESTMENT_CATEGORY = "Investments";
const DEFAULT_TIMEZONE = "UTC";

// The caller's IANA timezone (e.g. "Asia/Kolkata") decides where a year/month starts.
// Anything moment-timezone does not recognise falls back to UTC.
const resolveTimezone = (tz) =>
    typeof tz === "string" && tz.length <= 64 && moment.tz.zone(tz) ? tz : DEFAULT_TIMEZONE;

const parseYear = (value) => {
    if (!/^\d{4}$/.test(String(value))) return null;
    const year = Number(value);
    return year >= 1970 && year <= 2999 ? year : null;
};

// [start, end) of a calendar year in the given timezone, as UTC instants.
const yearRange = (year, tz) => ({
    start: moment.tz({ year, month: 0, date: 1 }, tz).toDate(),
    end: moment.tz({ year: year + 1, month: 0, date: 1 }, tz).toDate(),
});

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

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

// rows: [{ _id: { year, month, category }, total, count }] -> one year's month/category summary
const buildYearSummary = (year, rows) => {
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

    summary.months.forEach((m) => {
        roundTotals(m);
        Object.keys(m.byCategory).forEach((c) => { m.byCategory[c] = round2(m.byCategory[c]); });
    });
    summary.categories = categoryList(categories);
    return roundTotals(summary);
};


router.route("/add").post(protect, async (req, res) => {

    const { cost, category, description, date } = req.body;

    // Without this, a cost or date Mongoose cannot cast rejected inside an
    // un-awaited async handler and the request hung until the client gave up.
    if (cost === undefined || cost === null || cost === "" || !Number.isFinite(Number(cost))) {
        return res.status(400).json({ message: "cost must be a number" });
    }
    if (date !== undefined && date !== null && date !== "" && Number.isNaN(new Date(date).getTime())) {
        return res.status(400).json({ message: "date is not a valid date" });
    }

    try {
        const expense = new Expenses({ user: req.user._id, cost: Number(cost), category, description, date });
        const saved = await expense.save();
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

        const [yearRows, monthRows, samePeriodRows] = await Promise.all([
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
        ]);

        const years = {};
        yearRows.forEach(({ _id, total, count }) => {
            if (_id.year == null) return;
            if (!years[_id.year]) years[_id.year] = { year: _id.year, ...emptyTotals() };
            addToTotals(years[_id.year], _id.category, total, count);
        });

        let previousSamePeriod = null;
        if (samePeriodRows) {
            const totals = emptyTotals();
            const categories = {};
            samePeriodRows.forEach(({ _id, total, count }) => {
                addToTotals(totals, _id, total, count);
                categories[_id] = { total, count };
            });
            previousSamePeriod = {
                from: `${year - 1}-01-01`,
                to: samePeriodEnd.clone().subtract(1, "day").format("YYYY-MM-DD"),
                ...roundTotals(totals),
                categories: categoryList(categories),
            };
        }

        return res.status(200).json({
            year,
            timezone: tz,
            asOf: isCurrentYear ? today.format("YYYY-MM-DD") : null,
            years: Object.values(years).map(roundTotals).sort((a, b) => a.year - b.year),
            current: buildYearSummary(year, monthRows),
            previous: buildYearSummary(year - 1, monthRows),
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

router.route("/analysis").get(protect, async (req, res) => {
    try {
        const { computeFullAnalysis } = require("../functions/expenseAnalysis");
        const expenses = await Expenses.find({ user: req.user._id, isActive: true })
            .sort({ date: -1, createdAt: -1 })
            .select("-createdAt -updatedAt -user")
            .lean();

        const analysis = computeFullAnalysis(expenses);
        return res.status(200).json(analysis);
    } catch (e) {
        res.status(500).json({ message: e.message || "Analysis failed" });
    }
})


module.exports = router;
