import React, { useEffect, useRef, useState } from "react";
import axios from "axios";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import ListSubheader from "@mui/material/ListSubheader";
import {
    Alarm,
    ArrowCounterclockwise,
    ArrowRepeat,
    BellFill,
    BellSlash,
    CheckLg,
    ChevronRight,
    GeoAltFill,
    JournalText,
    Pencil,
    Plus,
    ThreeDotsVertical,
    Trash,
} from "react-bootstrap-icons";
import {
    JUST_RANG_MS,
    SNOOZE_CHOICES,
    formatRadius,
    formatRelative,
    formatWhen,
    groupPending,
    inOneHour,
    isPlace,
    isRepeating,
    justRang,
    repeatLabel,
    snoozeDate,
    timeOnly,
    tomorrowAt9,
} from "./reminderUtils";
import { errorMessage, noteTitle } from "./noteUtils";
import "./reminders.css";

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

const RepeatBadge = ({ repeat }) => {
    const label = repeatLabel(repeat);
    if (!label) return null;
    return (
        <span className="nv2-rem-repeat" title={`Repeats: ${label.toLowerCase()}`}>
            <ArrowRepeat aria-hidden="true" />
            <span className="nv2-rem-sr">Repeats </span>
            {label}
        </span>
    );
};

// Where a place reminder rings: "Office · within 200 m · every time".
const PlaceMeta = ({ location }) => (
    <span className="nv2-rem-place" title={`Rings when you open NoteIt within ${formatRadius(location.radius)} of ${location.name}`}>
        <GeoAltFill aria-hidden="true" />
        <span className="nv2-rem-sr">At </span>
        {location.name}
        <span className="nv2-rem-place-sub"> · within {formatRadius(location.radius)}{location.every ? " · every time" : ""}</span>
    </span>
);

// Snooze presets plus Done, as a strip of big buttons under a reminder that is due or just rang.
const QuickActions = ({ label, now, busy, onSnooze, onDone, doneTitle }) => (
    <div className="nv2-rem-quick" role="group" aria-label={`Snooze or finish: ${label}`}>
        {SNOOZE_CHOICES.map((c, i) => (
            <button
                key={c.id}
                type="button"
                className="nv2-rem-quick-btn"
                disabled={busy}
                onClick={() => onSnooze(c.id)}
                aria-label={`Snooze ${c.long}`}
                title={`Snooze until ${formatWhen(snoozeDate(c.id, now), now)}`}
            >
                {i === 0 && <Alarm aria-hidden="true" />}
                {c.label}
            </button>
        ))}
        <button type="button" className="nv2-rem-quick-btn done" disabled={busy} onClick={onDone} title={doneTitle}>
            <CheckLg aria-hidden="true" /> Done
        </button>
    </div>
);

// "Done" on a reminder that rang only clears it from the top of the list (a one-off is already
// finished, a repeating one has moved on), so which ones were cleared is kept on this device,
// per ring: { id: firedAt }.
const DISMISSED_KEY = "nv2-rem-dismissed";
const readDismissed = () => {
    try {
        return JSON.parse(window.localStorage.getItem(DISMISSED_KEY)) || {};
    } catch (e) {
        return {};
    }
};

// A repeating reminder's time is its next occurrence; "done" on it skips that one.
const ReminderRow = ({ reminder, now, busy, onDone, onSnooze, onSnoozePreset, onEdit, onDelete, onOpenNote }) => {
    const [snoozeEl, setSnoozeEl] = useState(null);
    const [moreEl, setMoreEl] = useState(null);
    const atPlace = isPlace(reminder);
    const overdue = !atPlace && new Date(reminder.date) < now;
    const repeating = isRepeating(reminder);
    const label = reminder.description || noteTitle(reminder.note);
    const doneTitle = repeating ? "Done — skip to the next one" : atPlace && reminder.location.every ? "Done — stop reminding me here" : "Mark done";

    return (
        <li className={`nv2-rem ${overdue ? "overdue has-quick" : ""} ${atPlace ? "place" : ""}`}>
            <button type="button" className="nv2-rem-done" onClick={() => onDone(reminder)} aria-label={`${doneTitle}: ${label}`} title={doneTitle}>
                <span className="nv2-rem-circle" aria-hidden="true">
                    <CheckLg />
                </span>
            </button>
            <div className="nv2-rem-body">
                <div className="nv2-rem-text">{label}</div>
                <div className="nv2-rem-meta">
                    {atPlace ? (
                        <PlaceMeta location={reminder.location} />
                    ) : (
                        <>
                            <RepeatBadge repeat={reminder.repeat} />
                            <span className="nv2-rem-time" title={new Date(reminder.date).toLocaleString()}>
                                {repeating && !overdue && <span className="nv2-rem-sr">Next: </span>}
                                {formatWhen(reminder.date, now)}
                            </span>
                            <span className="nv2-rem-rel">{formatRelative(reminder.date, now)}</span>
                        </>
                    )}
                </div>
                {reminder.note && <NoteChip note={reminder.note} label={label} onOpenNote={onOpenNote} />}
            </div>
            <div className="nv2-rem-actions">
                {/* Due ones get the quick strip below instead; a repeating series is moved with Edit
                    (snoozing one that isn't due would just add a copy); a place reminder has no time. */}
                {!overdue && !repeating && !atPlace && (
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
                )}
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
            {overdue && (
                <QuickActions
                    label={label}
                    now={now}
                    busy={busy}
                    onSnooze={(preset) => onSnoozePreset(reminder, preset)}
                    onDone={() => onDone(reminder)}
                    doneTitle={doneTitle}
                />
            )}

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

// A reminder that rang in the last couple of hours, offered for a snooze (or cleared with Done).
const JustRangRow = ({ reminder, now, busy, onSnoozePreset, onDismiss, onOpenNote }) => {
    const label = reminder.description || noteTitle(reminder.note);
    const repeating = isRepeating(reminder);
    const atPlace = isPlace(reminder);
    return (
        <li className="nv2-rem rang has-quick">
            <span className="nv2-rem-done static" aria-hidden="true">
                {atPlace ? <GeoAltFill className="nv2-rem-bell" /> : <BellFill className="nv2-rem-bell" />}
            </span>
            <div className="nv2-rem-body">
                <div className="nv2-rem-text">{label}</div>
                <div className="nv2-rem-meta">
                    <span title={new Date(reminder.firedAt).toLocaleString()}>Reminded {timeOnly(reminder.firedAt)}</span>
                    <span className="nv2-rem-rel">{formatRelative(reminder.firedAt, now)}</span>
                    {repeating && <RepeatBadge repeat={reminder.repeat} />}
                    {repeating && <span>Next: {formatWhen(reminder.date, now)}</span>}
                    {atPlace && <PlaceMeta location={reminder.location} />}
                </div>
                {reminder.note && <NoteChip note={reminder.note} label={label} onOpenNote={onOpenNote} />}
            </div>
            {atPlace ? (
                <div className="nv2-rem-quick" role="group" aria-label={`Clear: ${label}`}>
                    <button type="button" className="nv2-rem-quick-btn done" disabled={busy} onClick={() => onDismiss(reminder)} title="Done — clear it from here">
                        <CheckLg aria-hidden="true" /> Done
                    </button>
                </div>
            ) : (
                <QuickActions
                    label={label}
                    now={now}
                    busy={busy}
                    onSnooze={(preset) => onSnoozePreset(reminder, preset)}
                    onDone={() => onDismiss(reminder)}
                    doneTitle="Done — clear it from here"
                />
            )}
        </li>
    );
};

const PastRow = ({ reminder, now, onEdit, onDelete, onOpenNote }) => {
    const label = reminder.description || noteTitle(reminder.note);
    const status = reminder.firedAt
        ? `Reminded ${formatWhen(reminder.firedAt, now)}${isPlace(reminder) ? ` at ${reminder.location.name}` : ""}`
        : isPlace(reminder)
            ? `Done · was for ${reminder.location.name}`
            : `Done · was due ${formatWhen(reminder.date, now)}`;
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
    const [dismissed, setDismissed] = useState(readDismissed);
    const [busyId, setBusyId] = useState(null);
    const [notice, setNotice] = useState(null);
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        // Reminders that rang recently are offered at the top, and one-offs that rang have left the
        // pending list for the past one: load it with the view.
        if (!past.loaded && !past.loading) onLoadPast();
        return () => {
            mounted.current = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (!notice) return undefined;
        const t = setTimeout(() => setNotice(null), 5000);
        return () => clearTimeout(t);
    }, [notice]);

    const dismiss = (reminder) => {
        const next = { [reminder._id]: String(reminder.firedAt) };
        // Only rings that could still be shown are worth remembering.
        Object.entries(dismissed).forEach(([id, firedAt]) => {
            if (Date.now() - new Date(firedAt).getTime() < JUST_RANG_MS) next[id] = next[id] || firedAt;
        });
        setDismissed(next);
        try {
            window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
        } catch (e) {
            // Private mode / storage full: it is cleared for this visit only.
        }
    };

    const snoozePreset = async (reminder, preset) => {
        // A one-off just moves: the page's snooze updates the lists and confirms it.
        if (!isRepeating(reminder)) return onSnooze(reminder, snoozeDate(preset, new Date()));
        // A repeating reminder keeps its schedule: the server adds a one-off copy at the snooze time
        // (and moves the series past an occurrence that is due but hasn't rung).
        setBusyId(reminder._id);
        try {
            const { data } = await axios.post(`/api/remainders/${reminder._id}/snooze`, { preset }, { withCredentials: true });
            if (!mounted.current) return undefined;
            if (reminder.firedAt) dismiss(reminder);
            onRetry();
            setNotice({ text: `Snoozed until ${formatWhen(data.reminder.date)} — the repeating reminder stays on schedule.` });
        } catch (e) {
            if (mounted.current) setNotice({ text: errorMessage(e, "Couldn't snooze the reminder."), error: true });
        } finally {
            if (mounted.current) setBusyId(null);
        }
        return undefined;
    };

    const groups = groupPending(reminders, now);
    const rowProps = { now, onDone, onSnooze, onSnoozePreset: snoozePreset, onEdit, onDelete, onOpenNote };

    // Rang recently and not cleared: one-offs from the past list (unless snoozed back into the
    // pending one meanwhile), repeating ones, which stay pending at their next time, and place
    // reminders that ring on every arrival.
    const pendingIds = new Set(reminders.map((r) => r._id));
    const rang = [...past.items.filter((r) => !pendingIds.has(r._id)), ...reminders.filter((r) => isRepeating(r) || (isPlace(r) && r.location.every))]
        .filter((r) => justRang(r, now) && dismissed[r._id] !== String(r.firedAt))
        .sort((a, b) => new Date(b.firedAt) - new Date(a.firedAt));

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

            {notice && (
                <p className={`nv2-rem-notice ${notice.error ? "error" : ""}`} role={notice.error ? "alert" : "status"}>
                    {notice.text}
                </p>
            )}

            {rang.length > 0 && (
                <div className="nv2-rem-group rang">
                    <h2 className="nv2-section-label">
                        Just reminded
                        <span className="nv2-section-count">{rang.length}</span>
                    </h2>
                    <ul className="nv2-rem-list">
                        {rang.map((r) => (
                            <JustRangRow
                                key={r._id}
                                reminder={r}
                                now={now}
                                busy={busyId === r._id}
                                onSnoozePreset={snoozePreset}
                                onDismiss={dismiss}
                                onOpenNote={onOpenNote}
                            />
                        ))}
                    </ul>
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
                                <ReminderRow key={r._id} reminder={r} busy={busyId === r._id} {...rowProps} />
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
                        <p>Set one for a time or a place, or use the bell on a note to be reminded about it.</p>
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
