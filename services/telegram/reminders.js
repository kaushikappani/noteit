/**
 * Deliver a fired reminder to the user's linked Telegram chat, with inline
 * Snooze / Done buttons (handled by the bot via functions/reminderActions.js).
 *
 * CONTRACT: sendReminder(reminder, user, { late, occurrence }) → Promise<boolean>; never throws.
 *   reminder   — the Remainder document (note populated with title), as fireReminder has it
 *   user       — the User document
 *   occurrence — the Date that rang; for a repeating reminder `reminder.date` has already
 *                moved on to the next one. Defaults to reminder.date.
 * Called from functions/remainderJobs.js fireReminder after the web push.
 * Resolves false when the user has no linked chat or the bot isn't running.
 */
const { getBot } = require("./botRef");
const { linkForUser } = require("./link");
const { inlineKeyboard, clip, describeError, formatWhen } = require("./util");

// Snooze presets offered on Telegram (a subset of what reminderActions accepts).
const SNOOZE_PRESETS = ["15m", "1h", "tomorrow"];

/** The message body — the same lines as the web push. `place`: a location reminder's arrival. */
function reminderText(reminder, { late = false, occurrence, place } = {}) {
    const noteTitle = reminder.note && reminder.note.title;
    const head = place ? "📍 Reminder" : late ? "⏰ Missed reminder" : "⏰ Reminder";
    const lines = [head, reminder.description || noteTitle || "Reminder"];
    if (place) lines.push(`You're near ${place}`);
    if (noteTitle && noteTitle !== reminder.description) lines.push(`📝 ${noteTitle}`);
    if (late && !place) lines.push(`(was due ${formatWhen(occurrence || reminder.date)})`);
    return lines.join("\n");
}

/**
 * Callback data: "s:<id>:<preset>" snooze; "d:<id>:<unix seconds>" done, carrying the
 * occurrence that rang so completing a repeating reminder never skips a later one.
 * At most 37 bytes. A place reminder has no time to snooze to, so it only gets Done.
 */
function reminderButtons(id, occurrence, { place = false } = {}) {
    const at = occurrence && !Number.isNaN(new Date(occurrence).getTime())
        ? `:${Math.floor(new Date(occurrence).getTime() / 1000)}`
        : "";
    const done = [{ text: "✅ Done", data: `d:${id}${at}` }];
    if (place) return [done];
    return [
        [
            { text: "💤 Snooze 15m", data: `s:${id}:15m` },
            { text: "1h", data: `s:${id}:1h` },
            { text: "Tomorrow", data: `s:${id}:tomorrow` },
        ],
        done,
    ];
}

async function sendReminder(reminder, user, opts = {}) {
    try {
        const bot = getBot();
        if (!bot || !reminder || !user) return false;
        if (String(reminder.user) !== String(user._id)) return false;
        const link = await linkForUser(user._id);
        if (!link) return false;
        const occurrence = (opts && opts.occurrence) || reminder.date;
        await bot.sendMessage(link.chatId, clip(reminderText(reminder, { ...opts, occurrence })), {
            reply_markup: inlineKeyboard(reminderButtons(reminder._id, occurrence, { place: !!opts.place })),
        });
        return true;
    } catch (err) {
        console.error("[telegram] sendReminder failed:", describeError(err));
        return false;
    }
}

module.exports = { sendReminder, reminderText, reminderButtons, SNOOZE_PRESETS };
