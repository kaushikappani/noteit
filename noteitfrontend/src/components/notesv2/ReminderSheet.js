import React, { useEffect, useRef, useState } from "react";
import { ArrowRepeat, BellFill, JournalText, Pencil, Trash, XLg } from "react-bootstrap-icons";
import Sheet from "./Sheet";
import {
    REPEAT_OPTIONS,
    firstOccurrence,
    formatRelative,
    formatWhen,
    fromLocalInput,
    isRepeating,
    quickTimes,
    repeatLabel,
    repeatSummary,
    timeOnly,
    toLocalInput,
} from "./reminderUtils";
import { errorMessage, noteTitle } from "./noteUtils";
import "./reminders.css";

const validate = ({ description, when, linked }) => {
    const errors = {};
    if (!linked && !description.trim()) errors.description = "Add what to remind you about";
    const date = fromLocalInput(when);
    if (!date) errors.when = "Pick a time";
    else if (date.getTime() <= Date.now()) errors.when = "That time has already passed — pick a later one";
    return errors;
};

/**
 * Add or edit a reminder. `note` links a new reminder to a note ("Remind me" on a note: the
 * text is then optional and defaults to the note's title). `reminder` edits an existing one;
 * a fired or completed one gets an empty time so a new one is picked (that re-activates it).
 * `repeat` is always sent; on a repeating reminder the time is its next occurrence, and changing it
 * moves the whole series.
 *
 * onSubmit(payload, reminder) does the request and resolves when saved; a rejection's message is shown.
 */
const ReminderSheet = ({ open, onClose, reminder, note, noteReminders = [], onSubmit, onEditOther, onDeleteOther }) => {
    const [description, setDescription] = useState("");
    const [when, setWhen] = useState("");
    const [repeat, setRepeat] = useState("none");
    const [chip, setChip] = useState(null);
    const [linked, setLinked] = useState(null);
    const [touched, setTouched] = useState(false);
    const [error, setError] = useState(null);
    const [saving, setSaving] = useState(false);
    const [now, setNow] = useState(() => new Date());
    const descriptionRef = useRef(null);
    const whenRef = useRef(null);

    const reminderId = reminder && reminder._id;
    const noteId = note && note._id;

    useEffect(() => {
        if (!open) return undefined;
        setNow(new Date());
        setTouched(false);
        setError(null);
        setSaving(false);
        if (reminder) {
            setDescription(reminder.description || "");
            setWhen(reminder.expired ? "" : toLocalInput(reminder.date));
            setRepeat(reminder.repeat || "none");
            setLinked(reminder.note || null);
        } else {
            setDescription("");
            setWhen("");
            setRepeat("none");
            setLinked(note || null);
        }
        setChip(null);
        const focus = setTimeout(() => {
            // Phones: don't pop the keyboard over the time choices for "remind me on this note".
            if (!note && descriptionRef.current) descriptionRef.current.focus();
        }, 80);
        // Keep "In 1 hour" and the relative times honest while the sheet stays open.
        const tick = setInterval(() => setNow(new Date()), 30 * 1000);
        return () => {
            clearTimeout(focus);
            clearInterval(tick);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, reminderId, noteId]);

    const errors = validate({ description, when, linked });
    const shown = touched ? errors : {};
    const chosen = fromLocalInput(when);
    const options = quickTimes(now);
    const isEdit = !!reminder;

    const pick = (option) => {
        setChip(option.id);
        setWhen(toLocalInput(option.date));
    };

    const save = async () => {
        setTouched(true);
        setError(null);
        if (Object.keys(errors).length) {
            if (errors.description && descriptionRef.current) descriptionRef.current.focus();
            return;
        }
        // "In 1 hour" means an hour from saving, not from when the chip was tapped.
        const date = chip === "hour" ? options.find((o) => o.id === "hour").date : chosen;
        const payload = { description: description.trim(), date: date.toISOString(), repeat };
        // Always send the link on edit too: an empty text then falls back to the note's title.
        if (linked) payload.note = linked._id;
        else if (isEdit) payload.note = null;
        setSaving(true);
        try {
            await onSubmit(payload, reminder || null);
            setSaving(false);
            onClose();
        } catch (e) {
            setSaving(false);
            setError(errorMessage(e, "Couldn't save the reminder. Try again."));
        }
    };

    const others = noteReminders.filter((r) => r._id !== reminderId);
    // What the repeat means for the chosen time, and where a weekdays series really starts.
    const starts = chosen && repeat === "weekdays" ? firstOccurrence(chosen, repeat) : null;
    const shifted = starts && starts.getTime() !== chosen.getTime();
    const title = isEdit ? (reminder.expired ? "Remind me again" : "Edit reminder") : note ? "Remind me about this note" : "New reminder";

    return (
        <Sheet
            open={open}
            onClose={onClose}
            busy={saving}
            title={title}
            initialFocusRef={descriptionRef}
            className="nv2-reminder-sheet"
            footer={
                <>
                    <button type="button" className="nv2-sheet-btn" onClick={onClose} disabled={saving}>
                        Cancel
                    </button>
                    <button type="submit" form="nv2-reminder-form" className="nv2-sheet-btn primary" disabled={saving}>
                        {saving ? "Saving…" : isEdit ? "Save" : "Set reminder"}
                    </button>
                </>
            }
        >
            <form
                id="nv2-reminder-form"
                noValidate
                onSubmit={(e) => {
                    e.preventDefault();
                    save();
                }}
            >
                {linked && (
                    <div className="nv2-linked">
                        <JournalText aria-hidden="true" />
                        <span className="nv2-linked-title">{noteTitle(linked)}</span>
                        {isEdit && (
                            <button
                                type="button"
                                className="nv2-linked-x"
                                onClick={() => setLinked(null)}
                                aria-label="Unlink the note"
                                title="Unlink the note"
                            >
                                <XLg aria-hidden="true" />
                            </button>
                        )}
                    </div>
                )}

                {others.length > 0 && (
                    <div className="nv2-sheet-existing">
                        <p className="nv2-sheet-label">Already set for this note</p>
                        <ul>
                            {others.map((r) => (
                                <li key={r._id}>
                                    <BellFill className="nv2-existing-icon" aria-hidden="true" />
                                    <span className="nv2-existing-text">
                                        <strong>
                                            {formatWhen(r.date, now)}
                                            {isRepeating(r) && (
                                                <em className="nv2-existing-repeat">
                                                    <ArrowRepeat aria-hidden="true" /> {repeatLabel(r.repeat)}
                                                </em>
                                            )}
                                        </strong>
                                        {r.description && r.description !== (linked && linked.title) && <span>{r.description}</span>}
                                    </span>
                                    <button type="button" className="nv2-icon-btn" onClick={() => onEditOther(r)} aria-label={`Edit reminder for ${formatWhen(r.date, now)}`} title="Edit">
                                        <Pencil aria-hidden="true" />
                                    </button>
                                    <button type="button" className="nv2-icon-btn danger" onClick={() => onDeleteOther(r)} aria-label={`Delete reminder for ${formatWhen(r.date, now)}`} title="Delete">
                                        <Trash aria-hidden="true" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                <fieldset>
                    <label className="nv2-sheet-label" htmlFor="nv2-reminder-text">
                        Remind me to{linked ? " (optional)" : ""}
                    </label>
                    <input
                        id="nv2-reminder-text"
                        ref={descriptionRef}
                        className={`nv2-sheet-input ${shown.description ? "invalid" : ""}`}
                        type="text"
                        enterKeyHint="done"
                        autoCapitalize="sentences"
                        autoComplete="off"
                        maxLength={500}
                        placeholder={linked ? noteTitle(linked) : "e.g. Call the bank, pay rent"}
                        value={description}
                        aria-invalid={!!shown.description}
                        aria-describedby={shown.description ? "nv2-reminder-text-error" : undefined}
                        onChange={(e) => setDescription(e.target.value)}
                    />
                    {shown.description && (
                        <p className="nv2-field-error" id="nv2-reminder-text-error">
                            {shown.description}
                        </p>
                    )}
                </fieldset>

                <fieldset>
                    <legend className="nv2-sheet-label">When</legend>
                    <div className={`nv2-time-chips ${shown.when ? "invalid" : ""}`}>
                        {options.map((o) => (
                            <button
                                key={o.id}
                                type="button"
                                className={`nv2-time-chip ${chip === o.id ? "active" : ""}`}
                                aria-pressed={chip === o.id}
                                onClick={() => pick(o)}
                            >
                                <span className="nv2-time-chip-label">{o.label}</span>
                                <span className="nv2-time-chip-time">
                                    {o.id === "monday" ? `${o.date.toLocaleDateString([], { day: "numeric", month: "short" })}, ${timeOnly(o.date)}` : timeOnly(o.date)}
                                </span>
                            </button>
                        ))}
                    </div>
                    <label className="nv2-sheet-sublabel" htmlFor="nv2-reminder-when">
                        Or pick a date and time
                    </label>
                    <input
                        id="nv2-reminder-when"
                        ref={whenRef}
                        className={`nv2-sheet-input ${shown.when ? "invalid" : ""}`}
                        type="datetime-local"
                        min={toLocalInput(now)}
                        value={when}
                        aria-invalid={!!shown.when}
                        aria-describedby="nv2-reminder-when-hint"
                        onChange={(e) => {
                            setChip(null);
                            setWhen(e.target.value);
                        }}
                    />
                    <p id="nv2-reminder-when-hint" className={`nv2-when-hint ${shown.when ? "bad" : ""}`} aria-live="polite">
                        {shown.when
                            ? shown.when
                            : chosen && chosen > now
                                ? (
                                    <>
                                        <BellFill aria-hidden="true" /> {formatWhen(chosen, now)} · {formatRelative(chosen, now)}
                                    </>
                                )
                                : isEdit && reminder.expired
                                    ? "Pick a new time to bring this reminder back."
                                    : " "}
                    </p>
                </fieldset>

                <fieldset>
                    <legend className="nv2-sheet-label">Repeat</legend>
                    <div className="nv2-repeat-chips">
                        {REPEAT_OPTIONS.map((o) => (
                            <label key={o.id} className="nv2-repeat-chip">
                                <input
                                    type="radio"
                                    name="nv2-reminder-repeat"
                                    value={o.id}
                                    checked={repeat === o.id}
                                    onChange={() => setRepeat(o.id)}
                                />
                                <span>{o.label}</span>
                            </label>
                        ))}
                    </div>
                    {isRepeating({ repeat }) && (
                        <p className="nv2-when-hint" aria-live="polite">
                            <ArrowRepeat aria-hidden="true" />
                            {chosen
                                ? `${repeatSummary(repeat, starts || chosen)}${shifted ? ` · starts ${formatWhen(starts, now)}` : ""}`
                                : "Pick the first time above."}
                        </p>
                    )}
                </fieldset>

                {error && (
                    <p className="nv2-sheet-error" role="alert">
                        {error}
                    </p>
                )}
            </form>
        </Sheet>
    );
};

export default ReminderSheet;
