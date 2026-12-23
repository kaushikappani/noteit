import React, { useState } from "react";
import { answerQuestion } from "./agentsApi";
import { useBusy } from "./hubUi";
import { errorMessage } from "../notesv2/noteUtils";

const timeLeft = (at) => {
    const min = Math.max(1, Math.round((new Date(at) - Date.now()) / 60000));
    return min < 60 ? `${min} min left` : min < 48 * 60 ? `${Math.round(min / 60)} h left` : `${Math.round(min / 1440)} days left`;
};

/** An agent's open question with its answers to tap, and a box to type one. */
const QuestionCard = ({ question: q, onAnswered, onError, highlight }) => {
    const [typing, setTyping] = useState(!q.options.length);
    const [text, setText] = useState("");
    const [busy, run] = useBusy();

    const send = (answer) =>
        run(async () => {
            try {
                await answerQuestion(q._id, answer);
                onAnswered(q);
            } catch (e) {
                onError(errorMessage(e, "Couldn't send your answer."), e);
            }
        });

    return (
        <div className="hub-card ask hub-in-sheet" id={`q-${q._id}`} style={highlight ? { boxShadow: "0 0 0 2px #fbc54a" } : undefined}>
            <p className="hub-meta" style={{ margin: "0 0 6px" }}>
                {q.agent}
                {q.task && q.task.title ? ` · ${q.task.title}` : ""} · {timeLeft(q.expiresAt)}
            </p>
            <p className="hub-text">{q.question}</p>
            {q.options.length > 0 && (
                <div className="hub-btns">
                    {q.options.map((o, i) => (
                        <button key={o} type="button" className="hub-btn" disabled={busy} onClick={() => send({ option: i })}>{o}</button>
                    ))}
                    {!typing && <button type="button" className="hub-btn" disabled={busy} onClick={() => setTyping(true)}>Type a reply</button>}
                </div>
            )}
            {typing && (
                <form
                    style={{ marginTop: 12 }}
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (text.trim()) send({ text });
                    }}
                >
                    <textarea className="hub-input" style={{ minHeight: 72 }} value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} placeholder="Your answer" aria-label={`Answer ${q.agent}`} />
                    <div className="hub-btns">
                        <button type="submit" className="hub-btn primary" disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send answer"}</button>
                    </div>
                </form>
            )}
        </div>
    );
};

export default QuestionCard;
