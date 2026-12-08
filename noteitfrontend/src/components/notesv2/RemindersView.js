import React, { useState } from "react";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import ListSubheader from "@mui/material/ListSubheader";
import {
    Alarm,
    ArrowCounterclockwise,
    BellFill,
    BellSlash,
    CheckLg,
    ChevronRight,
    JournalText,
    Pencil,
    Plus,
    ThreeDotsVertical,
    Trash,
} from "react-bootstrap-icons";
import { formatRelative, formatWhen, groupPending, inOneHour, timeOnly, tomorrowAt9 } from "./reminderUtils";
import { noteTitle } from "./noteUtils";

const menuProps = {
    PaperProps: { className: "nv2-menu" },
    anchorOrigin: { vertical: "bottom", horizontal: "right" },
    transformOrigin: { vertical: "top", horizontal: "right" },
};

// The linked note, as a button that opens it. When the reminder's text is the note's title
// (the default for "remind me" on a note) the chip just says "Open note".
const NoteChip = ({ note, label, onOpenNote }) =>
    note ? (
        <button type="button" className="nv2-note-chip" onClick={() => onOpenNote(note._id, note)} title={`Open “${noteTitle(note)}”`}>
            <JournalText aria-hidden="true" />
            <span>{label === noteTitle(note) ? "Open note" : noteTitle(note)}</span>
        </button>
    ) : null;

const ReminderRow = ({ reminder, now, onDone, onSnooze, onEdit, onDelete, onOpenNote }) => {
    const [snoozeEl, setSnoozeEl] = useState(null);
    const [moreEl, setMoreEl] = useState(null);
    const overdue = new Date(reminder.date) < now;
    const label = reminder.description || noteTitle(reminder.note);

    return (
        <li className={`nv2-rem ${overdue ? "overdue" : ""}`}>
            <button type="button" className="nv2-rem-done" onClick={() => onDone(reminder)} aria-label={`Mark done: ${label}`} title="Mark done">
                <span className="nv2-rem-circle" aria-hidden="true">
                    <CheckLg />
                </span>
            </button>
            <div className="nv2-rem-body">
                <div className="nv2-rem-text">{label}</div>
                <div className="nv2-rem-meta">
                    <span className="nv2-rem-time" title={new Date(reminder.date).toLocaleString()}>
                        {formatWhen(reminder.date, now)}
                    </span>
                    <span className="nv2-rem-rel">{formatRelative(reminder.date, now)}</span>
                </div>
                {reminder.note && <NoteChip note={reminder.note} label={label} onOpenNote={onOpenNote} />}
            </div>
            <div className="nv2-rem-actions">
                <button
                    type="button"
                    className="nv2-icon-btn"
                    aria-label={`Snooze: ${label}`}
                    title="Snooze"
                    aria-haspopup="menu"
                    onClick={(e) => setSnoozeEl(e.currentTarget)}
                >
                    <Alarm aria-hidden="true" />
                </button>
                <button
                    type="button"
                    className="nv2-icon-btn"
                    aria-label={`More actions: ${label}`}
                    title="More"
                    aria-haspopup="menu"
                    onClick={(e) => setMoreEl(e.currentTarget)}
                >
                    <ThreeDotsVertical aria-hidden="true" />
                </button>
            </div>

            <Menu anchorEl={snoozeEl} open={!!snoozeEl} onClose={() => setSnoozeEl(null)} {...menuProps}>
                <ListSubheader className="nv2-menu-heading">Snooze until</ListSubheader>
                <MenuItem
                    onClick={() => {
                        setSnoozeEl(null);
                        onSnooze(reminder, inOneHour());
                    }}
                >
                    <span className="nv2-menu-main">In 1 hour</span>
                    <span className="nv2-menu-side">{timeOnly(inOneHour())}</span>
                </MenuItem>
                <MenuItem
                    onClick={() => {
                        setSnoozeEl(null);
                        onSnooze(reminder, tomorrowAt9());
                    }}
                >
                    <span className="nv2-menu-main">Tomorrow</span>
                    <span className="nv2-menu-side">{timeOnly(tomorrowAt9())}</span>
                </MenuItem>
                <MenuItem
                    onClick={() => {
                        setSnoozeEl(null);
                        onEdit(reminder);
                    }}
                >
                    <span className="nv2-menu-main">Pick a time…</span>
                </MenuItem>
            </Menu>
            <Menu anchorEl={moreEl} open={!!moreEl} onClose={() => setMoreEl(null)} {...menuProps}>
                <MenuItem
                    onClick={() => {
                        setMoreEl(null);
                        onEdit(reminder);
                    }}
                >
                    <Pencil className="nv2-menu-icon" aria-hidden="true" /> Edit
                </MenuItem>
                <MenuItem
                    className="nv2-menu-danger"
                    onClick={() => {
                        setMoreEl(null);
                        onDelete(reminder);
                    }}
                >
                    <Trash className="nv2-menu-icon" aria-hidden="true" /> Delete
                </MenuItem>
            </Menu>
        </li>
    );
};

const PastRow = ({ reminder, now, onEdit, onDelete, onOpenNote }) => {
    const label = reminder.description || noteTitle(reminder.note);
    const status = reminder.firedAt ? `Reminded ${formatWhen(reminder.firedAt, now)}` : `Done · was due ${formatWhen(reminder.date, now)}`;
    return (
        <li className="nv2-rem past">
            <span className="nv2-rem-done static" aria-hidden="true">
                <span className="nv2-rem-circle checked">
                    <CheckLg />
                </span>
            </span>
            <div className="nv2-rem-body">
                <div className="nv2-rem-text">{label}</div>
                <div className="nv2-rem-meta">
                    <span>{status}</span>
                </div>
                {reminder.note && <NoteChip note={reminder.note} label={label} onOpenNote={onOpenNote} />}
            </div>
            <div className="nv2-rem-actions">
                <button type="button" className="nv2-icon-btn" onClick={() => onEdit(reminder)} aria-label={`Remind me again: ${label}`} title="Remind me again">
                    <ArrowCounterclockwise aria-hidden="true" />
                </button>
                <button type="button" className="nv2-icon-btn danger" onClick={() => onDelete(reminder)} aria-label={`Delete: ${label}`} title="Delete">
                    <Trash aria-hidden="true" />
                </button>
            </div>
        </li>
    );
};

const PushPrompt = ({ push }) => {
    const [busy, setBusy] = useState(false);
    if (!push || push.permission === "granted") return null;
    if (!push.supported) {
        return (
            <div className="nv2-push info" role="note">
                <BellSlash aria-hidden="true" className="nv2-push-icon" />
                <p>This browser can't show notifications, so reminders will only appear here. On iPhone, add NoteIt to your Home Screen to get them.</p>
            </div>
        );
    }
    if (push.permission === "denied") {
        return (
            <div className="nv2-push warn" role="note">
                <BellSlash aria-hidden="true" className="nv2-push-icon" />
                <p>
                    Notifications are blocked for NoteIt, so reminders can't reach you. Allow them in your browser's site settings
                    (the icon left of the address bar).
                </p>
            </div>
        );
    }
    return (
        <div className="nv2-push" role="note">
            <BellFill aria-hidden="true" className="nv2-push-icon" />
            <p>Turn on notifications so reminders reach you even when NoteIt is closed.</p>
            <button
                type="button"
                className="nv2-btn primary"
                disabled={busy}
                onClick={async () => {
                    setBusy(true);
                    try {
                        await push.enable();
                    } finally {
                        setBusy(false);
                    }
                }}
            >
                {busy ? "Waiting…" : "Enable notifications"}
            </button>
        </div>
    );
};

const SkeletonRows = () => (
    <ul className="nv2-rem-list" aria-hidden="true">
        {[0, 1, 2].map((i) => (
            <li key={i} className="nv2-rem skeleton">
                <span className="nv2-skel circle" />
                <div className="nv2-rem-body">
                    <span className="nv2-skel line" style={{ width: `${70 - i * 12}%` }} />
                    <span className="nv2-skel line short" />
                </div>
            </li>
        ))}
    </ul>
);

const RemindersView = ({
    reminders,
    status,
    onRetry,
    past,
    onLoadPast,
    now,
    onAdd,
    onDone,
    onSnooze,
    onEdit,
    onDelete,
    onOpenNote,
    push,
    compact,
}) => {
    const [showPast, setShowPast] = useState(false);
    const groups = groupPending(reminders, now);
    const rowProps = { now, onDone, onSnooze, onEdit, onDelete, onOpenNote };

    const togglePast = () => {
        const next = !showPast;
        setShowPast(next);
        if (next) onLoadPast();
    };

    return (
        <section className="nv2-reminders" aria-label="Reminders">
            {!compact && (
                <div className="nv2-pane-head">
                    <div>
                        <h1 className="nv2-pane-title">Reminders</h1>
                        <p className="nv2-pane-sub">
                            {reminders.length ? `${reminders.length} upcoming` : status.loading ? "Loading…" : "Nothing upcoming"}
                        </p>
                    </div>
                    <button type="button" className="nv2-btn primary" onClick={onAdd}>
                        <Plus aria-hidden="true" size={20} /> New
                    </button>
                </div>
            )}

            <PushPrompt push={push} />

            {status.error && (
                <div className="nv2-error" role="alert">
                    <span>{status.error}</span>
                    <button type="button" className="nv2-btn" onClick={onRetry}>
                        Retry
                    </button>
                </div>
            )}

            {status.loading && !reminders.length ? (
                <SkeletonRows />
            ) : groups.length ? (
                groups.map((g) => (
                    <div key={g.id} className={`nv2-rem-group ${g.id}`}>
                        <h2 className="nv2-section-label">
                            {g.label}
                            <span className="nv2-section-count">{g.items.length}</span>
                        </h2>
                        <ul className="nv2-rem-list">
                            {g.items.map((r) => (
                                <ReminderRow key={r._id} reminder={r} {...rowProps} />
                            ))}
                        </ul>
                    </div>
                ))
            ) : (
                !status.error && (
                    <div className="nv2-empty">
                        <div className="nv2-empty-art" aria-hidden="true">
                            <Alarm size={30} />
                        </div>
                        <h2>No upcoming reminders</h2>
                        <p>Set one for anything, or use the bell on a note to be reminded about it.</p>
                        <button type="button" className="nv2-btn primary" onClick={onAdd}>
                            <Plus aria-hidden="true" size={20} /> New reminder
                        </button>
                    </div>
                )
            )}

            <div className="nv2-past">
                <button type="button" className="nv2-past-toggle" aria-expanded={showPast} onClick={togglePast}>
                    <ChevronRight aria-hidden="true" className="nv2-past-chevron" />
                    <span>Earlier</span>
                    <span className="nv2-past-hint">last 30 days</span>
                    {past.loaded && <span className="nv2-section-count">{past.items.length}</span>}
                </button>
                {showPast && (
                    <div className="nv2-past-body">
                        {past.error && (
                            <div className="nv2-error" role="alert">
                                <span>{past.error}</span>
                                <button type="button" className="nv2-btn" onClick={onLoadPast}>
                                    Retry
                                </button>
                            </div>
                        )}
                        {past.loading && !past.items.length ? (
                            <SkeletonRows />
                        ) : past.items.length ? (
                            <ul className="nv2-rem-list">
                                {past.items.map((r) => (
                                    <PastRow key={r._id} reminder={r} now={now} onEdit={onEdit} onDelete={onDelete} onOpenNote={onOpenNote} />
                                ))}
                            </ul>
                        ) : (
                            !past.error && <p className="nv2-muted-line">Nothing in the last 30 days.</p>
                        )}
                    </div>
                )}
            </div>
        </section>
    );
};

export default RemindersView;
