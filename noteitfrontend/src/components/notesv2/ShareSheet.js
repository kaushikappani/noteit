import React, { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import Sheet from "./Sheet";
import { errorMessage, noteTitle } from "./noteUtils";

const config = { withCredentials: true };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Share a note with another NoteIt user (read-only for them) and manage who has access. */
const ShareSheet = ({ open, onClose, note, onToast }) => {
    const [people, setPeople] = useState([]);
    const [listState, setListState] = useState({ loading: false, error: null });
    const [email, setEmail] = useState("");
    const [touched, setTouched] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [removing, setRemoving] = useState(null);
    const inputRef = useRef(null);
    const noteId = note && note._id;

    const loadPeople = useCallback(async () => {
        if (!noteId) return;
        setListState({ loading: true, error: null });
        try {
            const { data } = await axios.get(`/api/users/${noteId}/access/users`, config);
            setPeople(Array.isArray(data) ? data : []);
            setListState({ loading: false, error: null });
        } catch (e) {
            setListState({ loading: false, error: errorMessage(e, "Couldn't load who has access.") });
        }
    }, [noteId]);

    useEffect(() => {
        if (!open) return undefined;
        setEmail("");
        setTouched(false);
        setError(null);
        setPeople([]);
        loadPeople();
        const t = setTimeout(() => inputRef.current && inputRef.current.focus(), 80);
        return () => clearTimeout(t);
    }, [open, loadPeople]);

    const invalid = !EMAIL.test(email.trim());

    const share = async () => {
        setTouched(true);
        setError(null);
        if (invalid) {
            inputRef.current && inputRef.current.focus();
            return;
        }
        setBusy(true);
        try {
            const address = email.trim();
            const { data } = await axios.post(`/api/notes/share/${noteId}/${encodeURIComponent(address)}`, {}, config);
            setEmail("");
            setTouched(false);
            onToast({ message: (data && data.message) || `Shared with ${address}` });
            loadPeople();
        } catch (e) {
            const status = e.response && e.response.status;
            setError(status === 404 ? "No NoteIt account uses that email." : errorMessage(e, "Couldn't share the note."));
        } finally {
            setBusy(false);
        }
    };

    const revoke = async (person) => {
        setRemoving(person.email);
        setError(null);
        try {
            const { data } = await axios.put(`/api/users/${noteId}/revoke/${encodeURIComponent(person.email)}`, {}, config);
            setPeople((list) => list.filter((p) => p.email !== person.email));
            onToast({ message: (data && data.message) || `Removed ${person.email}` });
        } catch (e) {
            setError(errorMessage(e, "Couldn't remove access."));
        } finally {
            setRemoving(null);
        }
    };

    return (
        <Sheet open={open} onClose={onClose} busy={busy} title="Share note" subtitle={noteTitle(note)} initialFocusRef={inputRef}>
            <form
                noValidate
                onSubmit={(e) => {
                    e.preventDefault();
                    share();
                }}
            >
                <fieldset>
                    <label className="nv2-sheet-label" htmlFor="nv2-share-email">
                        Add people
                    </label>
                    <div className="nv2-share-row">
                        <input
                            id="nv2-share-email"
                            ref={inputRef}
                            className={`nv2-sheet-input ${touched && invalid ? "invalid" : ""}`}
                            type="email"
                            inputMode="email"
                            autoComplete="email"
                            autoCapitalize="none"
                            enterKeyHint="send"
                            placeholder="name@example.com"
                            value={email}
                            aria-invalid={touched && invalid}
                            onChange={(e) => setEmail(e.target.value)}
                        />
                        <button type="submit" className="nv2-sheet-btn primary nv2-share-btn" disabled={busy}>
                            {busy ? "Sharing…" : "Share"}
                        </button>
                    </div>
                    {touched && invalid && <p className="nv2-field-error">Enter an email address</p>}
                    <p className="nv2-sheet-hint">They'll see it under “Shared with me” and can read it, not edit it.</p>
                </fieldset>
                {error && (
                    <p className="nv2-sheet-error" role="alert">
                        {error}
                    </p>
                )}
            </form>

            <div className="nv2-share-people">
                <p className="nv2-sheet-label">People with access</p>
                {listState.loading && !people.length ? (
                    <p className="nv2-muted-line">Loading…</p>
                ) : listState.error ? (
                    <div className="nv2-sheet-error" role="alert">
                        {listState.error}{" "}
                        <button type="button" className="nv2-link-btn" onClick={loadPeople}>
                            Retry
                        </button>
                    </div>
                ) : people.length ? (
                    <ul>
                        {people.map((p) => (
                            <li key={p.email}>
                                <span className="nv2-avatar" aria-hidden="true">
                                    {(p.name || p.email || "?").trim().charAt(0).toUpperCase()}
                                </span>
                                <span className="nv2-person">
                                    <strong>{p.name || p.email}</strong>
                                    {p.name && <span>{p.email}</span>}
                                </span>
                                <button
                                    type="button"
                                    className="nv2-sheet-btn small"
                                    disabled={removing === p.email}
                                    onClick={() => revoke(p)}
                                    aria-label={`Remove access for ${p.email}`}
                                >
                                    {removing === p.email ? "Removing…" : "Remove"}
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="nv2-muted-line">Only you can see this note.</p>
                )}
            </div>
        </Sheet>
    );
};

export default ShareSheet;
