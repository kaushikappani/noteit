/**
 * Reminder actions shared by the HTTP routes (routes/remainder.js — the app, and the service
 * worker's notification buttons) and the Telegram bot's inline buttons.
 *
 *   snoozeReminder(reminderId, userId, preset) → Promise<Remainder | null>
 *     preset: one of SNOOZE_PRESETS ("tomorrow" = 9:00 AM the next day in TIME_ZONE); any other
 *     value throws. Resolves to the reminder that will ring at the snooze time:
 *       - a one-off is moved there, un-expired and rescheduled;
 *       - a repeating reminder stays on its schedule, and a new one-off copy (same text and
 *         note, repeat "none") is created for the snooze time — that copy is what resolves.
 *         Moving the series itself would shift every later occurrence to the snooze time.
 *
 *   completeReminder(reminderId, userId, { occurrence, skip }?) → Promise<Remainder | null>
 *     A one-off is marked done (expired). A repeating reminder never expires: the occurrence
 *     being completed is done and the reminder moves on past it, if it hasn't already. Which
 *     occurrence:
 *       - `occurrence` (a Date) — the time that rang, which notification buttons carry. A
 *         repeating reminder moves on by itself when it rings, so usually nothing is left to do.
 *       - `skip: true` — the upcoming one (`date`), even ahead of time: "done" in the app skips it.
 *       - neither (a button on a reminder that rang) — the latest one that has come due: nothing
 *         to do once it rang; if it is due but hasn't rung yet, it is skipped. This never skips
 *         an occurrence that is still in the future.
 *
 * Both resolve null when the reminder doesn't exist or isn't the user's; the result has its note
 * populated with the title.
 */
const mongoose = require("mongoose");
const moment = require("moment-timezone");
const { Remainder } = require("../config/models");
const { scheduleReminder, cancelReminder, advanceReminder, isRepeating } = require("./remainderJobs");

const TIME_ZONE = () => process.env.TIME_ZONE || "Asia/Kolkata";

const SNOOZE_MINUTES = { "10m": 10, "15m": 15, "30m": 30, "1h": 60, "3h": 180 };
const SNOOZE_PRESETS = [...Object.keys(SNOOZE_MINUTES), "tomorrow"];

/** When a snooze with `preset` ends, or null for an unknown preset. */
function snoozeUntil(preset, now = new Date()) {
    if (preset === "tomorrow") return moment.tz(now, TIME_ZONE()).add(1, "day").startOf("day").hour(9).toDate();
    const minutes = SNOOZE_MINUTES[preset];
    return minutes ? new Date(now.getTime() + minutes * 60 * 1000) : null;
}

const isObjectId = (id) => mongoose.Types.ObjectId.isValid(String(id)) && /^[a-f0-9]{24}$/i.test(String(id));

function findOwn(reminderId, userId) {
    if (!isObjectId(reminderId)) return Promise.resolve(null);
    return Remainder.findOne({ _id: reminderId, user: userId });
}

async function snoozeReminder(reminderId, userId, preset) {
    const until = snoozeUntil(preset);
    if (!until) throw new Error(`Unknown snooze preset "${preset}" (expected one of ${SNOOZE_PRESETS.join(", ")})`);

    const reminder = await findOwn(reminderId, userId);
    if (!reminder) return null;
    // A place reminder has no time to move: it rings again on the next arrival (or is finished).
    if (reminder.location) return reminder.populate("note", "title");

    if (!isRepeating(reminder.repeat)) {
        const moved = await Remainder.findOneAndUpdate(
            { _id: reminder._id, user: reminder.user },
            { $set: { date: until, expired: false, firedAt: null } },
            { new: true }
        ).populate("note", "title");
        if (moved) scheduleReminder(moved);
        return moved;
    }

    // If the series' current occurrence is due but hasn't rung (the server was asleep), the copy
    // stands in for it, so the series moves past it instead of ringing as well.
    if (reminder.date.getTime() <= Date.now()) await advanceReminder(reminder);
    const copy = await new Remainder({
        user: reminder.user,
        description: reminder.description,
        note: reminder.note,
        date: until,
        repeat: "none",
    }).save();
    scheduleReminder(copy);
    return copy.populate("note", "title");
}

async function completeReminder(reminderId, userId, { occurrence, skip = false } = {}) {
    const reminder = await findOwn(reminderId, userId);
    if (!reminder) return null;

    if (!isRepeating(reminder.repeat)) {
        cancelReminder(reminder._id);
        // "Done" on the notification of a place reminder that rings on every arrival (it carries
        // the occurrence) only clears the notification; "done" in the app finishes the reminder.
        const everyArrival = !!(reminder.location && reminder.location.every);
        if (!reminder.expired && !(everyArrival && occurrence)) {
            reminder.expired = true;
            await reminder.save();
        }
        return reminder.populate("note", "title");
    }

    const target = skip ? reminder.date : occurrence ? new Date(occurrence) : new Date();
    // Only when the reminder still points at (or before) the occurrence being completed.
    if (Number.isNaN(target.getTime()) || reminder.date.getTime() > target.getTime()) {
        return reminder.populate("note", "title");
    }
    const moved = await advanceReminder(reminder);
    // Not moved: it rang or was edited in the meantime — report where it is now.
    const result = moved || (await Remainder.findOne({ _id: reminder._id, user: reminder.user }));
    return result && result.populate("note", "title");
}

module.exports = { snoozeReminder, completeReminder, snoozeUntil, SNOOZE_PRESETS };
