import React, { useEffect, useRef, useState } from "react";
import axios from "axios";
import { ArrowRepeat, BellFill, Clock, Cursor, GeoAltFill, JournalText, Pencil, Search, Trash, XLg } from "react-bootstrap-icons";
import Sheet from "./Sheet";
import {
    DEFAULT_RADIUS,
    RADIUS_OPTIONS,
    REPEAT_OPTIONS,
    firstOccurrence,
    formatRadius,
    formatRelative,
    formatWhen,
    fromLocalInput,
    isPlace,
    isRepeating,
    quickTimes,
    reminderWhen,
    repeatLabel,
    repeatSummary,
    timeOnly,
    toLocalInput,
} from "./reminderUtils";
import { errorMessage, noteTitle } from "./noteUtils";
import "./reminders.css";

const config = { withCredentials: true };
const PLACE_SEARCH_DELAY = 450;
const MIN_PLACE_QUERY = 2;

const validate = ({ mode, description, when, linked, place }) => {
    const errors = {};
    if (!linked && !description.trim()) errors.description = "Add what to remind you about";
    if (mode === "place") {
        if (!place) errors.place = "Pick a place";
    } else {
        const date = fromLocalInput(when);
        if (!date) errors.when = "Pick a time";
        else if (date.getTime() <= Date.now()) errors.when = "That time has already passed — pick a later one";
    }
    return errors;
};

const geolocationMessage = (err) => {
    if (!err) return "Couldn't get your location.";
    if (err.code === 1) return "Location access is blocked for NoteIt. Allow it in your browser's site settings, or search for the place instead.";
    if (err.code === 3) return "Finding your location took too long. Try again, or search for the place.";
    return "Couldn't get your location. Try again, or search for the place.";
};

/** The phone's position, or a rejection with a readable message. */
const currentPosition = () =>
    new Promise((resolve, reject) => {
        if (!("geolocation" in navigator)) {
            reject(new Error("This browser can't share your location. Search for the place instead."));
            return;
        }
        navigator.geolocation.getCurrentPosition(
            (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
            (err) => reject(new Error(geolocationMessage(err))),
            { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
        );
    });

/**
 * Add or edit a reminder. `note` links a new reminder to a note ("Remind me" on a note: the
 * text is then optional and defaults to the note's title). `reminder` edits an existing one;
 * a fired or completed one gets an empty time so a new one is picked (that re-activates it).
 *
 * Two kinds: at a time (with `repeat`, always sent; on a repeating reminder the time is its next
 * occurrence, and changing it moves the whole series) or at a place (`location`: it rings when
 * NoteIt is opened near it, once or every time). `recentPlaces` are quick picks from other
 * reminders.
 *
 * onSubmit(payload, reminder) does the request and resolves when saved; a rejection's message is shown.
 */
const ReminderSheet = ({ open, onClose, reminder, note, noteReminders = [], recentPlaces = [], onSubmit, onEditOther, onDeleteOther }) => {
    const [mode, setMode] = useState("time");
    const [description, setDescription] = useState("");
    const [when, setWhen] = useState("");
    const [repeat, setRepeat] = useState("none");
    const [chip, setChip] = useState(null);
    const [linked, setLinked] = useState(null);
    const [touched, setTouched] = useState(false);
    const [error, setError] = useState(null);
    const [saving, setSaving] = useState(false);
    const [now, setNow] = useState(() => new Date());
    // place mode
    const [place, setPlace] = useState(null); // { name, lat, lng, address? }
    const [radius, setRadius] = useState(DEFAULT_RADIUS);
    const [every, setEvery] = useState(false);
    const [placeQuery, setPlaceQuery] = useState("");
    const [placeResults, setPlaceResults] = useState([]);
    const [placeBusy, setPlaceBusy] = useState(null); // "search" | "locate"
    const [placeError, setPlaceError] = useState(null);
    const descriptionRef = useRef(null);
    const whenRef = useRef(null);
    const placeInputRef = useRef(null);
    const searchSeq = useRef(0);
    const herePosition = useRef(null); // last fix, biases the place search

    const reminderId = reminder && reminder._id;
    const noteId = note && note._id;

    useEffect(() => {
        if (!open) return undefined;
        setNow(new Date());
        setTouched(false);
        setError(null);
        setSaving(false);
        setPlaceQuery("");
        setPlaceResults([]);
        setPlaceBusy(null);
        setPlaceError(null);
        if (reminder) {
            const atPlace = isPlace(reminder);
            setMode(atPlace ? "place" : "time");
            setDescription(reminder.description || "");
            setWhen(reminder.expired || atPlace ? "" : toLocalInput(reminder.date));
            setRepeat(atPlace ? "none" : reminder.repeat || "none");
            setLinked(reminder.note || null);
            setPlace(atPlace ? { name: reminder.location.name, lat: reminder.location.lat, lng: reminder.location.lng } : null);
            setRadius(atPlace ? reminder.location.radius : DEFAULT_RADIUS);
            setEvery(atPlace ? !!reminder.location.every : false);
        } else {
            setMode("time");
            setDescription("");
            setWhen("");
            setRepeat("none");
            setLinked(note || null);
            setPlace(null);
            setRadius(DEFAULT_RADIUS);
            setEvery(false);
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

    // Place search, a moment after typing stops. Only the latest answer is shown.
    useEffect(() => {
        if (!open || mode !== "place") return undefined;
        const q = placeQuery.trim();
        if (q.length < MIN_PLACE_QUERY) {
            setPlaceResults([]);
            setPlaceBusy((b) => (b === "search" ? null : b));
            return undefined;
        }
        const seq = ++searchSeq.current;
        setPlaceBusy("search");
        setPlaceError(null);
        const timer = setTimeout(async () => {
            try {
                const params = { q };
                if (herePosition.current) {
                    params.lat = herePosition.current.lat;
                    params.lng = herePosition.current.lng;
                }
                const { data } = await axios.get("/api/remainders/places", { ...config, params });
                if (seq !== searchSeq.current) return;
                setPlaceResults(Array.isArray(data.places) ? data.places : []);
                setPlaceBusy(null);
            } catch (e) {
                if (seq !== searchSeq.current) return;
                setPlaceResults([]);
                setPlaceBusy(null);
                setPlaceError(errorMessage(e, "Couldn't search for places right now."));
            }
        }, PLACE_SEARCH_DELAY);
        return () => clearTimeout(timer);
    }, [open, mode, placeQuery]);

    const errors = validate({ mode, description, when, linked, place });
    const shown = touched ? errors : {};
    const chosen = fromLocalInput(when);
    const options = quickTimes(now);
    const isEdit = !!reminder;

    const pick = (option) => {
        setChip(option.id);
        setWhen(toLocalInput(option.date));
    };

    const choosePlace = (p) => {
        setPlace({ name: p.name, lat: p.lat, lng: p.lng, address: p.address || "" });
        if (p.radius) setRadius(p.radius);
        setPlaceQuery("");
        setPlaceResults([]);
        setPlaceError(null);
    };

    const useHere = async () => {
        setPlaceBusy("locate");
        setPlaceError(null);
        try {
            const pos = await currentPosition();
            herePosition.current = pos;
            let named = null;
            try {
                const { data } = await axios.get("/api/remainders/places", { ...config, params: { lat: pos.lat, lng: pos.lng } });
                named = Array.isArray(data.places) && data.places[0] ? data.places[0] : null;
            } catch (e) {
                // no name for it — the reminder still works, the user can rename it
            }
            choosePlace({ name: (named && named.name) || "My current location", address: named ? named.address : "", lat: pos.lat, lng: pos.lng });
            if (pos.accuracy > 100) setPlaceError(`Your position is only accurate to about ${Math.round(pos.accuracy)} m — a larger radius may ring more reliably.`);
        } catch (e) {
            setPlaceError(e.message);
        } finally {
            setPlaceBusy(null);
        }
    };

    const save = async () => {
        setTouched(true);
        setError(null);
        if (Object.keys(errors).length) {
            if (errors.description && descriptionRef.current) descriptionRef.current.focus();
            else if (errors.place && placeInputRef.current) placeInputRef.current.focus();
            return;
        }
        const payload = { description: description.trim() };
        if (mode === "place") {
            payload.location = { name: place.name, lat: place.lat, lng: place.lng, radius, every };
        } else {
            // "In 1 hour" means an hour from saving, not from when the chip was tapped.
            const date = chip === "hour" ? options.find((o) => o.id === "hour").date : chosen;
            payload.date = date.toISOString();
            payload.repeat = repeat;
            if (isEdit && isPlace(reminder)) payload.location = null; // back to a timed reminder
        }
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
    const canLocate = typeof navigator !== "undefined" && "geolocation" in navigator;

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
                                    {isPlace(r) ? <GeoAltFill className="nv2-existing-icon" aria-hidden="true" /> : <BellFill className="nv2-existing-icon" aria-hidden="true" />}
                                    <span className="nv2-existing-text">
                                        <strong>
                                            {reminderWhen(r, now)}
                                            {isRepeating(r) && (
                                                <em className="nv2-existing-repeat">
                                                    <ArrowRepeat aria-hidden="true" /> {repeatLabel(r.repeat)}
                                                </em>
                                            )}
                                        </strong>
                                        {r.description && r.description !== (linked && linked.title) && <span>{r.description}</span>}
                                    </span>
                                    <button type="button" className="nv2-icon-btn" onClick={() => onEditOther(r)} aria-label={`Edit reminder for ${reminderWhen(r, now)}`} title="Edit">
                                        <Pencil aria-hidden="true" />
                                    </button>
                                    <button type="button" className="nv2-icon-btn danger" onClick={() => onDeleteOther(r)} aria-label={`Delete reminder for ${reminderWhen(r, now)}`} title="Delete">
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

                <div className="nv2-seg nv2-rem-mode" role="tablist" aria-label="Remind me at a time or at a place">
                    <button type="button" role="tab" aria-selected={mode === "time"} className={`nv2-seg-btn ${mode === "time" ? "active" : ""}`} onClick={() => setMode("time")}>
                        <Clock aria-hidden="true" /> At a time
                    </button>
                    <button type="button" role="tab" aria-selected={mode === "place"} className={`nv2-seg-btn ${mode === "place" ? "active" : ""}`} onClick={() => setMode("place")}>
                        <GeoAltFill aria-hidden="true" /> At a place
                    </button>
                </div>

                {mode === "time" ? (
                    <>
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
                                            : " "}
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
                    </>
                ) : (
                    <>
                        <fieldset>
                            <legend className="nv2-sheet-label">Where</legend>
                            {place ? (
                                <div className="nv2-place-picked">
                                    <GeoAltFill aria-hidden="true" className="nv2-place-pin" />
                                    <div className="nv2-place-text">
                                        <input
                                            className="nv2-place-name"
                                            type="text"
                                            aria-label="Place name"
                                            maxLength={120}
                                            value={place.name}
                                            onChange={(e) => setPlace((p) => ({ ...p, name: e.target.value }))}
                                        />
                                        {place.address && <span className="nv2-place-address">{place.address}</span>}
                                    </div>
                                    <button type="button" className="nv2-linked-x" onClick={() => setPlace(null)} aria-label="Choose another place" title="Choose another place">
                                        <XLg aria-hidden="true" />
                                    </button>
                                </div>
                            ) : (
                                <>
                                    {canLocate && (
                                        <button type="button" className="nv2-btn nv2-place-here" onClick={useHere} disabled={placeBusy === "locate"}>
                                            <Cursor aria-hidden="true" /> {placeBusy === "locate" ? "Finding you…" : "Use my current location"}
                                        </button>
                                    )}
                                    <div className="nv2-place-search">
                                        <Search className="nv2-place-search-icon" aria-hidden="true" />
                                        <input
                                            ref={placeInputRef}
                                            className={`nv2-sheet-input ${shown.place ? "invalid" : ""}`}
                                            type="search"
                                            enterKeyHint="search"
                                            autoComplete="off"
                                            placeholder="Search a place or address"
                                            aria-label="Search a place or address"
                                            aria-invalid={!!shown.place}
                                            value={placeQuery}
                                            onChange={(e) => setPlaceQuery(e.target.value)}
                                        />
                                    </div>
                                    {placeBusy === "search" && <p className="nv2-when-hint">Searching…</p>}
                                    {placeResults.length > 0 && (
                                        <ul className="nv2-place-results" aria-label="Places found">
                                            {placeResults.map((p) => (
                                                <li key={`${p.lat},${p.lng}`}>
                                                    <button type="button" className="nv2-place-result" onClick={() => choosePlace(p)}>
                                                        <GeoAltFill aria-hidden="true" />
                                                        <span>
                                                            <strong>{p.name}</strong>
                                                            {p.address && <small>{p.address}</small>}
                                                        </span>
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                    {placeBusy !== "search" && placeQuery.trim().length >= MIN_PLACE_QUERY && !placeResults.length && !placeError && (
                                        <p className="nv2-when-hint">No places found. Try the name of a shop, a street or an area.</p>
                                    )}
                                    {placeResults.length > 0 && (
                                        <p className="nv2-place-credit">
                                            Places from{" "}
                                            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
                                                OpenStreetMap
                                            </a>
                                        </p>
                                    )}
                                    {recentPlaces.length > 0 && (
                                        <div className="nv2-place-recent">
                                            <span className="nv2-sheet-sublabel">Recent places</span>
                                            <div className="nv2-chips nv2-place-chips">
                                                {recentPlaces.map((p) => (
                                                    <button key={`${p.name}-${p.lat}`} type="button" className="nv2-chip" onClick={() => choosePlace(p)} title={p.name}>
                                                        <GeoAltFill aria-hidden="true" /> {p.name}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </>
                            )}
                            {placeError && (
                                <p className="nv2-when-hint bad" role="alert">
                                    {placeError}
                                </p>
                            )}
                            {shown.place && !placeError && (
                                <p className="nv2-field-error" role="alert">
                                    {shown.place}
                                </p>
                            )}
                        </fieldset>

                        <fieldset>
                            <legend className="nv2-sheet-label">Within</legend>
                            <div className="nv2-repeat-chips nv2-radius-chips">
                                {RADIUS_OPTIONS.map((o) => (
                                    <label key={o.metres} className="nv2-repeat-chip">
                                        <input type="radio" name="nv2-reminder-radius" value={o.metres} checked={radius === o.metres} onChange={() => setRadius(o.metres)} />
                                        <span>{o.label}</span>
                                    </label>
                                ))}
                            </div>
                        </fieldset>

                        <fieldset>
                            <legend className="nv2-sheet-label">Remind me</legend>
                            <div className="nv2-repeat-chips nv2-every-chips">
                                <label className="nv2-repeat-chip">
                                    <input type="radio" name="nv2-reminder-every" checked={!every} onChange={() => setEvery(false)} />
                                    <span>Once</span>
                                </label>
                                <label className="nv2-repeat-chip">
                                    <input type="radio" name="nv2-reminder-every" checked={every} onChange={() => setEvery(true)} />
                                    <span>Every time I arrive</span>
                                </label>
                            </div>
                            <p className="nv2-when-hint" aria-live="polite">
                                <GeoAltFill aria-hidden="true" />
                                {place
                                    ? `Rings when NoteIt is open within ${formatRadius(radius)} of ${place.name}${every ? ", every time" : ""}.`
                                    : "Rings when NoteIt is open near the place."}
                            </p>
                            <p className="nv2-place-note">
                                Web apps can't watch your location in the background: NoteIt checks where you are while it's open
                                and when you come back to it. Your position stays on the phone until you're there.
                            </p>
                        </fieldset>
                    </>
                )}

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
