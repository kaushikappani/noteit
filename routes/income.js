/**
 * Income: money coming in (salary, business, interest, refunds, gifts), kept apart from Expenses.
 *
 *   POST   /api/income/add          { amount, category, description?, date: "YYYY-MM-DD" } → 201 income
 *   GET    /api/income              → every active income, newest first
 *   GET    /api/income?year=2026&tz=Asia/Kolkata → only that calendar year (same array shape)
 *   DELETE /api/income/remove/:id   → soft delete (isActive: false), like expenses
 *
 * An income in a response: { _id, amount, category, description, date, source, isActive }.
 * Month totals, saved and savings rate per month come with GET /api/expenses/summary.
 */
const express = require("express");
const { protect } = require("../middleware/protect");
const { rejectCrossSite, requireJson } = require("../middleware/browserSession");
const { Income, INCOME_CATEGORIES } = require("../config/models");
const { validateIncomeInput } = require("../functions/validateExpense");
const { resolveTimezone, parseYear, yearRange } = require("../functions/periods");

const router = express.Router();
const isObjectId = (id) => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id);
const FIELDS = "amount category description date source isActive";

router.post("/add", protect, rejectCrossSite, requireJson, async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const checked = validateIncomeInput({
        amount: body.amount, category: body.category, description: body.description, date: body.date,
    });
    if (checked.error) return res.status(400).json({ message: checked.error });

    try {
        const { amount, category, description, date } = checked.value;
        const saved = await Income.create({
            user: req.user._id,
            amount,
            category,
            // "Salary" alone is a fine description; the list never shows an empty one.
            description: description || category,
            date,
        });
        const out = saved.toObject();
        delete out.user;
        return res.status(201).json(out);
    } catch (e) {
        return res.status(400).json({ message: "Could not save the income" });
    }
});

router.get("/", protect, async (req, res) => {
    const filter = { user: req.user._id, isActive: true };
    if (req.query.year !== undefined) {
        const year = parseYear(req.query.year);
        if (year === null) return res.status(400).json({ message: "Invalid year" });
        const { start, end } = yearRange(year, resolveTimezone(req.query.tz));
        filter.date = { $gte: start, $lt: end };
    }
    try {
        const list = await Income.find(filter).sort({ date: -1, createdAt: -1 }).select(FIELDS).lean();
        return res.status(200).json(list);
    } catch (e) {
        return res.status(500).json({ message: "Failed to load income" });
    }
});

router.get("/categories", protect, (req, res) => res.status(200).json({ categories: INCOME_CATEGORIES }));

router.delete("/remove/:id", protect, rejectCrossSite, async (req, res) => {
    if (!isObjectId(req.params.id)) return res.status(404).json({ message: "Income not found" });
    try {
        const updated = await Income.findOneAndUpdate(
            { _id: req.params.id, user: req.user._id, isActive: true },
            { $set: { isActive: false } },
        );
        if (!updated) return res.status(404).json({ message: "Income not found" });
        return res.status(200).json({ message: "Deleted!" });
    } catch (e) {
        return res.status(500).json({ message: "Could not delete the income" });
    }
});

module.exports = router;
