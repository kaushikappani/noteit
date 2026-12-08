import React, { useEffect, useState } from "react";
import axios from "axios";
import Sheet from "./Sheet";
import { errorMessage, plainText, sanitizeHtml } from "./noteUtils";

const config = { withCredentials: true };
const SLOTS = [
    { id: "h1", label: "1 save ago" },
    { id: "h2", label: "2 saves ago" },
    { id: "h3", label: "3 saves ago" },
];

/**
 * The server keeps the last three versions of a note (h1–h3). Shows the ones that differ from
 * the current text and from each other, and restores one into the editor (which then autosaves).
 */
const HistorySheet = ({ open, onClose, noteId, currentContent, onRestore, readOnly = false }) => {
    const [state, setState] = useState({ loading: false, error: null, versions: [] });
    const [selected, setSelected] = useState(null);

    useEffect(() => {
        if (!open || !noteId) return undefined;
        let cancelled = false;
        setState({ loading: true, error: null, versions: [] });
        setSelected(null);
        Promise.all(SLOTS.map((s) => axios.get(`/api/notes/${noteId}/${s.id}`, config).then(({ data }) => (data && data.note ? data.note.content : ""))))
            .then((contents) => {
                if (cancelled) return;
                const seen = new Set([plainText(currentContent), ""]);
                const seenHtml = new Set([currentContent || ""]);
                const versions = [];
                contents.forEach((html, i) => {
                    const text = plainText(html);
                    if (!html || seenHtml.has(html) || seen.has(text)) return;
                    seen.add(text);
                    seenHtml.add(html);
                    versions.push({ ...SLOTS[i], content: html });
                });
                setState({ loading: false, error: null, versions });
                setSelected(versions.length ? versions[0].id : null);
            })
            .catch((e) => {
                if (!cancelled) setState({ loading: false, error: errorMessage(e, "Couldn't load the history."), versions: [] });
            });
        return () => {
            cancelled = true;
        };
        // currentContent is read once per opening on purpose
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, noteId]);

    const version = state.versions.find((v) => v.id === selected);

    return (
        <Sheet
            open={open}
            onClose={onClose}
            title="Version history"
            subtitle="NoteIt keeps the last three saved versions."
            className="nv2-history-sheet"
            footer={
                <>
                    <button type="button" className="nv2-sheet-btn" onClick={onClose}>
                        Close
                    </button>
                    {!readOnly && (
                        <button
                            type="button"
                            className="nv2-sheet-btn primary"
                            disabled={!version}
                            onClick={() => {
                                onRestore(version.content);
                                onClose();
                            }}
                        >
                            Restore this version
                        </button>
                    )}
                </>
            }
        >
            {state.loading ? (
                <p className="nv2-muted-line">Loading versions…</p>
            ) : state.error ? (
                <p className="nv2-sheet-error" role="alert">
                    {state.error}
                </p>
            ) : !state.versions.length ? (
                <p className="nv2-muted-line">No earlier versions yet — they appear here as you edit the note.</p>
            ) : (
                <>
                    <div className="nv2-seg nv2-seg-sm" role="tablist" aria-label="Versions">
                        {state.versions.map((v) => (
                            <button
                                key={v.id}
                                type="button"
                                role="tab"
                                aria-selected={selected === v.id}
                                className={`nv2-seg-btn ${selected === v.id ? "active" : ""}`}
                                onClick={() => setSelected(v.id)}
                            >
                                {v.label}
                            </button>
                        ))}
                    </div>
                    {version && (
                        <div
                            className="nv2-history-preview nv2-prose"
                            role="tabpanel"
                            // sanitised: parsed inertly, scripts/handlers/javascript: URLs removed
                            dangerouslySetInnerHTML={{ __html: sanitizeHtml(version.content) }}
                        />
                    )}
                </>
            )}
        </Sheet>
    );
};

export default HistorySheet;
