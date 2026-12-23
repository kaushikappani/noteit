import React, { useEffect, useState } from "react";
import Sheet from "../notesv2/Sheet";
import { addMemory, editMemory } from "./agentsApi";
import { useBusy } from "./hubUi";
import { errorMessage } from "../notesv2/noteUtils";

/** Add or edit a memory. `preset` ({ text }) fills a new one. onDelete shows only when editing. */
const MemorySheet = ({ open, memory = null, preset = null, projects = [], onClose, onSaved, onDelete }) => {
    const [text, setText] = useState("");
    const [project, setProject] = useState("");
    const [error, setError] = useState(null);
    const [busy, run] = useBusy();

    useEffect(() => {
        if (!open) return;
        const from = memory || preset || {};
        setText((from.text || "").slice(0, 2000));
        setProject(from.project || "General");
        setError(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const save = (e) => {
        e.preventDefault();
        run(async () => {
            try {
                const body = { text, project: project.trim() || "General" };
                const data = memory ? await editMemory(memory._id, body) : await addMemory(body);
                onSaved(data.memory);
            } catch (err) {
                setError(errorMessage(err, "Couldn't save this."));
            }
        });
    };

    return (
        <Sheet
            open={open}
            onClose={onClose}
            busy={busy}
            title={memory ? "Edit memory" : "Remember this"}
            subtitle="Every agent you connect can read this."
            footer={
                <>
                    {memory && onDelete ? (
                        <button type="button" className="nv2-sheet-btn danger" onClick={() => onDelete(memory)} disabled={busy}>Delete</button>
                    ) : (
                        <button type="button" className="nv2-sheet-btn" onClick={onClose} disabled={busy}>Cancel</button>
                    )}
                    <button type="submit" form="hub-memory" className="nv2-sheet-btn primary" disabled={busy || !text.trim()}>{busy ? "Saving…" : "Save"}</button>
                </>
            }
        >
            <form id="hub-memory" className="hub-in-sheet" onSubmit={save}>
                <div className="hub-field">
                    <label htmlFor="hub-mem-text">What should agents remember?</label>
                    <textarea id="hub-mem-text" className="hub-input" rows={4} value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} placeholder="I prefer plain commit messages" />
                    <p className="hub-hint">Leave out passwords, keys and card numbers.</p>
                </div>
                <div className="hub-field">
                    <label htmlFor="hub-mem-project">Project</label>
                    <input id="hub-mem-project" className="hub-input" value={project} maxLength={60} onChange={(e) => setProject(e.target.value)} autoComplete="off" autoCapitalize="none" />
                </div>
                {projects.length > 0 && (
                    <div className="hub-chips" role="group" aria-label="Projects you use">
                        {projects.slice(0, 8).map((p) => (
                            <button key={p} type="button" className="hub-chip" aria-pressed={p === project} onClick={() => setProject(p)}>{p}</button>
                        ))}
                    </div>
                )}
                {error && <p className="hub-field-error" role="alert">{error}</p>}
            </form>
        </Sheet>
    );
};

export default MemorySheet;
