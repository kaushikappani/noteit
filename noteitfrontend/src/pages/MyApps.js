import React, { useCallback, useEffect, useState } from "react";
import { Link, useHistory } from "react-router-dom";
import { Plus } from "react-bootstrap-icons";
import { HubPage, Skeletons, useToast } from "../components/agents/hubUi";
import Sheet from "../components/notesv2/Sheet";
import TaskSheet from "../components/agents/TaskSheet";
import AppBuilder from "../components/apps/AppBuilder";
import { BLANK, TEMPLATES } from "../components/apps/templates";
import { statParts, formatDay } from "../components/apps/appUtils";
import { getApps, isSignedOut } from "../components/agents/agentsApi";
import { errorMessage } from "../components/notesv2/noteUtils";
import useRefreshOnReturn from "../utils/useRefreshOnReturn";

/* /apps: the user's mini apps, ones agents proposed, and starting a new one. */

export const appSummary = (a) => {
    const bits = (a.stats || []).filter((s) => s.value !== null && s.value !== 0).map((s) => {
        const { text, unit } = statParts(s);
        return `${s.label} ${text}${unit ? ` ${unit}` : ""}`;
    });
    if (bits.length) return bits.join(" · ");
    return a.count ? `${a.count} ${a.count === 1 ? "entry" : "entries"}, last ${formatDay(a.lastDate)}` : "No entries yet";
};

export const AppLink = ({ app: a }) => (
    <Link to={`/apps/${a._id}`} className="hub-card hub-app">
        <span className="hub-app-icon" aria-hidden="true">{a.icon}</span>
        <span style={{ minWidth: 0 }}>
            <span className="hub-card-title" style={{ display: "block" }}>{a.name}</span>
            <span className="hub-meta" style={{ display: "block" }}>{a.spec ? appSummary(a) : `Suggested by ${a.pendingBy}`}</span>
            {a.pending && <span className="hub-badge">{a.spec ? "Change to review" : "Review"}</span>}
        </span>
    </Link>
);

const MyApps = () => {
    const history = useHistory();
    const [apps, setApps] = useState(null);
    const [error, setError] = useState(null);
    const [picking, setPicking] = useState(false);
    const [builder, setBuilder] = useState({ open: false, start: BLANK });
    const [asking, setAsking] = useState(false);
    const [toastNode, toast] = useToast();

    const load = useCallback(async () => {
        try {
            setApps((await getApps()).apps);
            setError(null);
        } catch (e) {
            if (isSignedOut(e)) history.push("/");
            else setError(errorMessage(e, "Couldn't load your apps."));
        }
    }, [history]);
    useEffect(() => {
        load();
    }, [load]);
    useRefreshOnReturn(load);

    const start = (layout) => {
        setPicking(false);
        setBuilder({ open: true, start: layout });
    };
    const proposed = (apps || []).filter((a) => !a.spec);
    const active = (apps || []).filter((a) => a.spec);

    return (
        <HubPage onRefresh={load}>
            <header className="hub-head">
                <div className="hub-head-text">
                    <h1 className="hub-title">My apps</h1>
                    <p className="hub-sub">Small trackers for anything, made by you or an agent</p>
                </div>
            </header>
            {error && <p className="hub-error" role="alert">{error}</p>}
            {!apps && !error && <Skeletons />}
            {proposed.length > 0 && (
                <section className="hub-section">
                    <h2 className="hub-section-title">Suggested by agents</h2>
                    <div className="hub-apps">{proposed.map((a) => <AppLink key={a._id} app={a} />)}</div>
                </section>
            )}
            {active.length > 0 && <div className="hub-apps">{active.map((a) => <AppLink key={a._id} app={a} />)}</div>}
            {apps && !apps.length && (
                <div className="hub-empty">
                    <h2>Track anything</h2>
                    <p>Start from a ready-made app, build your own, or tell a connected agent “make me a NoteIt app to track…”.</p>
                </div>
            )}
            <button type="button" className="hub-fab" onClick={() => setPicking(true)}><Plus size={24} aria-hidden="true" /> New app</button>

            <Sheet open={picking} onClose={() => setPicking(false)} title="New app" subtitle="You can change everything before creating it.">
                <div className="hub-in-sheet hub-apps" style={{ paddingBottom: 12 }}>
                    {TEMPLATES.map((t) => (
                        <button key={t.name} type="button" className="hub-card" onClick={() => start(t)}>
                            <span className="hub-app">
                                <span className="hub-app-icon" aria-hidden="true">{t.icon}</span>
                                <span><span className="hub-card-title" style={{ display: "block" }}>{t.name}</span><span className="hub-meta" style={{ display: "block" }}>{t.about}</span></span>
                            </span>
                        </button>
                    ))}
                    <button type="button" className="hub-btn" onClick={() => start(BLANK)}>Start from blank</button>
                    <button type="button" className="hub-btn" onClick={() => { setPicking(false); setAsking(true); }}>🤖 Ask an agent to design it</button>
                </div>
            </Sheet>
            <AppBuilder open={builder.open} start={builder.start} onClose={() => setBuilder((b) => ({ ...b, open: false }))} onSaved={(app) => history.push(`/apps/${app._id}`)} />
            <TaskSheet open={asking} preset={{ title: "Design a NoteIt mini app to track ", details: "Use propose_app. Keep the forms short enough to fill in on a phone." }} onClose={() => setAsking(false)} onSaved={() => { setAsking(false); toast("Added to the Agent Desk"); }} />
            {toastNode}
        </HubPage>
    );
};

export default MyApps;
