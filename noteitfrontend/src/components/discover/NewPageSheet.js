import React, { useEffect, useState } from "react";
import Sheet from "../notesv2/Sheet";
import ConnectHelp from "./ConnectHelp";
import { useBusy } from "../agents/hubUi";
import { addTask, writeDiscoverPage } from "../agents/agentsApi";
import { errorMessage } from "../notesv2/noteUtils";

/** Ask for another page: from NoteIt's own AI now, or from a connected one when it next looks. */
const NewPageSheet = ({ open, onClose, ownLeft, writing, onWriting, onAsked }) => {
    const [about, setAbout] = useState("");
    const [error, setError] = useState(null);
    const [busy, run] = useBusy();
    useEffect(() => {
        if (!open) return;
        setAbout("");
        setError(null);
    }, [open]);

    const go = (fn) =>
        run(async () => {
            setError(null);
            try {
                await fn(about.trim());
            } catch (e) {
                setError(errorMessage(e, "That didn't work. Try again."));
            }
        });
    const writeNow = () => go(async (topic) => {
        await writeDiscoverPage(topic);
        onWriting();
    });
    const leaveTask = () => go(async (topic) => {
        await addTask({
            title: topic ? `Write a Discover page about ${topic}` : "Write my Discover page",
            details: "Read get_discover_brief first, then find current stories and use publish_discover_page.",
        });
        onAsked();
    });

    return (
        <Sheet open={open} onClose={onClose} busy={busy} title="A new page">
            <div className="hub-in-sheet dsc-new-page">
                <div className="hub-field">
                    <label htmlFor="dsc-about">About something special? (optional)</label>
                    <input id="dsc-about" className="hub-input" value={about} maxLength={120} onChange={(e) => setAbout(e.target.value)} placeholder="Night trains in Europe" autoComplete="off" />
                </div>
                {error && <p className="hub-field-error" role="alert">{error}</p>}
                {ownLeft !== null && (
                    <button type="button" className="hub-card" disabled={busy || writing || !ownLeft} onClick={writeNow}>
                        <span className="hub-card-title">NoteIt’s AI writes it now</span>
                        <span className="hub-meta">{writing ? "It is writing one already." : ownLeft ? `Takes about a minute · ${ownLeft} ${ownLeft === 1 ? "try" : "tries"} left today` : "Today’s tries are used up. It can write again tomorrow."}</span>
                    </button>
                )}
                <button type="button" className="hub-card" disabled={busy} onClick={leaveTask}>
                    <span className="hub-card-title">Leave it for a connected AI</span>
                    <span className="hub-meta">Goes on the Agent Desk. Then tell your AI app “do my NoteIt tasks”.</span>
                </button>
                <details className="dsc-help">
                    <summary>Have Muse or another AI write it every morning</summary>
                    <ConnectHelp />
                </details>
            </div>
        </Sheet>
    );
};

export default NewPageSheet;
