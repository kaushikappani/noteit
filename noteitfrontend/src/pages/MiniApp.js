import React, { useCallback, useEffect, useRef, useState } from "react";
import { useHistory, useParams } from "react-router-dom";
import { ArrowLeft, ChevronRight, Pencil, Plus, Trash } from "react-bootstrap-icons";
import { ConfirmSheet, HubPage, Skeletons, useBusy, useToast } from "../components/agents/hubUi";
import AppBuilder from "../components/apps/AppBuilder";
import EntrySheet from "../components/apps/EntrySheet";
import { AppChart, LayoutPreview, StatTiles } from "../components/apps/AppParts";
import { dayHeading, describeEntry } from "../components/apps/appUtils";
import * as api from "../components/agents/agentsApi";
import { errorMessage } from "../components/notesv2/noteUtils";
import useRefreshOnReturn from "../utils/useRefreshOnReturn";

/* /apps/:id: one mini app — quick add, totals, chart, entries — and approving what an agent proposed. */

const PAGE = 30;

const Proposal = ({ app, busy, onApprove, onReject }) => (
    <section className="hub-card ask" style={{ marginBottom: 16 }}>
        <h2 className="hub-card-title">{app.spec ? `${app.pendingBy} suggests a change` : `${app.pendingBy} designed this app for you`}</h2>
        {app.pendingNote && <p className="hub-text" style={{ marginTop: 6 }}>{app.pendingNote}</p>}
        <p className="hub-meta" style={{ marginBottom: 12 }}>
            {app.spec ? "Your entries stay whatever you choose." : "Nothing is saved in it until you approve."}
            {app.spec && app.pending.name !== app.name ? ` New name: ${app.pending.name}.` : ""}
        </p>
        <LayoutPreview spec={app.pending.spec} />
        <div className="hub-btns stick">
            <button type="button" className="hub-btn danger" disabled={busy} onClick={onReject}>{app.spec ? "Keep it as it is" : "No thanks"}</button>
            <button type="button" className="hub-btn primary" disabled={busy} onClick={onApprove}>{app.spec ? "Use the new layout" : "Add this app"}</button>
        </div>
    </section>
);

const MiniApp = () => {
    const { id } = useParams();
    const history = useHistory();
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    const [form, setForm] = useState(null); // entries of this form only
    const [list, setList] = useState({ entries: [], total: 0 });
    const [sheet, setSheet] = useState({ open: false, form: null, entry: null });
    const [building, setBuilding] = useState(false);
    const [removing, setRemoving] = useState(null); // an entry, or "app"
    const [busy, run] = useBusy();
    const [toastNode, toast] = useToast();
    const wanted = useRef(null); // the filter last asked for: a slower, older answer must not win
    wanted.current = form;

    const load = useCallback(async () => {
        try {
            const d = await api.getApp(id);
            setData(d);
            setError(null);
            if (wanted.current) {
                const f = wanted.current;
                const page = await api.getEntries(id, { form: f, limit: PAGE });
                if (wanted.current === f) setList(page);
            } else setList({ entries: d.entries, total: d.total });
        } catch (e) {
            if (api.isSignedOut(e)) history.push("/");
            else setError(errorMessage(e, "Couldn't open this app."));
        }
    }, [id, history]);
    useEffect(() => {
        load();
    }, [load, form]);
    useRefreshOnReturn(load);

    const act = (fn, message, after) =>
        run(async () => {
            try {
                const result = await fn();
                if (message) toast(message);
                if (after) after(result);
                else await load();
            } catch (e) {
                toast(errorMessage(e), true);
                await load();
            }
        });
    const more = () =>
        act(async () => {
            const page = await api.getEntries(id, { ...(form ? { form } : {}), skip: list.entries.length, limit: PAGE });
            setList((l) => {
                const have = new Set(l.entries.map((e) => e._id));
                return { entries: [...l.entries, ...page.entries.filter((e) => !have.has(e._id))], total: page.total };
            });
        }, null, () => {});

    const app = data && data.app;
    const spec = app && app.spec;
    const days = [];
    list.entries.forEach((e) => {
        const last = days[days.length - 1];
        if (last && last.date === e.date) last.entries.push(e);
        else days.push({ date: e.date, entries: [e] });
    });
    const openEntry = (entry) => {
        const f = spec.forms.find((x) => x.key === entry.form);
        if (f) setSheet({ open: true, form: f, entry });
        else setRemoving(entry); // its form is gone from the layout: it can still be deleted
    };

    return (
        <HubPage onRefresh={load}>
            <header className="hub-head">
                <button type="button" className="hub-icon-btn" aria-label="Back to My apps" onClick={() => history.push("/apps")}><ArrowLeft /></button>
                <div className="hub-head-text"><h1 className="hub-title">{app ? `${app.icon} ${app.name}` : "…"}</h1></div>
                {spec && <button type="button" className="hub-icon-btn" aria-label="Edit app" onClick={() => setBuilding(true)}><Pencil /></button>}
                {spec && <button type="button" className="hub-icon-btn" aria-label="Delete app" onClick={() => setRemoving("app")}><Trash /></button>}
            </header>
            {error && <p className="hub-error" role="alert">{error}</p>}
            {!data && !error && <Skeletons />}
            {app && app.pending && (
                <Proposal
                    app={app}
                    busy={busy}
                    onApprove={() => act(() => api.approveApp(id, app.updatedAt), app.spec ? "Layout updated" : "App added")}
                    onReject={() => act(() => api.rejectApp(id), null, (r) => (r.removed ? history.push("/apps") : load()))}
                />
            )}
            {spec && (
                <>
                    <div className="hub-btns" style={{ margin: "0 0 14px" }}>
                        {spec.forms.map((f) => (
                            <button key={f.key} type="button" className="hub-btn primary" style={{ minHeight: 50 }} onClick={() => setSheet({ open: true, form: f, entry: null })}>
                                <Plus size={22} aria-hidden="true" /> {f.label}
                            </button>
                        ))}
                    </div>
                    <StatTiles stats={data.stats} />
                    {data.chart && <AppChart chart={data.chart} />}
                    {spec.forms.length > 1 && data.total > 0 && (
                        <div className="hub-chips scroll" role="group" aria-label="Show">
                            <button type="button" className="hub-chip" aria-pressed={!form} onClick={() => setForm(null)}>All</button>
                            {spec.forms.map((f) => <button key={f.key} type="button" className="hub-chip" aria-pressed={form === f.key} onClick={() => setForm(f.key)}>{f.label}</button>)}
                        </div>
                    )}
                    {!list.entries.length && <p className="hub-meta">{data.total ? "None of these yet." : "Tap a button above to add your first entry."}</p>}
                    {days.map((d) => (
                        <section key={d.date}>
                            <h2 className="hub-day">{dayHeading(d.date)}</h2>
                            <ul className="hub-list">
                                {d.entries.map((e) => {
                                    const { title, extras, form: f } = describeEntry(spec, e);
                                    return (
                                        <li key={e._id}>
                                            <button type="button" className="hub-card" style={{ padding: "11px 14px" }} onClick={() => openEntry(e)}>
                                                <span className="hub-row">
                                                    <span className="hub-grow">
                                                        <span className="hub-card-title" style={{ display: "block" }}>{title}</span>
                                                        <span className="hub-entry-extra">
                                                            {spec.forms.length > 1 && f && f.label !== title && <span>{f.label}</span>}
                                                            {extras.map(([label, value]) => <span key={label}>{label}: {value}</span>)}
                                                            {e.agent && <span>🤖 {e.agent}</span>}
                                                        </span>
                                                    </span>
                                                    <ChevronRight aria-hidden="true" style={{ flex: "none" }} />
                                                </span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </section>
                    ))}
                    {list.entries.length < list.total && <button type="button" className="hub-btn" style={{ width: "100%", marginTop: 14 }} disabled={busy} onClick={more}>{busy ? "Loading…" : "Show more"}</button>}
                </>
            )}

            <EntrySheet
                open={sheet.open}
                appId={id}
                form={sheet.form}
                entry={sheet.entry}
                onClose={() => setSheet((s) => ({ ...s, open: false }))}
                onSaved={() => { setSheet((s) => ({ ...s, open: false })); toast("Saved"); load(); }}
                onDelete={(entry) => { setSheet((s) => ({ ...s, open: false })); setRemoving(entry); }}
            />
            {spec && <AppBuilder open={building} app={app} onClose={() => setBuilding(false)} onSaved={() => { setBuilding(false); toast("App updated"); setForm(null); load(); }} />}
            <ConfirmSheet
                open={!!removing}
                busy={busy}
                title={removing === "app" ? `Delete ${app ? app.name : "this app"}?` : "Delete this entry?"}
                text={removing === "app" ? `The app and its ${data.total} ${data.total === 1 ? "entry" : "entries"} will be deleted for good.` : "This can't be undone."}
                onClose={() => setRemoving(null)}
                onConfirm={() =>
                    removing === "app"
                        ? act(() => api.deleteApp(id), null, () => history.push("/apps"))
                        : act(() => api.deleteEntry(id, removing._id), "Entry deleted", () => { setRemoving(null); load(); })
                }
            />
            {toastNode}
        </HubPage>
    );
};

export default MiniApp;
