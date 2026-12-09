/**
 * Create — and undo — what a Telegram message captured.
 *
 * Every function takes the user resolved from the chat's TelegramLink, never an
 * id taken from the message, and every update or delete filters on that user,
 * so a forged button press can't reach anyone else's data.
 *
 * Results are { doc } on success or { error } with a message fit to show the user.
 */
const moment = require("moment-timezone");
const {
    Expenses, Income, Remainder, Note, NoteAccess, NoteHistory, EXPENSE_CATEGORIES, INCOME_CATEGORIES,
} = require("../../config/models");
const { validateExpenseInput, validateIncomeInput } = require("../../functions/validateExpense");
const { TIME_ZONE } = require("./util");

// Lazy: these pull in Redis and the schedulers, which requiring this module must not start.
const reminderJobs = () => require("../../functions/remainderJobs");
const redis = () => require("../../middleware/redis").v4;

// Undo is for "that's not what I meant", not a delete button for old entries.
const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_REMINDER_TEXT = 500;

/** Fire-and-forget; checkBudgetAlerts never throws, but a stub or a bad require shouldn't either. */
function checkBudgets(userId) {
    Promise.resolve()
        .then(() => require("../../functions/budgetAlerts").checkBudgetAlerts(userId))
        .catch(() => {});
}

/** The cached note lists (routes/notes.js, node-cache-util stores keys verbatim). */
async function invalidateNoteLists(userId) {
    try {
        await redis().del([`cache:${userId}:/api/notes`, `cache:${userId}:/api/notes/archived`]);
    } catch (err) {
        console.error("[telegram] note cache invalidation failed:", err && err.message);
    }
}

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text → the editor's HTML: a paragraph per line. */
const textToHtml = (text) =>
    String(text).split(/\r?\n/).map((line) => (line.trim() ? `<p>${escapeHtml(line)}</p>` : "<p><br></p>")).join("");

const withinUndoWindow = (doc) => !doc.createdAt || Date.now() - new Date(doc.createdAt).getTime() <= UNDO_WINDOW_MS;

// ─── create ────────────────────────────────────────────────────────────────

async function createExpense(user, p) {
    const category = EXPENSE_CATEGORIES.includes(p.category) ? p.category : "Others";
    // The same checks as POST /api/expenses/add.
    const checked = validateExpenseInput({ cost: p.cost, category, description: p.description, date: p.date });
    if (checked.error) return { error: `Couldn't save that expense: ${checked.error}.` };
    if (!(Number(p.cost) > 0 && Number(p.cost) <= 1e9)) return { error: "The amount must be more than 0." };

    const doc = await new Expenses({
        user: user._id,
        cost: Number(p.cost),
        category,
        description: p.description,
        date: p.date, // "YYYY-MM-DD", as the add form sends it
        source: "telegram",
    }).save();
    checkBudgets(user._id);
    return { doc };
}

async function createIncome(user, p) {
    const category = INCOME_CATEGORIES.includes(p.category) ? p.category : "Other";
    // The same checks as POST /api/income/add.
    const checked = validateIncomeInput({ amount: p.amount, category, description: p.description, date: p.date });
    if (checked.error) return { error: `Couldn't save that income: ${checked.error}.` };

    const doc = await new Income({
        user: user._id,
        amount: checked.value.amount,
        category,
        description: checked.value.description || category,
        date: p.date, // "YYYY-MM-DD", as the add form sends it
        source: "telegram",
    }).save();
    return { doc };
}

async function createReminder(user, p) {
    if (!p.date) return { error: "missing_time" };
    if (new Date(p.date).getTime() <= Date.now()) return { error: "That time has already passed — try a later one." };
    const doc = await new Remainder({
        user: user._id,
        description: (p.description || "Reminder").slice(0, MAX_REMINDER_TEXT),
        date: p.date,
        repeat: p.repeat || "none",
    }).save();
    reminderJobs().scheduleReminder(doc);
    return { doc };
}

async function createNote(user, p) {
    // Same rule as POST /api/notes/create.
    if (user.verified !== true) {
        return { error: "Please verify your noteit account first (Profile → Send verification link), then send the note again." };
    }
    const doc = await new Note({ user: user._id, title: p.title.slice(0, 200), content: textToHtml(p.text) }).save();
    await invalidateNoteLists(user._id);
    return { doc };
}

// ─── change / undo ─────────────────────────────────────────────────────────

/** Re-file a Telegram-captured expense. Returns { doc } or { error }. */
async function setExpenseCategory(user, expenseId, category) {
    if (!EXPENSE_CATEGORIES.includes(category)) return { error: "Unknown category" };
    const doc = await Expenses.findOneAndUpdate(
        { _id: expenseId, user: user._id, isActive: true, source: "telegram" },
        { $set: { category } },
        { new: true }
    );
    if (!doc) return { error: "That expense was removed." };
    checkBudgets(user._id);
    return { doc };
}

async function undoExpense(user, id) {
    const doc = await Expenses.findOne({ _id: id, user: user._id, source: "telegram" });
    if (!doc || !doc.isActive) return { error: "Already removed." };
    if (!withinUndoWindow(doc)) return { error: "Too late to undo here — delete it in noteit." };
    doc.isActive = false; // how the app deletes expenses
    await doc.save();
    return { doc };
}

/** Re-file a Telegram-captured income. Returns { doc } or { error }. */
async function setIncomeCategory(user, incomeId, category) {
    if (!INCOME_CATEGORIES.includes(category)) return { error: "Unknown category" };
    const doc = await Income.findOneAndUpdate(
        { _id: incomeId, user: user._id, isActive: true, source: "telegram" },
        { $set: { category } },
        { new: true }
    );
    if (!doc) return { error: "That income was removed." };
    return { doc };
}

async function undoIncome(user, id) {
    const doc = await Income.findOne({ _id: id, user: user._id, source: "telegram" });
    if (!doc || !doc.isActive) return { error: "Already removed." };
    if (!withinUndoWindow(doc)) return { error: "Too late to undo here — delete it in noteit." };
    doc.isActive = false; // soft delete, as the app does
    await doc.save();
    return { doc };
}

async function undoReminder(user, id) {
    const doc = await Remainder.findOne({ _id: id, user: user._id });
    if (!doc) return { error: "Already removed." };
    if (!withinUndoWindow(doc)) return { error: "Too late to undo here — delete it in noteit." };
    reminderJobs().cancelReminder(doc._id);
    await doc.deleteOne();
    return { doc };
}

async function undoNote(user, id) {
    const doc = await Note.findOne({ _id: id, user: user._id });
    if (!doc) return { error: "Already removed." };
    if (!withinUndoWindow(doc)) return { error: "Too late to undo here — delete it in noteit." };
    // Edited in the app since? Then it's the user's work now, not a misfiled message.
    if (new Date(doc.updatedAt).getTime() - new Date(doc.createdAt).getTime() > 5000) {
        return { error: "That note was edited since — delete it in noteit if you don't want it." };
    }
    // As DELETE /api/notes/:id does.
    await NoteAccess.deleteMany({ note: doc._id });
    await NoteHistory.deleteMany({ note: doc._id });
    const linked = await Remainder.find({ note: doc._id }).select("_id user");
    for (const reminder of linked) {
        if (String(reminder.user) === String(user._id)) {
            reminderJobs().cancelReminder(reminder._id);
            await Remainder.deleteOne({ _id: reminder._id });
        } else {
            await Remainder.updateOne({ _id: reminder._id }, { note: null });
        }
    }
    await doc.deleteOne();
    await invalidateNoteLists(user._id);
    return { doc };
}

const UNDO = { e: undoExpense, i: undoIncome, r: undoReminder, n: undoNote };

/** kind: "e" expense | "i" income | "r" reminder | "n" note (the callback_data letters). */
function undo(user, kind, id) {
    const fn = UNDO[kind];
    return fn ? fn(user, id) : Promise.resolve({ error: "Can't undo that." });
}

// ─── /today ────────────────────────────────────────────────────────────────

/** Today's active expenses and income, and the reminders still to come today, in TIME_ZONE. */
async function today(user, now = new Date()) {
    const start = moment(now).tz(TIME_ZONE()).startOf("day");
    const end = start.clone().add(1, "day");
    const [expenses, reminders, incomes] = await Promise.all([
        Expenses.find({ user: user._id, isActive: true, date: { $gte: start.toDate(), $lt: end.toDate() } })
            .sort({ createdAt: 1 })
            .select("cost category description")
            .lean(),
        Remainder.find({ user: user._id, expired: false, date: { $gte: now, $lt: end.toDate() } })
            .sort({ date: 1 })
            .limit(10)
            .populate("note", "title")
            .lean(),
        Income.find({ user: user._id, isActive: true, date: { $gte: start.toDate(), $lt: end.toDate() } })
            .sort({ createdAt: 1 })
            .select("amount category description")
            .lean(),
    ]);
    return { start, expenses, reminders, incomes };
}

module.exports = {
    createExpense, createIncome, createReminder, createNote, setExpenseCategory, setIncomeCategory, undo, today,
};
