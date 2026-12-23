import React from "react";
import { useHistory } from "react-router-dom";
import { BoxArrowUpRight, HandThumbsDown, HandThumbsDownFill, HandThumbsUp, HandThumbsUpFill, JournalCheck, JournalPlus, JournalText } from "react-bootstrap-icons";
import Sheet from "../notesv2/Sheet";
import { Picture } from "./StoryCard";
import { safeLink, tintOf } from "./discoverUtils";

/** A story opened: all of it, where it comes from, and what the user thinks of it. */
const StorySheet = ({ story, by, open, busy, onClose, onRate, onSave }) => {
    const history = useHistory();
    if (!story) return null;
    const link = story.source && safeLink(story.source.url);
    const site = link && new URL(link).hostname.replace(/^www\./, ""); // where the link really goes, whatever the AI calls it
    const text = (story.body || "").split(/\n+/).filter(Boolean);
    const openNote = (id) => history.push(`/notesv2?note=${id}`);
    const rate = (value) => onRate(story, story.feedback === value ? null : value);
    return (
        <Sheet
            open={open}
            onClose={onClose}
            title={story.type === "quote" ? `“${story.title}”` : story.title}
            className="dsc-sheet"
            footer={
                <div className="hub-in-sheet dsc-rate" role="group" aria-label="What do you think of it?">
                    <button type="button" className="hub-btn" aria-pressed={story.feedback === "more"} onClick={() => rate("more")}>
                        {story.feedback === "more" ? <HandThumbsUpFill aria-hidden="true" /> : <HandThumbsUp aria-hidden="true" />} More like this
                    </button>
                    <button type="button" className="hub-btn" aria-pressed={story.feedback === "less"} onClick={() => rate("less")}>
                        {story.feedback === "less" ? <HandThumbsDownFill aria-hidden="true" /> : <HandThumbsDown aria-hidden="true" />} Less like this
                    </button>
                </div>
            }
        >
            <article className="hub-in-sheet dsc-story" style={{ "--tint": tintOf(story.topic) }}>
                {story.image && <Picture key={story._id} src={story.image} className="dsc-pic" />}
                {story.type === "number" && <p className="dsc-value">{story.value}</p>}
                {story.by && <p className="dsc-by">{story.by}</p>}
                {story.summary && <p className="dsc-lead">{story.summary}</p>}
                {text.map((p, i) => <p key={i}>{p}</p>)}
                <p className="hub-hint">
                    {story.topic}
                    {story.why ? ` · Why it’s here: ${story.why}` : ""}
                    {story.type === "idea" ? ` · An idea from ${by}` : text.length ? ` · Written by ${by}` : ""}
                </p>
                <div className="hub-btns">
                    {link && (
                        <a className="hub-btn primary" href={link} target="_blank" rel="noopener noreferrer">
                            Read it at {site} <BoxArrowUpRight aria-hidden="true" />
                        </a>
                    )}
                    {story.note && (
                        <button type="button" className="hub-btn primary" onClick={() => openNote(story.note)}><JournalText aria-hidden="true" /> Open your note</button>
                    )}
                    {story.savedNote ? (
                        <button type="button" className="hub-btn" onClick={() => openNote(story.savedNote)}><JournalCheck aria-hidden="true" /> Saved: open the note</button>
                    ) : (
                        <button type="button" className="hub-btn" disabled={busy} onClick={() => onSave(story)}><JournalPlus aria-hidden="true" /> {busy ? "Saving…" : "Save to notes"}</button>
                    )}
                </div>
            </article>
        </Sheet>
    );
};

export default StorySheet;
