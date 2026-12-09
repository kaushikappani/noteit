/**
 * What the noteit Telegram bot does for linked chats:
 *   /start <code>  link this chat (codes come from Profile → Telegram)
 *   plain text     quick capture → expense / income / reminder / note, with Undo (and category) buttons
 *   /today /help /note <text> /unlink
 *   inline buttons on captures (undo, category) and on reminders (snooze, done)
 *
 * register(bot) is called once by middleware/telegramBot.js, which keeps its own
 * /global and /portfolio commands. Only private chats are served: in a group,
 * anyone in it could write into the linked account.
 *
 * Every message and button press resolves the user from the chat's
 * TelegramLink; ids inside callback data are only used together with that user.
 * Message text is never logged.
 */
const moment = require("moment-timezone");
const { User, Remainder, EXPENSE_CATEGORIES, INCOME_CATEGORIES } = require("../../config/models");
const { parseQuick, noteFromText } = require("./parse");
const { aiParse } = require("./aiParse");
const capture = require("./capture");
const { consumeLinkCode, linkChat, linkForChat, unlinkChat } = require("./link");
const { SNOOZE_PRESETS } = require("./reminders");
const {
    TIME_ZONE, isObjectId, inlineKeyboard, clip, describeError, formatAmount, formatWhen, formatDay, REPEAT_LABELS,
} = require("./util");

// Commands middleware/telegramBot.js answers itself.
const OTHER_COMMANDS = new Set(["global", "portfolio"]);

const HELP = [
    "Send me things to save:",
    "• spent 450 lunch",
    "• ₹1,200 groceries yesterday",
    "• paid 999 netflix",
    "• received 50000 salary",
    "• got 1200 refund",
    "• remind me tomorrow 9am call bank",
    "• remind me in 2 hours to stretch",
    "• remind me every monday 8am gym",
    "• note: ideas for the trip",
    "",
    "/today – today's spending and reminders",
    "/note <text> – save a note",
    "/unlink – disconnect this chat",
].join("\n");

const NOT_UNDERSTOOD = [
    "I couldn't tell what to save. Try:",
    "• spent 450 lunch",
    "• remind me tomorrow 9am call bank",
    "• note: buy a new charger",
    "",
    "/help for more.",
].join("\n");

const NOT_LINKED = "This chat isn't linked to noteit yet. Open noteit → Profile → Telegram and tap Connect.";
// What /start has always answered (the admin uses the chat id to grant access).
const OLD_START_REPLY = (chatId) => `Chat ID is: ${chatId}, Please contact Admin for access.`;
const ASK_FOR_TIME = 'When should I remind you? Add a time, e.g. "remind me tomorrow 9am call bank" or "remind me in 2 hours to call bank".';

const CATEGORY_LABELS = { Needs: "🧾 Needs", Wants: "🛍️ Wants", Food: "🍔 Food", Investments: "📈 Investments", Others: "📦 Others" };
const INCOME_LABELS = {
    Salary: "💼 Salary", Business: "🧑‍💻 Business", "Interest & dividends": "🏦 Interest", Refund: "🔁 Refund", Gift: "🎁 Gift", Other: "📦 Other",
};

// ─── per-chat rate limit ───────────────────────────────────────────────────
// In memory: one bot process. Mostly to cap Gemini spend if a chat floods the bot.
const RATE_MAX = 20;
const RATE_WINDOW_MS = 60 * 1000;
const rate = new Map();
/** "ok", "warn" (first message over the limit: say so once) or "drop". */
function rateCheck(chatId) {
    const now = Date.now();
    const key = String(chatId);
    const entry = rate.get(key);
    if (!entry || now >= entry.resetAt) {
        if (rate.size > 5000) rate.clear(); // never grows without bound
        rate.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
        return "ok";
    }
    entry.count += 1;
    if (entry.count <= RATE_MAX) return "ok";
    return entry.count === RATE_MAX + 1 ? "warn" : "drop";
}

// ─── messages ──────────────────────────────────────────────────────────────

/** Stored expense dates are UTC midnight of the chosen day (the add form sends "YYYY-MM-DD"). */
const formatDayOf = (date) => new Date(date).toISOString().slice(0, 10);

/** e.date: "YYYY-MM-DD". */
function expenseText(e) {
    return ["✅ Expense saved", `${formatAmount(e.cost)} · ${e.description}`, `${e.category} · ${formatDay(e.date)}`].join("\n");
}

function expenseButtons(e) {
    const id = String(e._id);
    const cat = (c) => ({ text: `${c === e.category ? "✓ " : ""}${CATEGORY_LABELS[c] || c}`, data: `c:${id}:${EXPENSE_CATEGORIES.indexOf(c)}` });
    return [
        ["Food", "Needs", "Wants"].map(cat),
        ["Investments", "Others"].map(cat),
        [{ text: "↩️ Undo", data: `u:e:${id}` }],
    ];
}

/** i.date: "YYYY-MM-DD". */
function incomeText(i) {
    return ["💰 Income saved", `+${formatAmount(i.amount)} · ${i.description}`, `${i.category} · ${formatDay(i.date)}`].join("\n");
}

function incomeButtons(i) {
    const id = String(i._id);
    const cat = (c) => ({ text: `${c === i.category ? "✓ " : ""}${INCOME_LABELS[c] || c}`, data: `ic:${id}:${INCOME_CATEGORIES.indexOf(c)}` });
    return [
        INCOME_CATEGORIES.slice(0, 3).map(cat),
        INCOME_CATEGORIES.slice(3).map(cat),
        [{ text: "↩️ Undo", data: `u:i:${id}` }],
    ];
}

function reminderSetText(r) {
    const when = formatWhen(r.date);
    const repeat = REPEAT_LABELS[r.repeat];
    return ["⏰ Reminder set", r.description, repeat ? `${when} · repeats ${repeat}` : when].join("\n");
}

const noteText = (n) => ["📝 Note saved", n.title].join("\n");
const undoButton = (kind, id) => [[{ text: "↩️ Undo", data: `u:${kind}:${id}` }]];

function todayText({ start, expenses, reminders, incomes = [] }) {
    const lines = [`📊 ${start.format("ddd D MMM")}`];
    const spent = expenses.filter((e) => e.category !== "Investments");
    const invested = expenses.filter((e) => e.category === "Investments");
    const sum = (list) => list.reduce((t, e) => t + (Number(e.cost) || 0), 0);

    if (!expenses.length) {
        lines.push("No expenses today.");
    } else {
        lines.push(`Spent ${formatAmount(sum(spent))} · ${spent.length} expense${spent.length === 1 ? "" : "s"}`);
        if (invested.length) lines.push(`Invested ${formatAmount(sum(invested))}`);
        expenses.slice(0, 10).forEach((e) => lines.push(`• ${formatAmount(e.cost)} ${e.description || ""} (${e.category})`.replace(/\s+\(/, " (")));
        if (expenses.length > 10) lines.push(`…and ${expenses.length - 10} more`);
    }
    if (incomes.length) {
        lines.push(`Received ${formatAmount(incomes.reduce((t, i) => t + (Number(i.amount) || 0), 0))}`);
        incomes.slice(0, 5).forEach((i) => lines.push(`• +${formatAmount(i.amount)} ${i.description || ""} (${i.category})`.replace(/\s+\(/, " (")));
    }

    lines.push("");
    if (!reminders.length) {
        lines.push("No more reminders today.");
    } else {
        lines.push("⏰ Still to come today");
        reminders.forEach((r) => {
            const what = r.description || (r.note && r.note.title) || "Reminder";
            lines.push(`• ${moment(r.date).tz(TIME_ZONE()).format("h:mm A")} ${what}`);
        });
    }
    return lines.join("\n");
}

// ─── helpers ───────────────────────────────────────────────────────────────

const send = (bot, chatId, text, buttons) => {
    const markup = buttons && inlineKeyboard(buttons);
    return bot.sendMessage(chatId, clip(text), markup ? { reply_markup: markup } : {});
};

/** Replace a message's text (and buttons; none when omitted). "Not modified" is fine. */
async function edit(bot, msg, text, buttons) {
    try {
        await bot.editMessageText(clip(text), {
            chat_id: msg.chat.id,
            message_id: msg.message_id,
            reply_markup: inlineKeyboard(buttons) || { inline_keyboard: [] },
        });
    } catch (err) {
        if (!/not modified/i.test(describeError(err))) throw err;
    }
}

/** The linked user for a chat, or null. A link to a deleted account is dropped. */
async function userForChat(chatId) {
    const link = await linkForChat(chatId);
    if (!link) return null;
    const user = await User.findById(link.user).select("_id name verified");
    if (!user) {
        await unlinkChat(chatId);
        return null;
    }
    return user;
}

// ─── commands ──────────────────────────────────────────────────────────────

async function start(bot, msg, code) {
    const chatId = msg.chat.id;
    if (!code) {
        if (await linkForChat(chatId)) return send(bot, chatId, `This chat is linked to noteit ✅\n\n${HELP}`);
        return send(bot, chatId, `${OLD_START_REPLY(chatId)}\n\nTo link your noteit account, open noteit → Profile → Telegram and tap Connect.`);
    }

    const userId = await consumeLinkCode(code);
    if (!userId) {
        return send(bot, chatId, "That link code is invalid or has expired. Get a new one from noteit → Profile → Telegram.");
    }
    const username = (msg.from && msg.from.username) || msg.chat.username || "";
    const result = await linkChat(userId, chatId, username);
    if (!result) return send(bot, chatId, "That noteit account no longer exists.");

    if (result.replacedChatId) {
        bot.sendMessage(result.replacedChatId, "This chat was disconnected from noteit: the account was linked to another Telegram chat.")
            .catch(() => {});
    }
    console.log(`[telegram] chat linked for user ${userId}`);
    return send(bot, chatId, `✅ Linked! This chat is now connected to your noteit account. Reminders and budget alerts will arrive here too.\n\n${HELP}`);
}

async function unlink(bot, chatId) {
    const removed = await unlinkChat(chatId);
    if (removed) console.log(`[telegram] chat unlinked for user ${removed.user}`);
    return send(
        bot,
        chatId,
        "Unlinked. Messages here won't be saved and reminders won't come here any more. Link again any time from noteit → Profile → Telegram."
    );
}

async function sendToday(bot, chatId, user) {
    return send(bot, chatId, todayText(await capture.today(user)));
}

// ─── quick capture ─────────────────────────────────────────────────────────

/** Fast path first; Gemini when it finds nothing, or a reminder with no time in it. */
async function understand(text) {
    const opts = { now: new Date(), tz: TIME_ZONE() };
    const quick = parseQuick(text, opts);
    if (quick && !(quick.kind === "reminder" && !quick.date)) return quick;

    const ai = await aiParse(text, opts);
    if (!quick) return ai;
    // A "remind me …" the fast path couldn't time: only take a time from Gemini.
    if (ai.kind === "reminder" && ai.date) {
        return {
            ...quick,
            date: ai.date,
            repeat: quick.repeat !== "none" ? quick.repeat : ai.repeat,
            description: quick.description || ai.description,
        };
    }
    return quick;
}

async function saveCaptured(bot, chatId, user, parsed) {
    if (parsed.kind === "expense") {
        const { doc, error } = await capture.createExpense(user, parsed);
        if (error) return send(bot, chatId, error);
        const shown = { ...doc.toObject(), date: parsed.date };
        return send(bot, chatId, expenseText(shown), expenseButtons(shown));
    }
    if (parsed.kind === "income") {
        const { doc, error } = await capture.createIncome(user, parsed);
        if (error) return send(bot, chatId, error);
        const shown = { ...doc.toObject(), date: parsed.date };
        return send(bot, chatId, incomeText(shown), incomeButtons(shown));
    }
    if (parsed.kind === "reminder") {
        const { doc, error } = await capture.createReminder(user, parsed);
        if (error) return send(bot, chatId, error === "missing_time" ? ASK_FOR_TIME : error);
        return send(bot, chatId, reminderSetText(doc), undoButton("r", doc._id));
    }
    if (parsed.kind === "note") {
        const { doc, error } = await capture.createNote(user, parsed);
        if (error) return send(bot, chatId, error);
        return send(bot, chatId, noteText(doc), undoButton("n", doc._id));
    }
    return send(bot, chatId, NOT_UNDERSTOOD);
}

async function onMessage(bot, msg) {
    if (!msg || !msg.chat) return;
    const chatId = msg.chat.id;
    const text = typeof msg.text === "string" ? msg.text.trim() : "";
    if (msg.chat.type !== "private") {
        // Groups only ever got the chat-id reply; linking and capture are private-chat only.
        if (/^\/start(?:@\w+)?$/i.test(text)) return send(bot, chatId, OLD_START_REPLY(chatId));
        return;
    }

    const cmd = text.match(/^\/([A-Za-z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
    const name = cmd ? cmd[1].toLowerCase() : null;
    if (name && OTHER_COMMANDS.has(name)) return;
    const rated = rateCheck(chatId);
    if (rated === "drop") return;
    if (rated === "warn") return send(bot, chatId, "That's a lot of messages — give me a minute.");
    if (name === "start") return start(bot, msg, (cmd[2] || "").trim());

    const user = await userForChat(chatId);
    if (!user) return send(bot, chatId, NOT_LINKED);

    if (name) {
        const arg = (cmd[2] || "").trim();
        if (name === "help") return send(bot, chatId, HELP);
        if (name === "today") return sendToday(bot, chatId, user);
        if (name === "unlink") return unlink(bot, chatId);
        if (name === "note") {
            const note = noteFromText(arg);
            return note ? saveCaptured(bot, chatId, user, note) : send(bot, chatId, "Send /note followed by the text, e.g. /note buy a new charger");
        }
        return send(bot, chatId, HELP);
    }

    if (!text) return send(bot, chatId, "I can only read text for now — type it out and I'll save it.");
    bot.sendChatAction(chatId, "typing").catch(() => {});
    return saveCaptured(bot, chatId, user, await understand(text));
}

// ─── buttons ───────────────────────────────────────────────────────────────

/** Checked here as well as in reminderActions: the button's id is only trusted with this user. */
const ownsReminder = (user, id) => Remainder.exists({ _id: id, user: user._id });

/** reminderActions errors while that module is still a stub, or for any other failure. */
function actionFailed(err) {
    if (err && /not implemented/i.test(err.message || "")) return "That isn't available yet — open noteit to do it.";
    console.error("[telegram] reminder action failed:", describeError(err));
    return "Something went wrong — try again in noteit.";
}

async function onCallback(bot, q) {
    const answer = (text) => bot.answerCallbackQuery(q.id, text ? { text } : {}).catch(() => {});
    const msg = q.message;
    const data = typeof q.data === "string" ? q.data : "";
    if (!msg || !msg.chat || msg.chat.type !== "private") return answer();
    // In a private chat the presser is the chat; anything else isn't ours to act on.
    if (!q.from || String(q.from.id) !== String(msg.chat.id)) return answer();

    const user = await userForChat(msg.chat.id);
    if (!user) return answer("This chat isn't linked to noteit any more.");

    let m;
    if ((m = data.match(/^u:([erni]):([a-f0-9]{24})$/))) {
        const { error } = await capture.undo(user, m[1], m[2]);
        if (error) return answer(error);
        const what = { e: "expense removed", i: "income removed", r: "reminder deleted", n: "note deleted" }[m[1]];
        await edit(bot, msg, `${msg.text || ""}\n\n↩️ Undone — ${what}.`);
        return answer("Undone");
    }

    if ((m = data.match(/^c:([a-f0-9]{24}):(\d)$/))) {
        const category = EXPENSE_CATEGORIES[Number(m[2])];
        const { doc, error } = await capture.setExpenseCategory(user, m[1], category);
        if (error) return answer(error);
        const shown = { ...doc.toObject(), date: formatDayOf(doc.date) };
        await edit(bot, msg, expenseText(shown), expenseButtons(shown));
        return answer(`Moved to ${category}`);
    }

    if ((m = data.match(/^ic:([a-f0-9]{24}):(\d)$/))) {
        const category = INCOME_CATEGORIES[Number(m[2])];
        const { doc, error } = await capture.setIncomeCategory(user, m[1], category);
        if (error) return answer(error);
        const shown = { ...doc.toObject(), date: formatDayOf(doc.date) };
        await edit(bot, msg, incomeText(shown), incomeButtons(shown));
        return answer(`Moved to ${category}`);
    }

    if ((m = data.match(/^s:([a-f0-9]{24}):([a-z0-9]+)$/)) && SNOOZE_PRESETS.includes(m[2]) && isObjectId(m[1])) {
        let reminder = null;
        try {
            if (await ownsReminder(user, m[1])) {
                reminder = await require("../../functions/reminderActions").snoozeReminder(m[1], user._id, m[2]);
            }
        } catch (err) {
            return answer(actionFailed(err));
        }
        if (!reminder) {
            await edit(bot, msg, `${msg.text || ""}\n\n(This reminder no longer exists.)`);
            return answer("Reminder not found");
        }
        const until = formatWhen(reminder.date);
        await edit(bot, msg, `${msg.text || ""}\n\n💤 Snoozed until ${until}`);
        return answer(`Snoozed until ${until}`);
    }

    if ((m = data.match(/^d:([a-f0-9]{24})(?::(\d{9,11}))?$/))) {
        // The occurrence that rang, when the button carries it (see reminders.js).
        const opts = m[2] ? { occurrence: new Date(Number(m[2]) * 1000) } : {};
        let reminder = null;
        try {
            if (await ownsReminder(user, m[1])) {
                reminder = await require("../../functions/reminderActions").completeReminder(m[1], user._id, opts);
            }
        } catch (err) {
            return answer(actionFailed(err));
        }
        if (!reminder) {
            await edit(bot, msg, `${msg.text || ""}\n\n(This reminder no longer exists.)`);
            return answer("Reminder not found");
        }
        // A repeating reminder moves on to its next time instead of closing.
        const next = !reminder.expired && reminder.repeat && reminder.repeat !== "none" ? ` · next ${formatWhen(reminder.date)}` : "";
        await edit(bot, msg, `${msg.text || ""}\n\n✅ Done${next}`);
        return answer("Done");
    }

    return answer();
}

// ─── wiring ────────────────────────────────────────────────────────────────

function register(bot) {
    bot.on("message", (msg) => {
        onMessage(bot, msg).catch((err) => {
            console.error("[telegram] message handler failed:", describeError(err));
            if (msg && msg.chat && msg.chat.type === "private") {
                bot.sendMessage(msg.chat.id, "Something went wrong saving that — please try again.").catch(() => {});
            }
        });
    });
    bot.on("callback_query", (q) => {
        onCallback(bot, q).catch((err) => {
            console.error("[telegram] button handler failed:", describeError(err));
            bot.answerCallbackQuery(q.id, { text: "Something went wrong — try again." }).catch(() => {});
        });
    });
}

module.exports = { register };
