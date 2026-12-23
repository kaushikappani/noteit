import React, { useState } from "react";
import { JournalText, Lightbulb } from "react-bootstrap-icons";
import { safeLink, tintOf } from "./discoverUtils";

/** A story's picture. One that doesn't load is simply not there. */
export const Picture = ({ src, className }) => {
    const [failed, setFailed] = useState(false);
    if (failed || !safeLink(src)) return null;
    return (
        <span className={className}>
            <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
        </span>
    );
};

export const Kicker = ({ story }) => (
    <span className="dsc-kicker">
        {story.type === "note" && <JournalText aria-hidden="true" />}
        {story.type === "idea" && <Lightbulb aria-hidden="true" />}
        <span>{story.type === "note" ? "From your notes" : story.type === "idea" ? "An idea" : story.topic}</span>
    </span>
);

/** One story on the page. `span`: its columns on a phone and on a wide screen; `row`: the short form in lists. */
const StoryCard = ({ story, by, span = [], row = false, onOpen }) => (
    <button
        type="button"
        data-story={story._id}
        className={`dsc-card ${row ? "is-row" : `is-${story.size} is-${story.type}`} ${span[0] === 1 ? "narrow-phone" : ""} ${span[1] === 1 ? "narrow-wide" : ""}`}
        style={{ "--tint": tintOf(story.topic), "--sp": span[0], "--sw": span[1] }}
        onClick={() => onOpen(story)}
    >
        {!row && story.image && <Picture src={story.image} className="dsc-pic" />}
        <span className="dsc-words">
            <span className="dsc-top">
                <Kicker story={story} />
                {!story.seenAt && <span className="dsc-new">New</span>}
            </span>
            {story.type === "number" && <span className="dsc-value">{story.value}</span>}
            <span className="dsc-title">{story.type === "quote" ? `“${story.title}”` : story.title}</span>
            {story.type === "quote" && story.by && <span className="dsc-by">{story.by}</span>}
            {!row && story.size !== "small" && story.summary && <span className="dsc-summary">{story.summary}</span>}
            {!row && story.size === "big" && story.why && <span className="dsc-why">Why it’s here: {story.why}</span>}
            <span className="dsc-source">{story.source ? story.source.name : story.type === "idea" ? `From ${by}` : ""}</span>
        </span>
    </button>
);

export default StoryCard;
