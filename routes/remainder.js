/**
 * Reminders.  (The "remainder" spelling is historical — the URL and model name
 * are used by the app, the mobile client and the MCP reminder tools.)
 *
 *   GET    /api/remainders              pending reminders, soonest first (unchanged contract)
 *   GET    /api/remainders?scope=past   fired / completed one-offs from the last 30 days, newest first
 *   POST   /api/remainders/add          { description, date, note?, repeat? } → 201 { message, reminder }
 *   PUT    /api/remainders/:id          { description?, date?, note?, repeat? } → { reminder }
 *   POST   /api/remainders/:id/snooze   { preset } → { message, reminder }
 *   POST   /api/remainders/:id/done     { occurrence? } → { reminder }
 *   DELETE /api/remainders/:id
 *
 * `date` may carry an offset (ISO 8601 with Z / +05:30), which is honoured as
 * given; a bare local time like "2026-03-01T10:30:00" is read in TIME_ZONE.
 * `note` links the reminder to a note the user owns or has been shared; the
 * notification then opens that note.
 *
 * `repeat` is one of REMINDER_REPEATS (default "none"). A repeating reminder
 * never expires: each time it rings it moves on to its next occurrence, so it
 * stays in the pending list with `date` = the next time and `firedAt` = the
 * last time it rang, and never shows up in scope=past (which therefore only
 * holds one-offs; a reminder switched to "none" joins it once it fires).
 * "weekdays" means Mon–Fri: one set for a weekend starts the Monday after.
 * Deleting a repeating reminder stops it; setting repeat to "none" makes it a
 * one-off at its next occurrence.
 *
 * Snooze presets: 10m, 15m, 30m, 1h, 3h, tomorrow (9:00 AM). A one-off moves
 * to the snooze time; a repeating reminder keeps its schedule and the response
 * carries a new one-off copy that rings at the snooze time (a different _id).
 *
 * Done: a one-off is completed. A repeating reminder skips its upcoming
 * occurrence — unless `occurrence` (the time that rang, sent by notification
 * buttons) is given and the reminder has already moved past it, in which case
 * nothing changes. See functions/reminderActions.js.
 */
const express = require("express");
const mongoose = require("mongoose");
const moment = require("moment-timezone");
const { Remainder, Note, NoteAccess, REMINDER_REPEATS } = require("../config/models");
const { protect } = require("../middleware/protect");
const { scheduleReminder, cancelReminder, nextOccurrence, firstOccurrence, isRepeating } = require("../functions/remainderJobs");
const { snoozeReminder, completeReminder, SNOOZE_PRESETS } = require("../functions/reminderActions");

const router = express.Router();

const PAST_DAYS = 30;
const MAX_DESCRIPTION = 500;
// A reminder set for a time that has just gone (clock skew, a slow form) still fires — once, now.
const PAST_TOLERANCE_MS = 2 * 60 * 1000;

const TIME_ZONE = () => process.env.TIME_ZONE || "Asia/Kolkata";

function parseDate(value) {
    if (value === undefined || value === null || value === "") return null;
    const s = String(value);
    const hasOffset = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
    const m = hasOffset ? moment(s, moment.ISO_8601) : moment.tz(s, moment.ISO_8601, TIME_ZONE());
    return m.isValid() ? m.toDate() : null;
}

const isObjectId = (id) => typeof id === "string" && mongoose.Types.ObjectId.isValid(id) && /^[a-f0-9]{24}$/i.test(id);

/** The note, if the user may attach a reminder to it (owner, or shared with them). */
async function accessibleNote(noteId, user) {
    if (!isObjectId(noteId)) return null;
    const note = await Note.findById(noteId).select("title user");
    if (!note) return null;
    if (String(note.user) === String(user._id)) return note;
    const shared = await NoteAccess.findOne({ note: note._id, user: user._id, isActive: true });
    return shared ? note : null;
}

/** The shape every endpoint returns: the stored fields, with `note` as { _id, title } or null. */
function present(reminder) {
    const r = reminder.toObject ? reminder.toObject() : reminder;
    const note = r.note && r.note._id ? { _id: r.note._id, title: r.note.title } : null;
    return {
        _id: r._id,
        description: r.description,
        date: r.date,
        expired: r.expired,
        firedAt: r.firedAt || null,
        repeat: r.repeat || "none",
        note,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
    };
}

async function ownReminder(req, res) {
    if (!isObjectId(req.params.id)) {
        res.status(404).json({ message: "Reminder not found" });
        return null;
    }
    const reminder = await Remainder.findOne({ _id: req.params.id, user: req.user._id });
    if (!reminder) res.status(404).json({ message: "Reminder not found" });
    return reminder;
}

/** Validate description/date/note/repeat from a body. `partial` for PUT. Returns { fields } or { error }. */
async function readFields(req, { partial = false } = {}) {
    const body = req.body || {};
    const fields = {};

    if (!partial || body.note !== undefined) {
        if (body.note === null || body.note === "" || body.note === undefined) {
            fields.note = null;
        } else {
            const note = await accessibleNote(String(body.note), req.user);
            if (!note) return { error: "That note doesn't exist or isn't yours" };
            fields.note = note._id;
            fields._noteTitle = note.title;
        }
    }

    if (!partial || body.description !== undefined) {
        const description = typeof body.description === "string" ? body.description.trim() : "";
        // "Remind me" on a note may leave the text empty: the note's title says it.
        fields.description = (description || fields._noteTitle || "").slice(0, MAX_DESCRIPTION);
        if (!fields.description) return { error: "description is required" };
    }

    if (!partial || body.date !== undefined) {
        const date = parseDate(body.date);
        if (!date) return { error: "date must be a valid date and time, e.g. 2026-03-01T10:30:00" };
        if (date.getTime() < Date.now() - PAST_TOLERANCE_MS) return { error: "That time has already passed" };
        fields.date = date;
    }

    if (!partial || body.repeat !== undefined) {
        const repeat = body.repeat === undefined || body.repeat === null || body.repeat === "" ? "none" : String(body.repeat).trim().toLowerCase();
        if (!REMINDER_REPEATS.includes(repeat)) return { error: `repeat must be one of: ${REMINDER_REPEATS.join(", ")}` };
        fields.repeat = repeat;
    }

    delete fields._noteTitle;
    return { fields };
}

router.route("/add").post(protect, async (req, res) => {
    try {
        const { fields, error } = await readFields(req);
        if (error) return res.status(400).json({ message: error });
        fields.date = firstOccurrence(fields.date, fields.repeat);

        const reminder = await new Remainder({ user: req.user._id, ...fields }).save();
        scheduleReminder(reminder);
        await reminder.populate("note", "title");
        return res.status(201).json({ message: "Reminder Added", reminder: present(reminder) });
    } catch (e) {
        console.error("Error adding reminder:", e);
        return res.status(500).json({ message: "Could not add the reminder" });
    }
});

router.route("/").get(protect, async (req, res) => {
    try {
        if (req.query.scope === "past") {
            const since = new Date(Date.now() - PAST_DAYS * 24 * 60 * 60 * 1000);
            const past = await Remainder.find({ user: req.user._id, expired: true, updatedAt: { $gte: since } })
                .sort({ date: -1 })
                .limit(100)
                .populate("note", "title");
            return res.status(200).json(past.map(present));
        }

        const pending = await Remainder.find({ user: req.user._id, expired: false })
            .sort({ date: 1 })
            .populate("note", "title");
        return res.status(200).json(pending.map(present));
    } catch (e) {
        console.error("Error listing reminders:", e);
        return res.status(500).json({ message: "Could not load reminders" });
    }
});

router.route("/:id").put(protect, async (req, res) => {
    try {
        const reminder = await ownReminder(req, res);
        if (!reminder) return;
        const { fields, error } = await readFields(req, { partial: true });
        if (error) return res.status(400).json({ message: error });

        Object.assign(reminder, fields);
        // A new time brings a fired or completed reminder back (snooze / reschedule).
        if (fields.date) {
            reminder.expired = false;
            reminder.firedAt = null;
        } else if (fields.repeat && isRepeating(fields.repeat) && reminder.expired) {
            // Making a finished reminder repeat brings it back at its next occurrence.
            reminder.date = nextOccurrence(reminder.date, reminder.repeat, new Date());
            reminder.expired = false;
        }
        if (fields.date || fields.repeat) reminder.date = firstOccurrence(reminder.date, reminder.repeat);
        await reminder.save();
        scheduleReminder(reminder);
        await reminder.populate("note", "title");
        return res.json({ reminder: present(reminder) });
    } catch (e) {
        console.error("Error updating reminder:", e);
        return res.status(500).json({ message: "Could not update the reminder" });
    }
});

router.route("/:id/snooze").post(protect, async (req, res) => {
    try {
        const preset = req.body && req.body.preset;
        if (!SNOOZE_PRESETS.includes(preset)) {
            return res.status(400).json({ message: `preset must be one of: ${SNOOZE_PRESETS.join(", ")}` });
        }
        const reminder = await snoozeReminder(req.params.id, req.user._id, preset);
        if (!reminder) return res.status(404).json({ message: "Reminder not found" });
        const until = moment(reminder.date).tz(TIME_ZONE()).format("ddd D MMM, h:mm A");
        return res.json({ message: `Snoozed until ${until}`, reminder: present(reminder) });
    } catch (e) {
        console.error("Error snoozing reminder:", e);
        return res.status(500).json({ message: "Could not snooze the reminder" });
    }
});

router.route("/:id/done").post(protect, async (req, res) => {
    try {
        const body = req.body || {};
        // Without `occurrence` (the app's "done"), a repeating reminder skips its upcoming one.
        let opts = { skip: true };
        if (body.occurrence !== undefined && body.occurrence !== null && body.occurrence !== "") {
            const occurrence = parseDate(body.occurrence);
            if (!occurrence) return res.status(400).json({ message: "occurrence must be a valid date and time" });
            opts = { occurrence };
        }
        const reminder = await completeReminder(req.params.id, req.user._id, opts);
        if (!reminder) return res.status(404).json({ message: "Reminder not found" });
        return res.json({ reminder: present(reminder) });
    } catch (e) {
        console.error("Error completing reminder:", e);
        return res.status(500).json({ message: "Could not complete the reminder" });
    }
});

router.route("/:id").delete(protect, async (req, res) => {
    try {
        const reminder = await ownReminder(req, res);
        if (!reminder) return;
        cancelReminder(reminder._id);
        await reminder.deleteOne();
        return res.json({ message: "Reminder deleted" });
    } catch (e) {
        console.error("Error deleting reminder:", e);
        return res.status(500).json({ message: "Could not delete the reminder" });
    }
});

module.exports = router;
