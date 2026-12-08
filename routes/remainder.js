/**
 * Reminders.  (The "remainder" spelling is historical — the URL and model name
 * are used by the app, the mobile client and the MCP reminder tools.)
 *
 *   GET    /api/remainders              pending reminders, soonest first (unchanged contract)
 *   GET    /api/remainders?scope=past   fired / completed in the last 30 days, newest first
 *   POST   /api/remainders/add          { description, date, note? } → 201 { message, reminder }
 *   PUT    /api/remainders/:id          { description?, date?, note? } → { reminder }
 *   POST   /api/remainders/:id/done     complete without waiting for it to fire
 *   DELETE /api/remainders/:id
 *
 * `date` may carry an offset (ISO 8601 with Z / +05:30), which is honoured as
 * given; a bare local time like "2026-03-01T10:30:00" is read in TIME_ZONE.
 * `note` links the reminder to a note the user owns or has been shared; the
 * notification then opens that note.
 */
const express = require("express");
const mongoose = require("mongoose");
const moment = require("moment-timezone");
const { Remainder, Note, NoteAccess } = require("../config/models");
const { protect } = require("../middleware/protect");
const { scheduleReminder, cancelReminder } = require("../functions/remainderJobs");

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

/** Validate description/date/note from a body. `partial` for PUT. Returns { fields } or { error }. */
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

    delete fields._noteTitle;
    return { fields };
}

router.route("/add").post(protect, async (req, res) => {
    try {
        const { fields, error } = await readFields(req);
        if (error) return res.status(400).json({ message: error });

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
        }
        await reminder.save();
        scheduleReminder(reminder);
        await reminder.populate("note", "title");
        return res.json({ reminder: present(reminder) });
    } catch (e) {
        console.error("Error updating reminder:", e);
        return res.status(500).json({ message: "Could not update the reminder" });
    }
});

router.route("/:id/done").post(protect, async (req, res) => {
    try {
        const reminder = await ownReminder(req, res);
        if (!reminder) return;
        cancelReminder(reminder._id);
        reminder.expired = true;
        await reminder.save();
        await reminder.populate("note", "title");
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
