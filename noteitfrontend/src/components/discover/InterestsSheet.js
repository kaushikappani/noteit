import React, { useEffect, useRef, useState } from "react";
import { Plus, X } from "react-bootstrap-icons";
import Sheet from "../notesv2/Sheet";
import { Switch } from "../agents/hubUi";
import { saveDiscoverSettings } from "../agents/agentsApi";
import { errorMessage } from "../notesv2/noteUtils";

const STARTERS = ["Technology", "India", "Business", "Science", "Cricket", "Films", "Health", "Travel", "Food", "Personal finance", "Electric cars", "Books"];
const has = (list, topic) => list.some((t) => t.toLowerCase() === topic.toLowerCase());

const TopicList = ({ id, label, hint, placeholder, topics, onChange }) => {
    const [text, setText] = useState("");
    const add = (e) => {
        e.preventDefault();
        const added = text.split(",").map((t) => t.trim()).filter((t, i, all) => t && !has(topics, t) && !has(all.slice(0, i), t));
        setText("");
        if (added.length) onChange([...topics, ...added]);
    };
    return (
        <form className="hub-field" onSubmit={add}>
            <label htmlFor={id}>{label}</label>
            <div className="dsc-add">
                <input id={id} className="hub-input" value={text} maxLength={120} onChange={(e) => setText(e.target.value)} placeholder={placeholder} autoComplete="off" enterKeyHint="done" />
                <button type="submit" className="hub-btn" disabled={!text.trim()}>Add</button>
            </div>
            {hint && !topics.length && <p className="hub-hint">{hint}</p>}
            {topics.length > 0 && (
                <div className="hub-chips dsc-topics">
                    {topics.map((t) => (
                        <button key={t} type="button" className="hub-chip" aria-label={`Remove ${t}`} onClick={() => onChange(topics.filter((x) => x !== t))}>
                            {t} <X aria-hidden="true" />
                        </button>
                    ))}
                </div>
            )}
        </form>
    );
};

/** What the user wants on their page. Every change is saved at once. */
const InterestsSheet = ({ open, onClose, settings, noticed, ownAi, onSaved }) => {
    const [form, setForm] = useState(settings);
    const [error, setError] = useState(null);
    const saving = useRef(Promise.resolve());
    useEffect(() => {
        if (!open) return;
        setForm(settings);
        setError(null);
        // filled once per opening
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const change = (patch) => {
        const next = { ...form, ...patch };
        setForm(next);
        setError(null);
        // One after the other: the last change is also the last to arrive.
        saving.current = saving.current.then(() => saveDiscoverSettings(patch)).then(
            (d) => onSaved(d.settings),
            (e) => setError(errorMessage(e, "Couldn't save that. Try again."))
        );
    };
    const offered = (list) => list.filter((t) => !has(form.interests, t) && !has(form.leaveOut, t));
    const learned = offered(noticed);
    const starters = form.interests.length < 3 ? offered(STARTERS) : [];
    const like = (t) => change({ interests: [...form.interests, t] });
    const Offer = ({ title, topics }) => (
        <div className="hub-field">
            <p className="hub-label">{title}</p>
            <div className="hub-chips">
                {topics.map((t) => <button key={t} type="button" className="hub-chip offer" onClick={() => like(t)}><Plus aria-hidden="true" /> {t}</button>)}
            </div>
        </div>
    );

    return (
        <Sheet
            open={open}
            onClose={onClose}
            title="What you like"
            subtitle="The AI goes by this, and by what you open or skip."
            footer={<button type="button" className="nv2-sheet-btn primary" onClick={onClose}>Done</button>}
        >
            <div className="hub-in-sheet">
                {error && <p className="hub-field-error" role="alert">{error}</p>}
                <TopicList id="dsc-like" label="Bring me" placeholder="Anything: Formula 1, gardening…" topics={form.interests} onChange={(interests) => change({ interests })} />
                {learned.length > 0 && <Offer title="Noticed from what you open" topics={learned} />}
                {starters.length > 0 && <Offer title="Some ideas" topics={starters} />}
                <TopicList id="dsc-avoid" label="Leave out" placeholder="Politics, celebrity news…" hint="Stories about these never reach your page." topics={form.leaveOut} onChange={(leaveOut) => change({ leaveOut })} />
                {ownAi && (
                    <div className="hub-field">
                        <div className="hub-row">
                            <div className="hub-grow">
                                <p className="hub-card-title">A page every morning</p>
                                <p className="hub-hint" style={{ marginTop: 2 }}>NoteIt’s AI writes it, unless a connected AI already has. It pauses if you don’t open Discover for a week.</p>
                            </div>
                            <Switch on={form.morning} label="A page every morning" onChange={(morning) => change({ morning })} />
                        </div>
                    </div>
                )}
            </div>
        </Sheet>
    );
};

export default InterestsSheet;
