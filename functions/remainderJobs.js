/**
 * Reminder scheduling.
 *
 * Each pending reminder is one node-schedule job named after the reminder, so
 * it can be cancelled or moved when the reminder is edited, completed or
 * deleted. The job re-reads the reminder when it fires, so whatever it says at
 * that moment is what the notification says.
 *
 * Repeating reminders (repeat ≠ "none") never expire. When one rings it moves
 * straight on to its next occurrence (worked out in TIME_ZONE, keeping the
 * wall-clock time) and is scheduled again, so `date` is always the next time it
 * will ring and `firedAt` the last time it did.
 *
 * Jobs live in process memory. On start-up every pending reminder is
 * rescheduled, and ones that came due while the server was down or asleep
 * (Render's free plan stops idle processes) are sent then, late, as long as
 * they are less than a day overdue; older ones are closed without a
 * notification nobody would want any more. A repeating reminder that missed
 * several occurrences rings once, for the latest of them (if that one is less
 * than a day old), then carries on from its next future occurrence.
 */
const schedule = require("node-schedule");
const moment = require("moment-timezone");
const { Remainder, User } = require("../config/models");
const { triggerNotifications } = require("../middleware/StockScheduler");

const LATE_LIMIT_MS = 24 * 60 * 60 * 1000;
// A place reminder that rings on every arrival doesn't ring again within this long (the phone
// keeps reporting positions while the user is there).
const ARRIVE_COOLDOWN_MS = 30 * 60 * 1000;
// More than this after its time and the notification says it is late.
const LATE_AFTER_MS = 60 * 1000;
// A job firing this much before the stored time is node-schedule jitter; earlier than that, the
// reminder was moved later after the job was set.
const EARLY_TOLERANCE_MS = 60 * 1000;
const TIME_ZONE = () => process.env.TIME_ZONE || "Asia/Kolkata";

// One step of each repeat, in moment units. "weekdays" steps a day at a time, skipping Sat/Sun.
const STEPS = { daily: "day", weekdays: "day", weekly: "week", monthly: "month", yearly: "year" };

// What a reminder notification's buttons do (handled in noteitfrontend/public/sw.js).
// Chrome shows at most two.
const SNOOZE_FROM_NOTIFICATION = "15m";
const REMINDER_ACTIONS = [
    { action: "snooze", title: "Snooze 15 min" },
    { action: "done", title: "Done" },
];

const isRepeating = (repeat) => Object.prototype.hasOwnProperty.call(STEPS, repeat);
const isWeekend = (m) => m.isoWeekday() > 5;

/**
 * The occurrences of a reminder that starts at `date` around `at`: the latest one at or before
 * `at` (null if none) and the first one strictly after it (null for a one-off that has passed).
 *
 * Every occurrence is counted from the start (start + k steps), never from the one before, so
 * within one calculation a monthly reminder on the 31st lands on the 30th or 28th in shorter
 * months and back on the 31st after them.
 */
function occurrencesAround(date, repeat, at = new Date()) {
    const start = moment.tz(date, TIME_ZONE());
    const t = at.getTime();
    if (!isRepeating(repeat) || start.valueOf() > t) {
        return start.valueOf() > t ? { last: null, next: start.toDate() } : { last: start.toDate(), next: null };
    }

    const unit = STEPS[repeat];
    // Begin a few steps short of `at` rather than at the start, so a series that has run for years
    // (or a server that slept for weeks) takes a handful of steps. Three back always includes a
    // weekday, which "weekdays" needs to find its last occurrence.
    let k = Math.max(0, Math.floor(moment.tz(at, TIME_ZONE()).diff(start, unit, true)) - 3);
    let last = null;
    for (; ; k++) {
        const m = start.clone().add(k, unit);
        // The start itself counts even on a weekend: it is the time the user picked.
        if (k > 0 && repeat === "weekdays" && isWeekend(m)) continue;
        if (m.valueOf() <= t) last = m.toDate();
        else return { last, next: m.toDate() };
    }
}

/** The first occurrence strictly after `after` of a repeating reminder that starts at `date`. */
const nextOccurrence = (date, repeat, after = new Date()) => occurrencesAround(date, repeat, after).next;

/** A "weekdays" reminder set for a Saturday or Sunday starts on the Monday after, same time. */
function firstOccurrence(date, repeat) {
    if (repeat !== "weekdays") return date;
    const m = moment.tz(date, TIME_ZONE());
    while (isWeekend(m)) m.add(1, "day");
    return m.toDate();
}

const jobName = (id) => `reminder:${String(id)}`;

function cancelReminder(id) {
    const job = schedule.scheduledJobs[jobName(id)];
    if (job) job.cancel();
}

/** The URL a reminder notification opens: its note, or the reminders list. */
function reminderUrl(reminder) {
    const noteId = reminder.note && (reminder.note._id || reminder.note);
    return noteId ? `/notesv2?note=${noteId}` : "/notesv2?view=reminders";
}

/**
 * Move a repeating reminder on to its first occurrence after both now and its current date, and
 * schedule it there. Conditioned on the date it has, so if it rang or was edited in the meantime
 * nothing changes. Resolves to the moved reminder, or null when it wasn't moved.
 */
async function advanceReminder(reminder) {
    if (!isRepeating(reminder.repeat)) return null;
    const from = new Date(reminder.date);
    const next = nextOccurrence(from, reminder.repeat, new Date(Math.max(Date.now(), from.getTime())));
    const moved = await Remainder.findOneAndUpdate(
        { _id: reminder._id, expired: false, date: from, repeat: reminder.repeat },
        { $set: { date: next } },
        { new: true }
    );
    if (moved) scheduleReminder(moved);
    return moved;
}

async function fireReminder(id) {
    const current = await Remainder.findOne({ _id: id, expired: false });
    if (!current) return;

    const now = new Date();
    if (current.date.getTime() - now.getTime() > EARLY_TOLERANCE_MS) {
        // This job outlived an edit that moved the reminder later: put it back on schedule.
        scheduleReminder(current);
        return;
    }

    // What rings is the latest occurrence that has come due (for a one-off, its date). A repeating
    // reminder then moves on to the first occurrence after it — never one already in the past.
    const repeats = isRepeating(current.repeat);
    const at = new Date(Math.max(now.getTime(), current.date.getTime()));
    const { last, next } = occurrencesAround(current.date, current.repeat, at);
    const occurrence = last || current.date;
    const late = now.getTime() - occurrence.getTime() > LATE_AFTER_MS;

    // Claim it atomically, conditioned on the state just read, so one occurrence never rings
    // twice (two jobs, a restart racing a job, an edit in between). Reminders saved before
    // `repeat` existed have no such field, hence the null.
    const reminder = await Remainder.findOneAndUpdate(
        { _id: id, expired: false, date: current.date, repeat: repeats ? current.repeat : { $in: [null, "none"] } },
        { $set: repeats ? { date: next, firedAt: now } : { expired: true, firedAt: now } },
        { new: true }
    ).populate("note", "title");
    if (!reminder) return;
    if (repeats) scheduleReminder(reminder);

    const user = await User.findById(reminder.user).select("-password");
    if (!user) return;

    const when = moment(occurrence).tz(TIME_ZONE()).format("ddd D MMM, h:mm A");
    const noteTitle = reminder.note && reminder.note.title;
    const lines = [reminder.description || noteTitle || "Reminder"];
    if (noteTitle && noteTitle !== reminder.description) lines.push(`📝 ${noteTitle}`);
    if (late) lines.push(`(was due ${when})`);

    try {
        await triggerNotifications(
            {
                title: late ? "⏰ Missed reminder" : "⏰ Reminder",
                body: lines.join("\n"),
                // The id and the time that rang let the notification's buttons act on this
                // occurrence (POST /api/remainders/:id/snooze | done).
                data: {
                    url: reminderUrl(reminder),
                    reminderId: String(reminder._id),
                    occurrence: occurrence.toISOString(),
                    snooze: SNOOZE_FROM_NOTIFICATION,
                },
                actions: REMINDER_ACTIONS,
            },
            user,
            // Every ring is meant to arrive, even when its text matches one sent within the push
            // cool-down (a daily reminder, a snooze); the claim above already rules out duplicates.
            { dedupe: false }
        );
    } catch (err) {
        console.error("Error sending reminder notification:", err);
    }

    // Also to Telegram, when the user has linked a chat (no-op otherwise). For a repeating
    // reminder `reminder.date` is already the next occurrence; `occurrence` is the one that rang.
    require("../services/telegram/reminders")
        .sendReminder(reminder, user, { late, occurrence })
        .catch((err) => console.error("Error sending reminder to Telegram:", err && err.message));
}

/**
 * A location reminder's arrival (POST /api/remainders/:id/arrive): claim it — conditioned on the
 * state just read, so two position fixes can't ring it twice — notify, and close it unless it
 * rings on every arrival. Resolves true when it rang.
 */
async function fireLocationReminder(id) {
    const now = new Date();
    const current = await Remainder.findOne({ _id: id, expired: false }).lean();
    if (!current || !current.location) return false;
    if (current.firedAt && now.getTime() - new Date(current.firedAt).getTime() < ARRIVE_COOLDOWN_MS) return false;

    const reminder = await Remainder.findOneAndUpdate(
        { _id: id, expired: false, firedAt: current.firedAt || null },
        { $set: { firedAt: now, expired: !current.location.every } },
        { new: true }
    ).populate("note", "title");
    if (!reminder) return false;

    const user = await User.findById(reminder.user).select("-password");
    if (!user) return false;

    const place = reminder.location.name;
    const noteTitle = reminder.note && reminder.note.title;
    const lines = [reminder.description || noteTitle || "Reminder", `📍 You're near ${place}`];
    if (noteTitle && noteTitle !== reminder.description) lines.push(`📝 ${noteTitle}`);

    try {
        await triggerNotifications(
            {
                title: "📍 Reminder",
                body: lines.join("\n"),
                // No snooze: a place reminder has no time to move to. "done" clears it.
                data: { url: reminderUrl(reminder), reminderId: String(reminder._id), occurrence: now.toISOString() },
                actions: [{ action: "done", title: "Done" }],
            },
            user,
            { dedupe: false }
        );
    } catch (err) {
        console.error("Error sending location reminder notification:", err);
    }
    require("../services/telegram/reminders")
        .sendReminder(reminder, user, { place, occurrence: now })
        .catch((err) => console.error("Error sending reminder to Telegram:", err && err.message));
    return true;
}

/** (Re)schedule one reminder. Safe to call again after any edit. */
function scheduleReminder(reminder) {
    cancelReminder(reminder._id);
    if (reminder.expired) return;
    if (reminder.location) return; // rings on arrival instead (fireLocationReminder), never by the clock

    const due = new Date(reminder.date);
    if (Number.isNaN(due.getTime())) return;

    if (due.getTime() > Date.now()) {
        schedule.scheduleJob(jobName(reminder._id), due, () => {
            fireReminder(reminder._id).catch((e) => console.error("Error firing reminder:", e));
        });
        return;
    }

    // Already due: send now (late) if it still matters. For a repeating reminder what matters is
    // its latest occurrence, however many it missed — only that one rings.
    const { last } = occurrencesAround(due, reminder.repeat, new Date());
    if (Date.now() - last.getTime() < LATE_LIMIT_MS) {
        fireReminder(reminder._id).catch((e) => console.error("Error firing reminder:", e));
    } else if (isRepeating(reminder.repeat)) {
        // Too long ago to be worth a notification: carry on from the next occurrence.
        advanceReminder(reminder).catch((e) => console.error("Error moving a missed reminder on:", e));
    } else {
        Remainder.updateOne({ _id: reminder._id, expired: false, date: due }, { expired: true }).catch(() => {});
    }
}

async function runPendingReminders() {
    try {
        const pending = await Remainder.find({ expired: false });
        pending.forEach(scheduleReminder);
        console.log(`Scheduled ${pending.length} pending reminder(s)`);
    } catch (err) {
        console.error("Error running pending reminders:", err);
    }
}

module.exports = {
    runPendingReminders,
    scheduleReminder,
    cancelReminder,
    fireLocationReminder,
    ARRIVE_COOLDOWN_MS,
    reminderUrl,
    advanceReminder,
    nextOccurrence,
    firstOccurrence,
    isRepeating,
};
