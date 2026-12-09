import React from "react";
import { Archive, Bell, BellFill, BoxArrowUp, CheckSquare, GeoAltFill, Palette, PeopleFill, PinAngle, PinAngleFill, Trash } from "react-bootstrap-icons";
import { editedLabel, fullDate, isDefaultColor, noteLabels, noteTitle, plainText } from "./notesv2/noteUtils";
import { isPlace, reminderShort, reminderWhen } from "./notesv2/reminderUtils";
import Highlight from "./notesv2/Highlight";

// Label chips shown on a card; the rest collapse into "+N".
const CARD_LABELS = 3;

/**
 * A note in the Notes v2 list: title, two-line preview, its labels, when it was edited, checklist
 * progress, and its colour, pin and next reminder. Actions (remind, colour, archive, pin — or
 * unarchive / delete for an archived note) show on hover with a mouse, and always
 * (`inlineActions`) on touch screens and in the phone layout, where there is no hover.
 *
 * As a search result (`result`): the preview is the snippet around the match, with the matched
 * words marked in it and in the title, and an archived / shared note says so.
 */
const NotesV2LeftCard = ({
    note,
    selected = false,
    variant = "active",
    reminder = null,
    now,
    inlineActions = false,
    result = false,
    onOpen,
    onTogglePin,
    onColor,
    onArchive,
    onRemind,
    onUnarchive,
    onDelete,
}) => {
    const colored = !isDefaultColor(note.color);
    const snippet = result && note.snippet ? note.snippet : null;
    const preview = snippet ? snippet.text : plainText(note.content).slice(0, 160);
    const title = noteTitle(note);
    const labels = noteLabels(note);
    const checklist = note.checklist && note.checklist.total > 0 ? note.checklist : null;
    const stop = (fn) => (e) => {
        e.stopPropagation();
        fn(e);
    };

    const actionButton = (label, icon, handler, extra = "") => (
        <button type="button" className={`nv2-card-btn ${extra}`} aria-label={`${label}: ${title}`} title={label} onClick={stop(handler)}>
            {icon}
        </button>
    );

    return (
        <article
            className={`nv2-card ${colored ? "colored" : ""} ${selected ? "selected" : ""} ${inlineActions ? "inline-actions" : "hover-actions"}`}
            style={colored ? { "--nv2-note": note.color } : undefined}
        >
            <div
                className="nv2-card-main"
                role="button"
                tabIndex={0}
                aria-current={selected ? "true" : undefined}
                onClick={() => onOpen(note)}
                onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpen(note);
                    }
                }}
            >
                <h3 className="nv2-card-title">{result ? <Highlight text={title} ranges={note.titleRanges} /> : title}</h3>
                {preview && (
                    <p className="nv2-card-preview">
                        {snippet ? (
                            <>
                                {snippet.leading && "…"}
                                <Highlight text={snippet.text} ranges={snippet.ranges} />
                                {snippet.trailing && "…"}
                            </>
                        ) : (
                            preview
                        )}
                    </p>
                )}
                {labels.length > 0 && (
                    // inside the card's button: spans, since a button's content is read as plain text
                    <div className="nv2-card-labels">
                        <span className="visually-hidden">Labels: </span>
                        {labels.slice(0, CARD_LABELS).map((label) => (
                            <span key={label.toLowerCase()} className="nv2-card-label" title={label}>
                                {label}
                            </span>
                        ))}
                        {labels.length > CARD_LABELS && (
                            <span className="nv2-card-label more" title={labels.slice(CARD_LABELS).join(", ")}>
                                +{labels.length - CARD_LABELS}
                                <span className="visually-hidden"> more</span>
                            </span>
                        )}
                    </div>
                )}
            </div>

            {/* Tapping the footer's empty space opens the note too; the buttons don't. */}
            <div className="nv2-card-foot" onClick={() => onOpen(note)}>
                <div className="nv2-card-meta">
                    <span className="nv2-card-time" title={note.updatedAt ? `Edited ${fullDate(note.updatedAt)}` : undefined}>
                        {editedLabel(note.updatedAt || note.createdAt, now)}
                    </span>
                    {checklist && (
                        <span
                            className={`nv2-card-check ${checklist.done === checklist.total ? "done" : ""}`}
                            title={`Checklist: ${checklist.done} of ${checklist.total} done`}
                        >
                            <CheckSquare aria-hidden="true" />
                            <span className="visually-hidden">Checklist </span>
                            {checklist.done}/{checklist.total}
                        </span>
                    )}
                    {reminder && (
                        <span className="nv2-card-bell" title={`Reminder: ${reminderWhen(reminder, now)}`}>
                            {isPlace(reminder) ? <GeoAltFill aria-hidden="true" /> : <BellFill aria-hidden="true" />}
                            <span className="visually-hidden">Reminder </span>
                            {reminderShort(reminder, now)}
                        </span>
                    )}
                    {(variant === "shared" || (result && note.shared)) && (
                        <span className="nv2-card-tag">
                            <PeopleFill aria-hidden="true" /> Shared
                        </span>
                    )}
                    {result && note.archived && (
                        <span className="nv2-card-tag">
                            <Archive aria-hidden="true" /> Archived
                        </span>
                    )}
                </div>

                <div className="nv2-card-actions" onClick={(e) => e.stopPropagation()}>
                    {variant === "active" && (
                        <>
                            {actionButton("Remind me", <Bell aria-hidden="true" />, () => onRemind(note))}
                            {actionButton("Colour", <Palette aria-hidden="true" />, (e) => onColor(note, e.currentTarget))}
                            {actionButton("Archive", <Archive aria-hidden="true" />, () => onArchive(note))}
                            {actionButton(
                                note.pinned ? "Unpin" : "Pin",
                                note.pinned ? <PinAngleFill aria-hidden="true" /> : <PinAngle aria-hidden="true" />,
                                () => onTogglePin(note),
                                note.pinned ? "on" : ""
                            )}
                        </>
                    )}
                    {variant === "archived" && (
                        <>
                            {actionButton("Unarchive", <BoxArrowUp aria-hidden="true" />, () => onUnarchive(note))}
                            {actionButton("Delete", <Trash aria-hidden="true" />, () => onDelete(note), "danger")}
                        </>
                    )}
                    {variant === "shared" && actionButton("Remind me", <Bell aria-hidden="true" />, () => onRemind(note))}
                </div>
            </div>
        </article>
    );
};

export default NotesV2LeftCard;
