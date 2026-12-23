import React, { useEffect, useState } from "react";
import Sheet from "../notesv2/Sheet";
import { addTask, editTask } from "./agentsApi";
import { useBusy } from "./hubUi";
import { errorMessage } from "../notesv2/noteUtils";

/**
 * Give agents something to do. `task`: the waiting task to edit, or null. `preset` fills a new one:
 * { title, details, note: { _id, title } } — the note editor sends its note along this way.
 */
const TaskSheet = ({ open, task = null, preset = null, onClose, onSaved }) => {
    const [form, setForm] = useState({ title: "", details: "", project: "" });
    const [error, setError] = useState(null);
    const [busy, run] = useBusy();

    useEffect(() => {
        if (!open) return;
        const from = task || preset || {};
        setForm({ title: from.title || "", details: from.details || "", project: from.project || "" });
        setError(null);
        // filled once per opening
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const note = task ? task.note : preset && preset.note;
    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
    const save = (e) => {
        e.preventDefault();
        if (!form.title.trim()) {
            setError("Say what should be done.");
            return;
        }
        run(async () => {
            try {
                const data = task ? await editTask(task._id, form) : await addTask({ ...form, note: note ? note._id : undefined });
                onSaved(data.task);
            } catch (err) {
                setError(errorMessage(err, "Couldn't save the task."));
            }
        });
    };

    return (
        <Sheet
            open={open}
            onClose={onClose}
            busy={busy}
            title={task ? "Edit task" : "New task for an agent"}
            subtitle={task ? undefined : "An agent picks it up when you tell it “do my NoteIt tasks”."}
            footer={
                <>
                    <button type="button" className="nv2-sheet-btn" onClick={onClose} disabled={busy}>Cancel</button>
                    <button type="submit" form="hub-task" className="nv2-sheet-btn primary" disabled={busy}>{busy ? "Saving…" : task ? "Save" : "Add task"}</button>
                </>
            }
        >
            <form id="hub-task" className="hub-in-sheet" onSubmit={save}>
                <div className="hub-field">
                    <label htmlFor="hub-task-title">What should be done?</label>
                    <input id="hub-task-title" className="hub-input" value={form.title} maxLength={200} onChange={set("title")} placeholder="Fix the login bug" autoComplete="off" />
                </div>
                <div className="hub-field">
                    <label htmlFor="hub-task-details">Details (optional)</label>
                    <textarea id="hub-task-details" className="hub-input" rows={4} value={form.details} maxLength={8000} onChange={set("details")} placeholder="Anything the agent needs to know" />
                </div>
                <div className="hub-field">
                    <label htmlFor="hub-task-project">Project (optional)</label>
                    <input id="hub-task-project" className="hub-input" value={form.project} maxLength={60} onChange={set("project")} placeholder="noteit" autoComplete="off" autoCapitalize="none" />
                </div>
                {note && <p className="hub-hint">📝 The agent can open the note “{note.title || "Untitled"}”.</p>}
                {error && <p className="hub-field-error" role="alert">{error}</p>}
            </form>
        </Sheet>
    );
};

export default TaskSheet;
