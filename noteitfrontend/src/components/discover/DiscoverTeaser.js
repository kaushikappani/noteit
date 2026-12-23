import React from "react";
import { Link } from "react-router-dom";
import { Picture } from "./StoryCard";
import { tintOf, writerOf } from "./discoverUtils";
import { editedLabel } from "../notesv2/noteUtils";
import "../../pages/Discover.css";

/** The Home card: today's lead story, or what Discover is. */
const DiscoverTeaser = ({ page }) =>
    page ? (
        <Link to="/discover" className="dsc-teaser" style={{ "--tint": tintOf(page.lead.topic) }}>
            <span className="dsc-words">
                <span className="dsc-kicker">{page.lead.topic}</span>
                <span className="dsc-title">{page.lead.title}</span>
                <span className="dsc-source">by {writerOf(page)} · {editedLabel(page.createdAt)}</span>
            </span>
            {page.lead.image && <Picture src={page.lead.image} className="dsc-pic" />}
        </Link>
    ) : (
        <p className="hm-empty">A page of stories an AI picks for you. <Link to="/discover">Get the first one</Link></p>
    );

export default DiscoverTeaser;
