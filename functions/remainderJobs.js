/**
 * Reminder scheduling.
 *
 * Each pending reminder is one node-schedule job named after the reminder, so
 * it can be cancelled or moved when the reminder is edited, completed or
 * deleted. The job re-reads the reminder when it fires, so whatever it says at
 * that moment is what the notification says.
 *
 * Jobs live in process memory. On start-up every pending reminder is
 * rescheduled, and ones that came due while the server was down or asleep
 * (Render's free plan stops idle processes) are sent then, late, as long as
 * they are less than a day overdue; older ones are closed without a
 * notification nobody would want any more.
 */
const schedule = require("node-schedule");
const moment = require("moment-timezone");
const { Remainder, User } = require("../config/models");
const { triggerNotifications } = require("../middleware/StockScheduler");

const LATE_LIMIT_MS = 24 * 60 * 60 * 1000;
const TIME_ZONE = () => process.env.TIME_ZONE || "Asia/Kolkata";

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

async function fireReminder(id, { late = false } = {}) {
    // Atomically claim it, so a reminder never notifies twice (e.g. a restart racing a job).
    const reminder = await Remainder.findOneAndUpdate(
        { _id: id, expired: false },
        { expired: true, firedAt: new Date() },
        { new: true }
    ).populate("note", "title");
    if (!reminder) return;

    const user = await User.findById(reminder.user).select("-password");
    if (!user) return;

    const when = moment(reminder.date).tz(TIME_ZONE()).format("ddd D MMM, h:mm A");
    const noteTitle = reminder.note && reminder.note.title;
    const lines = [reminder.description || noteTitle || "Reminder"];
    if (noteTitle && noteTitle !== reminder.description) lines.push(`📝 ${noteTitle}`);
    if (late) lines.push(`(was due ${when})`);

    try {
        await triggerNotifications(
            { title: late ? "⏰ Missed reminder" : "⏰ Reminder", body: lines.join("\n"), data: { url: reminderUrl(reminder) } },
            user
        );
    } catch (err) {
        console.error("Error sending reminder notification:", err);
    }
}

/** (Re)schedule one reminder. Safe to call again after any edit. */
function scheduleReminder(reminder) {
    cancelReminder(reminder._id);
    if (reminder.expired) return;

    const due = new Date(reminder.date);
    if (Number.isNaN(due.getTime())) return;

    const overdueMs = Date.now() - due.getTime();
    if (overdueMs >= 0) {
        // Already due: send now (late) if it still matters, otherwise just close it.
        if (overdueMs < LATE_LIMIT_MS) {
            fireReminder(reminder._id, { late: overdueMs > 60 * 1000 }).catch((e) => console.error("Error firing reminder:", e));
        } else {
            Remainder.updateOne({ _id: reminder._id, expired: false }, { expired: true }).catch(() => {});
        }
        return;
    }

    schedule.scheduleJob(jobName(reminder._id), due, () => {
        fireReminder(reminder._id).catch((e) => console.error("Error firing reminder:", e));
    });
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

module.exports = { runPendingReminders, scheduleReminder, cancelReminder, reminderUrl };
