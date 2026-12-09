/**
 * Budget threshold alerts.
 *
 * CONTRACT: checkBudgetAlerts(userId) → Promise<void>; never throws.
 *   Call (fire-and-forget) after any expense is created for the user — the add
 *   route, Gmail draft accept, receipt save, Telegram quick capture. Sends a push
 *   (and Telegram, if linked) when a budgeted category's month-to-date spend
 *   crosses 80% or 100%, at most once per category/level/month.
 *
 * "This month" is the calendar month in TIME_ZONE (default Asia/Kolkata). Spend follows the
 * expenses page: Investments never count, and an expense without a category is "Others".
 * Levels match the page's budget bars: ≥80% of the limit is a warning, over 100% is critical.
 *
 * Also used by routes/expenses.js for the budgets API (BUDGET_CATEGORIES, cleanLimits,
 * monthSpendByCategory, staleAlertKeys).
 */
const mongoose = require("mongoose");
const moment = require("moment-timezone");
const { Expenses, ExpenseBudget, User, EXPENSE_CATEGORIES } = require("../config/models");

const INVESTMENT_CATEGORY = "Investments";
// Everything the add form offers except Investments, which is money saved, not spent.
const BUDGET_CATEGORIES = EXPENSE_CATEGORIES.filter((c) => c !== INVESTMENT_CATEGORY);
const WARNING_RATIO = 0.8;
const ALERT_URL = "/expensetracker";

const timeZone = () => {
    const tz = process.env.TIME_ZONE;
    return tz && moment.tz.zone(tz) ? tz : "Asia/Kolkata";
};

const toObjectId = (id) => {
    try {
        return id ? new mongoose.Types.ObjectId(String(id)) : null;
    } catch (_) {
        return null;
    }
};

const inr = (n) =>
    new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(n) || 0);

/** Stored limits (a Map, or a plain object from .lean()) → { category: amount } for budgetable categories. */
const cleanLimits = (limits) => {
    const entries = limits instanceof Map ? [...limits.entries()] : Object.entries(limits || {});
    const clean = {};
    entries.forEach(([category, value]) => {
        const amount = Number(value);
        if (BUDGET_CATEGORIES.includes(category) && Number.isFinite(amount) && amount > 0) clean[category] = amount;
    });
    return clean;
};

/** Spend per category in the calendar month containing `now` (a moment in TIME_ZONE). */
async function monthSpendByCategory(userId, now = moment.tz(timeZone())) {
    const start = now.clone().startOf("month");
    const end = start.clone().add(1, "month");
    // Aggregations aren't cast by Mongoose: userId must already be an ObjectId.
    const rows = await Expenses.aggregate([
        { $match: { user: userId, isActive: true, date: { $gte: start.toDate(), $lt: end.toDate() } } },
        { $group: { _id: "$category", total: { $sum: "$cost" } } },
    ]);
    const spend = {};
    rows.forEach(({ _id, total }) => {
        const category = _id || "Others";
        if (category === INVESTMENT_CATEGORY) return;
        spend[category] = (spend[category] || 0) + (Number(total) || 0);
    });
    return spend;
}

const levelFor = (used, limit) => (used > limit ? "critical" : used >= limit * WARNING_RATIO ? "warning" : null);
const alertKey = (monthKey, category, level) => `${monthKey}|${category}|${level}`;

/**
 * `alerted` keys that should go when the limits change: other months' keys, and this month's keys
 * whose threshold the spend no longer crosses under the new limit. So raising a limit lets it alert
 * again at the new 80% / 100%, while lowering one doesn't repeat an alert already sent.
 */
const staleAlertKeys = (alerted, limits, spend, monthKey) =>
    (alerted || []).filter((key) => {
        const [month, category, level] = String(key).split("|");
        if (month !== monthKey) return true;
        const limit = limits[category];
        if (!limit) return true;
        const used = spend[category] || 0;
        return level === "critical" ? used <= limit : used < limit * WARNING_RATIO;
    });

const alertText = ({ category, level, used, limit }, monthName) =>
    level === "critical"
        ? {
            title: `🚨 ${category} budget exceeded`,
            body: `${inr(used)} of ${inr(limit)} spent in ${monthName}: ${inr(used - limit)} over.`,
        }
        : {
            title: `⚠️ ${category} budget ${Math.floor((used / limit) * 100)}% used`,
            body: `${inr(used)} of ${inr(limit)} spent in ${monthName}. ${inr(limit - used)} left.`,
        };

async function sendAlerts(userId, due, now) {
    const messages = due.map((d) => alertText(d, now.format("MMMM")));

    try {
        // Required here, not at the top: StockScheduler pulls in the web-push setup and a lot
        // more, and the modules that call checkBudgetAlerts shouldn't have to load it.
        const { triggerNotifications } = require("../middleware/StockScheduler");
        const user = await User.findById(userId).select("subscriptions");
        if (user && user.subscriptions) {
            for (const { title, body } of messages) {
                await triggerNotifications({ title, body, data: { url: ALERT_URL } }, user);
            }
        }
    } catch (e) {
        console.error("Budget alert push failed:", e && e.message);
    }

    try {
        const { notifyUser } = require("../services/telegram/notify");
        for (const { title, body } of messages) {
            await notifyUser(userId, `${title}\n${body}`);
        }
    } catch (e) {
        console.error("Budget alert Telegram failed:", e && e.message);
    }
}

async function checkBudgetAlerts(userId) {
    try {
        const user = toObjectId(userId);
        if (!user) return;
        const budget = await ExpenseBudget.findOne({ user }).select("limits alerted").lean();
        if (!budget) return;
        const limits = cleanLimits(budget.limits);
        const categories = Object.keys(limits);
        if (!categories.length) return;

        const now = moment.tz(timeZone());
        const monthKey = now.format("YYYY-MM");
        const alerted = new Set(budget.alerted || []);

        // Earlier months' keys can never match again; keep the list to this month's.
        const old = [...alerted].filter((key) => !String(key).startsWith(`${monthKey}|`));
        if (old.length) ExpenseBudget.updateOne({ user }, { $pull: { alerted: { $in: old } } }).catch(() => {});

        const spend = await monthSpendByCategory(user, now);
        const due = [];
        for (const category of categories) {
            const limit = limits[category];
            const used = spend[category] || 0;
            const level = levelFor(used, limit);
            if (!level) continue;
            const key = alertKey(monthKey, category, level);
            if (alerted.has(key)) continue;

            // Claim before sending: the filter only matches while the key is absent, so when two
            // expenses land at once only one request wins and the alert goes out once. Jumping
            // straight past 100% claims the 80% warning as well: one alert, the louder one.
            const keys = level === "critical" ? [key, alertKey(monthKey, category, "warning")] : [key];
            const claim = await ExpenseBudget.updateOne(
                { user, alerted: { $ne: key } },
                { $addToSet: { alerted: { $each: keys } } },
            );
            if (claim.modifiedCount === 1) due.push({ category, level, used, limit });
        }

        if (due.length) await sendAlerts(user, due, now);
    } catch (e) {
        console.error("Budget alert check failed:", e && e.message);
    }
}

module.exports = {
    checkBudgetAlerts,
    BUDGET_CATEGORIES,
    cleanLimits,
    monthSpendByCategory,
    staleAlertKeys,
    timeZone,
};
