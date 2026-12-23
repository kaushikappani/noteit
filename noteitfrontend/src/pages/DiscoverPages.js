import React, { useCallback, useEffect, useState } from "react";
import { Link, useHistory } from "react-router-dom";
import { ArrowLeft } from "react-bootstrap-icons";
import { HubPage, Skeletons } from "../components/agents/hubUi";
import { pageDate, writerOf } from "../components/discover/discoverUtils";
import { getDiscoverPages, isSignedOut } from "../components/agents/agentsApi";
import { errorMessage } from "../components/notesv2/noteUtils";
import "./Discover.css";

/* /discover/pages: earlier Discover pages. The server keeps them for 90 days. */

const DiscoverPages = () => {
    const history = useHistory();
    const [pages, setPages] = useState(null);
    const [error, setError] = useState(null);
    const load = useCallback(async () => {
        try {
            setPages((await getDiscoverPages()).pages);
            setError(null);
        } catch (e) {
            if (isSignedOut(e)) history.push("/");
            else setError(errorMessage(e, "Couldn't load the pages."));
        }
    }, [history]);
    useEffect(() => {
        load();
        window.scrollTo(0, 0);
    }, [load]);

    return (
        <HubPage onRefresh={load}>
            <header className="hub-head">
                <button type="button" className="hub-icon-btn" aria-label="Back to Discover" onClick={() => history.push("/discover")}><ArrowLeft /></button>
                <div className="hub-head-text">
                    <h1 className="hub-title">Earlier pages</h1>
                    <p className="hub-sub">Kept for 90 days</p>
                </div>
            </header>
            {error && <p className="hub-error" role="alert">{error}</p>}
            {!pages && !error && <Skeletons />}
            {pages && !pages.length && <div className="hub-empty"><p>No pages yet.</p></div>}
            <ul className="hub-list">
                {(pages || []).map((p, i) => (
                    <li key={p._id}>
                        <Link to={i ? `/discover/${p._id}` : "/discover"} className="hub-card dsc-issue">
                            <span className="hub-meta">{pageDate(p.createdAt)} · by {writerOf(p)}</span>
                            <span className="dsc-title">{p.title}</span>
                            <span className="hub-meta">
                                {p.count} {p.count === 1 ? "story" : "stories"}
                                {p.unread ? ` · ${p.unread} not seen` : ""}
                            </span>
                        </Link>
                    </li>
                ))}
            </ul>
        </HubPage>
    );
};

export default DiscoverPages;
