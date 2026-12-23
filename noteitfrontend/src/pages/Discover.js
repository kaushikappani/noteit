import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useHistory, useParams } from "react-router-dom";
import { ArrowLeft, ClockHistory, Plus, Sliders, Trash } from "react-bootstrap-icons";
import { ConfirmSheet, HubPage, Skeletons, useBusy, useToast } from "../components/agents/hubUi";
import ConnectHelp from "../components/discover/ConnectHelp";
import InterestsSheet from "../components/discover/InterestsSheet";
import NewPageSheet from "../components/discover/NewPageSheet";
import StoryCard from "../components/discover/StoryCard";
import StorySheet from "../components/discover/StorySheet";
import useSeen from "../components/discover/useSeen";
import { pageDate, spans, writerOf } from "../components/discover/discoverUtils";
import * as api from "../components/agents/agentsApi";
import { errorMessage } from "../components/notesv2/noteUtils";
import useRefreshOnReturn from "../utils/useRefreshOnReturn";
import "./Discover.css";

/*
 * /discover: the newest page an AI wrote for the user, and what they haven't seen from the days
 * before. /discover/:id is an earlier page. The AI chose the stories, their size and their order
 * (functions/discover.js on the server); this draws them.
 */

const WRITING_POLL_MS = 3000;

const Masthead = ({ page, earlier, onInterests }) => {
    const history = useHistory();
    return (
        <header className="dsc-mast">
            {earlier ? (
                <button type="button" className="hub-icon-btn" aria-label="Back to the newest page" onClick={() => history.push("/discover")}><ArrowLeft /></button>
            ) : (
                <Link className="hub-icon-btn" aria-label="Earlier pages" to="/discover/pages"><ClockHistory /></Link>
            )}
            <h1>Discover</h1>
            <button type="button" className="hub-icon-btn" aria-label="What you like" onClick={onInterests}><Sliders /></button>
            <p className="dsc-dateline">
                <span>{pageDate(page ? page.createdAt : Date.now())}</span>
                {page && <span>by {writerOf(page)}</span>}
            </p>
        </header>
    );
};

const Discover = () => {
    const { id } = useParams();
    const history = useHistory();
    const [data, setData] = useState(null); // GET /api/discover
    const [old, setOld] = useState(null); // an earlier page
    const [error, setError] = useState(null);
    const [sheet, setSheet] = useState(null); // "interests" | "new" | "remove"
    const [story, setStory] = useState({ open: false, id: null, by: "" });
    const [busy, run] = useBusy();
    const [toastNode, toast] = useToast();
    const rootRef = useRef(null);
    const newest = useRef(null);
    const current = useRef(id);
    current.current = id;

    const load = useCallback(async () => {
        try {
            const [d, o] = await Promise.all([api.getDiscover(), id ? api.getDiscoverPage(id) : null]);
            if (current.current !== id) return;
            // A page that was being written has arrived.
            const first = d.page && d.page._id;
            if (!id && newest.current && newest.current.writing && first && first !== newest.current.id) {
                toast("Your new page is here");
                window.scrollTo({ top: 0, behavior: "smooth" });
            }
            newest.current = { id: first, writing: d.writing };
            setData(d);
            setOld(o && o.page);
            setError(null);
        } catch (e) {
            if (current.current !== id) return;
            if (api.isSignedOut(e)) history.push("/");
            else setError(errorMessage(e, "Couldn't load Discover."));
        }
    }, [id, history, toast]);
    useEffect(() => {
        setOld(null);
        load();
        window.scrollTo(0, 0);
    }, [load]);
    useRefreshOnReturn(load);

    const writing = !!(data && data.writing);
    useEffect(() => {
        if (!writing) return undefined;
        const timer = setInterval(load, WRITING_POLL_MS);
        return () => clearInterval(timer);
    }, [writing, load]);

    const page = id ? old : data && data.page;
    const stories = useMemo(() => (page ? page.stories : []), [page]);
    const unread = useMemo(() => (!id && data ? data.unread : []), [id, data]);
    const layout = useMemo(() => {
        const phone = spans(stories, 2);
        const wide = spans(stories, 4);
        return stories.map((s, i) => [phone[i], wide[i]]);
    }, [stories]);

    /** Change stories where they are shown, without asking the server again. */
    const patch = useCallback((ids, change) => {
        const apply = (list) => list.map((s) => (ids.includes(s._id) ? { ...s, ...change } : s));
        setData((d) => d && { ...d, page: d.page && { ...d.page, stories: apply(d.page.stories) }, unread: apply(d.unread) });
        setOld((o) => o && { ...o, stories: apply(o.stories) });
    }, []);
    const seenNow = useCallback((ids) => patch(ids, { seenAt: new Date().toISOString() }), [patch]);
    const everything = useMemo(() => [...stories, ...unread], [stories, unread]);
    useSeen(rootRef, everything, !!sheet || story.open, seenNow);

    const openStory = (s, by) => {
        setStory({ open: true, id: s._id, by });
        seenNow([s._id]);
        api.openStory(s._id).catch(() => {}); // it was read all the same
    };
    const shownStory = everything.find((s) => s._id === story.id);
    const rate = async (s, feedback) => {
        patch([s._id], { feedback });
        try {
            await api.rateStory(s._id, feedback);
            if (feedback) toast(feedback === "more" ? "More like this from now on" : "Less like this from now on");
        } catch (e) {
            patch([s._id], { feedback: s.feedback });
            toast(errorMessage(e, "Couldn't save that."), true);
        }
    };
    const save = (s) =>
        run(async () => {
            try {
                const { note } = await api.saveStory(s._id);
                patch([s._id], { savedNote: note });
                toast("Saved to your notes");
            } catch (e) {
                toast(errorMessage(e, "Couldn't save the note."), true);
            }
        });
    const remove = () =>
        run(async () => {
            try {
                await api.removeDiscoverPage(page._id);
                setSheet(null);
                toast("Page removed");
                if (id) history.push("/discover");
                else await load();
            } catch (e) {
                toast(errorMessage(e, "Couldn't remove the page."), true);
            }
        });

    const settings = (data && data.settings) || { interests: [], leaveOut: [], morning: false };
    const ownAi = !!data && data.ownLeft !== null;

    return (
        <HubPage onRefresh={load}>
            <div className="dsc" ref={rootRef}>
                <Masthead page={page} earlier={!!id} onInterests={() => setSheet("interests")} />
                {error && <p className="hub-error" role="alert">{error}</p>}
                {!data && !error && <Skeletons n={4} />}

                {!id && writing && (
                    <section className="hub-card dsc-writing" role="status">
                        <p className="hub-card-title">NoteIt’s AI is writing your page</p>
                        <p className="hub-meta">It looks things up first, so this takes about a minute. You can leave and come back.</p>
                    </section>
                )}
                {!id && data && !writing && data.writeError && <p className="hub-error" role="alert">{data.writeError}</p>}

                {page && (
                    <>
                        {(page.title || page.intro) && (
                            <div className="dsc-head">
                                {page.title && <h2>{page.title}</h2>}
                                {page.intro && <p>{page.intro}</p>}
                            </div>
                        )}
                        <div className="dsc-grid">
                            {stories.map((s, i) => <StoryCard key={s._id} story={s} by={writerOf(page)} span={layout[i]} onOpen={(x) => openStory(x, writerOf(page))} />)}
                        </div>
                    </>
                )}

                {data && !page && !id && !writing && (
                    <section className="hub-empty dsc-empty">
                        <h2>An empty page, waiting for its editor</h2>
                        <p>An AI fills this page with stories you’d like. It learns from what you open and skip, and doesn’t show you the same thing twice.</p>
                        <div className="hub-btns">
                            <button type="button" className="hub-btn" onClick={() => setSheet("interests")}><Sliders aria-hidden="true" /> {settings.interests.length ? "Change what you like" : "Say what you like"}</button>
                            {ownAi && <button type="button" className="hub-btn primary" onClick={() => setSheet("new")}><Plus size={20} aria-hidden="true" /> Get the first page</button>}
                        </div>
                        <h3>Have your own AI write it</h3>
                        <ConnectHelp />
                    </section>
                )}

                {unread.length > 0 && (
                    <section className="hub-section dsc-unread">
                        <h2 className="hub-section-title">Not seen yet, from the last days</h2>
                        <div className="hub-list">
                            {unread.map((s) => <StoryCard key={s._id} row story={s} by={writerOf(s.from)} onOpen={(x) => openStory(x, writerOf(s.from))} />)}
                        </div>
                    </section>
                )}

                {page && (
                    <div className="hub-btns dsc-end">
                        {!id && <button type="button" className="hub-btn primary" onClick={() => setSheet("new")}><Plus size={20} aria-hidden="true" /> New page</button>}
                        <button type="button" className="hub-btn" onClick={() => setSheet("remove")}><Trash aria-hidden="true" /> Remove this page</button>
                    </div>
                )}
            </div>

            <StorySheet
                story={shownStory}
                by={story.by}
                open={story.open && !!shownStory}
                busy={busy}
                onClose={() => setStory((s) => ({ ...s, open: false }))}
                onRate={rate}
                onSave={save}
            />
            <InterestsSheet
                open={sheet === "interests"}
                onClose={() => setSheet(null)}
                settings={settings}
                noticed={(data && data.noticed) || []}
                ownAi={ownAi}
                onSaved={(saved) => setData((d) => d && { ...d, settings: saved })}
            />
            <NewPageSheet
                open={sheet === "new"}
                onClose={() => setSheet(null)}
                ownLeft={data ? data.ownLeft : null}
                writing={writing}
                onWriting={() => {
                    setSheet(null);
                    window.scrollTo({ top: 0, behavior: "smooth" });
                    load();
                }}
                onAsked={() => {
                    setSheet(null);
                    toast("Added to the Agent Desk");
                }}
            />
            <ConfirmSheet
                open={sheet === "remove"}
                title="Remove this page?"
                text="It goes from Discover for good. NoteIt still remembers its headlines for a while, so the same stories don’t come back."
                action="Remove"
                onClose={() => setSheet(null)}
                onConfirm={remove}
                busy={busy}
            />
            {toastNode}
        </HubPage>
    );
};

export default Discover;
