import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useHistory, useLocation } from "react-router-dom";
import { ArrowDown, ArrowUp, ChevronRight, Plus, Trash } from "react-bootstrap-icons";
import { ConfirmSheet, HubPage, Skeletons, Switch, useBusy, useToast } from "../components/agents/hubUi";
import QuestionCard from "../components/agents/QuestionCard";
import TaskSheet from "../components/agents/TaskSheet";
import MemorySheet from "../components/agents/MemorySheet";
import Sheet from "../components/notesv2/Sheet";
import * as api from "../components/agents/agentsApi";
import { editedLabel, errorMessage } from "../components/notesv2/noteUtils";
import useRefreshOnReturn from "../utils/useRefreshOnReturn";

/*
 * /agents: the Agent Desk (questions, tasks), shared memory, the rulebook and what agents changed.
 * Links: ?tab=desk|memory|rules|activity, ?q=<question> and ?task=<task> (from notifications).
 */
const TABS = [["desk", "Desk"], ["memory", "Memory"], ["rules", "Rules"], ["activity", "Activity"]];
const POLL_MS = 15000;

const Connect = () => (
    <div className="hub-empty">
        <h2>Connect an agent</h2>
        <p>Add <code>{window.location.origin}/mcp</code> as a connector in Claude, ChatGPT, Cursor or any MCP app. Then tell it “do my NoteIt tasks”.</p>
        <p><Link to="/profile">See connected apps</Link></p>
    </div>
);

const TaskCard = ({ task: t, onOpen }) => {
    const last = t.progress && t.progress.length ? t.progress[t.progress.length - 1].text : null;
    const status = {
        queued: t.createdBy ? `Added by ${t.createdBy}` : "Waiting for an agent",
        working: `${t.agent}${t.steps ? ` · ${t.step || 0} of ${t.steps} steps` : ""} · ${editedLabel(t.lastUpdateAt)}`,
        done: `✓ ${t.agent} · ${editedLabel(t.finishedAt)}`,
        failed: `${t.agent} couldn't finish · ${editedLabel(t.finishedAt)}`,
        cancelled: `Stopped · ${editedLabel(t.finishedAt)}`,
    }[t.status];
    return (
        <li>
            <button type="button" className="hub-card" onClick={() => onOpen(t)}>
                <span className="hub-row">
                    <span className="hub-grow">
                        <span className="hub-card-title" style={{ display: "block" }}>{t.title}</span>
                        <span className={`hub-meta ${t.status === "failed" ? "bad" : ""}`} style={{ display: "block" }}>
                            {t.project ? `${t.project} · ` : ""}{status}
                        </span>
                        {t.stale && <span className="hub-meta warn" style={{ display: "block" }}>No news for over 2 hours</span>}
                        {t.status === "working" && last && <span className="hub-meta" style={{ display: "block" }}>{last}</span>}
                    </span>
                    <ChevronRight aria-hidden="true" />
                </span>
                {t.status === "working" && t.steps > 0 && (
                    <span className="hub-progress" style={{ display: "block" }}><span style={{ width: `${Math.min(100, ((t.step || 0) / t.steps) * 100)}%` }} /></span>
                )}
            </button>
        </li>
    );
};

const Section = ({ title, children }) => (
    <section className="hub-section">
        <h2 className="hub-section-title">{title}</h2>
        {children}
    </section>
);

/** One task in full, with what can be done to it now. */
const TaskDetail = ({ id, onClose, onChanged, onEdit, toast }) => {
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    const [busy, run] = useBusy();
    const load = useCallback(async () => {
        try {
            setData(await api.getTask(id));
            setError(null);
        } catch (e) {
            setError(errorMessage(e, "Couldn't open this task."));
        }
    }, [id]);
    useEffect(() => {
        if (!id) return undefined;
        setData(null);
        load();
        const timer = setInterval(load, POLL_MS);
        return () => clearInterval(timer);
    }, [id, load]);

    const act = (fn, message) =>
        run(async () => {
            try {
                await fn(id);
                onChanged();
                onClose();
                toast(message);
            } catch (e) {
                toast(errorMessage(e), true);
                load();
            }
        });
    const t = data && data.task;
    const btn = (label, onClick, cls = "") => <button type="button" className={`nv2-sheet-btn ${cls}`} disabled={busy} onClick={onClick}>{label}</button>;
    const ended = t && ["done", "failed", "cancelled"].includes(t.status);

    return (
        <Sheet
            open={!!id}
            onClose={onClose}
            title={t ? t.title : "Task"}
            subtitle={t ? [t.project, t.agent, { queued: "waiting", working: "in progress", failed: "couldn't finish", cancelled: "stopped" }[t.status] || t.status].filter(Boolean).join(" · ") : undefined}
            footer={t && (
                <>
                    {ended && btn("Delete", () => act(api.deleteTask, "Task deleted"), "danger")}
                    {ended && btn("Run again", () => act(api.requeueTask, "Back in the queue"), "primary")}
                    {t.status === "queued" && btn("Delete", () => act(api.deleteTask, "Task deleted"), "danger")}
                    {t.status === "queued" && btn("Edit", () => onEdit(t), "primary")}
                    {t.status === "working" && btn("Stop", () => act(api.cancelTask, "Stopped. The agent is told at its next update."), "danger")}
                    {t.status === "working" && btn("Back to queue", () => act(api.requeueTask, "Back in the queue"))}
                </>
            )}
        >
            <div className="hub-in-sheet">
                {error && <p className="hub-error" role="alert">{error}</p>}
                {!t && !error && <Skeletons n={2} />}
                {t && t.result && <div className="hub-field"><p className="hub-label">Result</p><p className="hub-text">{t.result}</p></div>}
                {t && t.details && <div className="hub-field"><p className="hub-label">Details</p><p className="hub-text">{t.details}</p></div>}
                {t && t.note && <div className="hub-btns" style={{ margin: "0 0 14px" }}><Link className="hub-btn" to={`/notesv2?note=${t.note._id}`}>📝 {t.note.title}</Link></div>}
                {t && t.progress && t.progress.length > 0 && (
                    <div className="hub-field">
                        <p className="hub-label">Progress</p>
                        <ul className="hub-list">
                            {[...t.progress].reverse().map((p, i) => <li key={i}><p className="hub-text">{p.text}</p><p className="hub-meta" style={{ marginTop: 0 }}>{editedLabel(p.at)}</p></li>)}
                        </ul>
                    </div>
                )}
                {data && data.questions.length > 0 && (
                    <div className="hub-field">
                        <p className="hub-label">Questions</p>
                        <ul className="hub-list">
                            {data.questions.map((q) => (
                                <li key={q._id}>
                                    <p className="hub-text">{q.question}</p>
                                    <p className="hub-meta">{{ answered: `You: ${q.answer}`, open: "Waiting for your answer", expired: "Expired without an answer", cancelled: "Closed" }[q.status]}</p>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
                {t && !t.result && !t.details && !t.note && !(t.progress || []).length && !data.questions.length && <p className="hub-meta">Nothing more to show yet.</p>}
            </div>
        </Sheet>
    );
};

const Desk = ({ desk, focusQuestion, onOpen, onAnswered, onError }) => {
    const { questions, working, queued, done } = desk;
    if (!questions.length && !working.length && !queued.length && !done.length) return <Connect />;
    const list = (items) => <ul className="hub-list">{items.map((t) => <TaskCard key={t._id} task={t} onOpen={onOpen} />)}</ul>;
    return (
        <>
            {questions.length > 0 && (
                <Section title="Needs you">
                    <ul className="hub-list">
                        {questions.map((q) => <li key={q._id}><QuestionCard question={q} highlight={q._id === focusQuestion} onAnswered={onAnswered} onError={onError} /></li>)}
                    </ul>
                </Section>
            )}
            {working.length > 0 && <Section title="Working">{list(working)}</Section>}
            <Section title="Queued">
                {queued.length ? list(queued) : <p className="hub-meta">Nothing waiting. Add a task, then tell an agent “do my NoteIt tasks”.</p>}
            </Section>
            {done.length > 0 && <Section title="Finished">{list(done)}</Section>}
        </>
    );
};

const Memory = ({ memories, onOpen }) => {
    const [query, setQuery] = useState("");
    const [project, setProject] = useState(null);
    const projects = useMemo(() => [...new Set(memories.map((m) => m.project))].sort((a, b) => a.localeCompare(b)), [memories]);
    const q = query.trim().toLowerCase();
    const active = projects.includes(project) ? project : null;
    const shown = memories.filter((m) => (!active || m.project === active) && (!q || `${m.text} ${m.project}`.toLowerCase().includes(q)));
    if (!memories.length) {
        return (
            <div className="hub-empty">
                <h2>Nothing remembered yet</h2>
                <p>Tell one agent something once, and the others know it too. You can also add things here.</p>
            </div>
        );
    }
    return (
        <>
            <input type="search" className="hub-input" style={{ marginBottom: 10 }} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search memory" aria-label="Search memory" enterKeyHint="search" />
            {projects.length > 1 && (
                <div className="hub-chips scroll" role="group" aria-label="Project">
                    <button type="button" className="hub-chip" aria-pressed={!active} onClick={() => setProject(null)}>All</button>
                    {projects.map((p) => <button key={p} type="button" className="hub-chip" aria-pressed={active === p} onClick={() => setProject(p)}>{p}</button>)}
                </div>
            )}
            {!shown.length && <p className="hub-meta">Nothing matches.</p>}
            {projects.filter((p) => shown.some((m) => m.project === p)).map((p) => (
                <Section key={p} title={p}>
                    <ul className="hub-list">
                        {shown.filter((m) => m.project === p).map((m) => (
                            <li key={m._id}>
                                <button type="button" className="hub-card" onClick={() => onOpen(m)}>
                                    <span className="hub-text" style={{ display: "block" }}>{m.text}</span>
                                    <span className="hub-meta" style={{ display: "block" }}>
                                        {m.editedBy ? `Changed by ${m.editedBy}` : m.agent ? `Saved by ${m.agent}` : "Added by you"} · {editedLabel(m.updatedAt)}
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </Section>
            ))}
        </>
    );
};

const Rules = ({ rules, onSave, saving }) => {
    const [editing, setEditing] = useState(null); // { index | null, text }
    const [error, setError] = useState(null);
    const save = async (next) => {
        const message = await onSave(next);
        setError(message || null);
        return !message;
    };
    const submit = async (e) => {
        e.preventDefault();
        const text = editing.text.trim();
        if (!text) return;
        const next = editing.index === null ? [...rules, { text, on: true }] : rules.map((r, i) => (i === editing.index ? { ...r, text } : r));
        if (await save(next)) setEditing(null);
    };
    const move = (i, by) => {
        const next = [...rules];
        [next[i], next[i + by]] = [next[i + by], next[i]];
        save(next);
    };
    return (
        <>
            <p className="hub-sub" style={{ marginBottom: 12 }}>Agents are told to read these first. Only you can change them, but NoteIt can't force an agent to follow them.</p>
            {error && !editing && <p className="hub-error" role="alert">{error}</p>}
            {!rules.length && <div className="hub-empty"><h2>No rules yet</h2><p>For example: “Ask me before spending over ₹2,000” or “Keep emails short”.</p></div>}
            <ul className="hub-list">
                {rules.map((r, i) => (
                    <li key={r._id || i} className="hub-card" style={{ padding: "10px 10px 6px 14px" }}>
                        <div className="hub-row">
                            <p className="hub-text hub-grow" style={{ opacity: r.on ? 1 : 0.55 }}>{r.text}</p>
                            <Switch on={r.on} label={`Use the rule: ${r.text}`} onChange={(on) => save(rules.map((x, j) => (j === i ? { ...x, on } : x)))} />
                        </div>
                        <div className="hub-row">
                            <button type="button" className="hub-icon-btn" style={{ width: "auto", minWidth: 48, justifyContent: "flex-start", fontSize: "0.9rem" }} onClick={() => { setError(null); setEditing({ index: i, text: r.text }); }}>Edit</button>
                            <span className="hub-grow" />
                            <button type="button" className="hub-icon-btn" aria-label="Move up" disabled={!i || saving} onClick={() => move(i, -1)}><ArrowUp /></button>
                            <button type="button" className="hub-icon-btn" aria-label="Move down" disabled={i === rules.length - 1 || saving} onClick={() => move(i, 1)}><ArrowDown /></button>
                            <button type="button" className="hub-icon-btn" aria-label="Delete rule" disabled={saving} onClick={() => save(rules.filter((_, j) => j !== i))}><Trash /></button>
                        </div>
                    </li>
                ))}
            </ul>
            <button type="button" className="hub-fab" onClick={() => { setError(null); setEditing({ index: null, text: "" }); }}><Plus size={24} aria-hidden="true" /> Add rule</button>
            <Sheet
                open={!!editing}
                onClose={() => setEditing(null)}
                busy={saving}
                title={editing && editing.index !== null ? "Edit rule" : "New rule"}
                footer={
                    <>
                        <button type="button" className="nv2-sheet-btn" onClick={() => setEditing(null)}>Cancel</button>
                        <button type="submit" form="hub-rule" className="nv2-sheet-btn primary" disabled={saving || !editing || !editing.text.trim()}>{saving ? "Saving…" : "Save"}</button>
                    </>
                }
            >
                <form id="hub-rule" className="hub-in-sheet" onSubmit={submit}>
                    <textarea className="hub-input" rows={3} maxLength={500} aria-label="Rule" value={editing ? editing.text : ""} onChange={(e) => setEditing((s) => ({ ...s, text: e.target.value }))} placeholder="Ask me before spending over ₹2,000" />
                    {error && <p className="hub-field-error" role="alert" style={{ marginTop: 10 }}>{error}</p>}
                </form>
            </Sheet>
        </>
    );
};

const Activity = ({ items }) =>
    items.length ? (
        <ul className="hub-list">
            {items.map((a) => {
                const body = <><span className="hub-text" style={{ display: "block" }}>{a.summary || a.tool}</span><span className="hub-meta" style={{ display: "block" }}>{a.agent} · {editedLabel(a.at)}</span></>;
                return <li key={a._id}>{a.url ? <Link to={a.url} className="hub-card" style={{ display: "block", color: "inherit", textDecoration: "none" }}>{body}</Link> : <div className="hub-card">{body}</div>}</li>;
            })}
        </ul>
    ) : (
        <div className="hub-empty"><h2>No changes yet</h2><p>What agents add, edit or delete in NoteIt shows up here for 90 days.</p></div>
    );

const LOADERS = {
    desk: () => api.getDesk(),
    memory: () => api.getMemories().then((d) => d.memories),
    rules: () => api.getRules().then((d) => d.rules),
    activity: () => api.getActivity().then((d) => d.items),
};

const Agents = () => {
    const history = useHistory();
    const location = useLocation();
    const params = new URLSearchParams(location.search);
    const tab = LOADERS[params.get("tab")] ? params.get("tab") : "desk";
    const focusQuestion = params.get("q");
    const taskId = params.get("task");

    const [data, setData] = useState({});
    const [error, setError] = useState(null);
    const [taskSheet, setTaskSheet] = useState({ open: false, task: null });
    const [memorySheet, setMemorySheet] = useState({ open: false, memory: null });
    const [removing, setRemoving] = useState(null);
    const [saving, run] = useBusy();
    const [toastNode, toast] = useToast();
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    const load = useCallback(async (which = tab) => {
        try {
            const value = await LOADERS[which]();
            if (!mounted.current) return;
            setData((d) => ({ ...d, [which]: value }));
            setError(null);
        } catch (e) {
            if (!mounted.current) return;
            if (api.isSignedOut(e)) history.push("/");
            else setError(errorMessage(e, "Couldn't load this."));
        }
    }, [tab, history]);

    useEffect(() => {
        load(tab);
        // The desk keeps moving while agents work; the other tabs only change now and then.
        const timer = setInterval(() => {
            if (document.visibilityState === "visible" && (tab === "desk" || tab === "activity")) load(tab);
        }, POLL_MS);
        return () => clearInterval(timer);
    }, [tab, load]);
    useRefreshOnReturn(() => load(tab));

    const loaded = !!data.desk;
    useEffect(() => {
        const el = loaded && focusQuestion && document.getElementById(`q-${focusQuestion}`);
        if (el) el.scrollIntoView({ block: "center" });
        else if (loaded && focusQuestion) toast("That question has already been answered or has expired.");
        // once per link
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loaded, focusQuestion]);

    const go = (next) => history.replace({ pathname: "/agents", search: next ? `?${new URLSearchParams(next)}` : "" });
    const value = data[tab];
    const waiting = data.desk ? data.desk.questions.length : 0;

    const saveRules = (rules) =>
        run(async () => {
            try {
                const saved = await api.saveRules(rules);
                setData((d) => ({ ...d, rules: saved.rules }));
                return null;
            } catch (e) {
                return errorMessage(e, "Couldn't save the rules.");
            }
        });

    const removeMemory = () =>
        run(async () => {
            try {
                await api.deleteMemory(removing._id);
                toast("Memory deleted");
            } catch (e) {
                toast(errorMessage(e), true);
            }
            setRemoving(null);
            load("memory");
        });

    return (
        <HubPage onRefresh={() => load(tab)}>
            <header className="hub-head">
                <div className="hub-head-text">
                    <h1 className="hub-title">Agents</h1>
                    <p className="hub-sub">Where you and your AI agents work together</p>
                </div>
            </header>
            <div className="hub-tabs" role="tablist" aria-label="Agents">
                {TABS.map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={tab === id} className="hub-tab" onClick={() => go(id === "desk" ? null : { tab: id })}>
                        {label}
                        {id === "desk" && waiting > 0 && <span className="hub-count">{waiting}</span>}
                    </button>
                ))}
            </div>
            {error && <p className="hub-error" role="alert">{error}</p>}
            {!value && !error && <Skeletons />}
            {value && tab === "desk" && (
                <Desk
                    desk={value}
                    focusQuestion={focusQuestion}
                    onOpen={(t) => go({ task: t._id })}
                    onAnswered={() => { toast("Answer sent"); load("desk"); }}
                    onError={(message) => { toast(message, true); load("desk"); }}
                />
            )}
            {value && tab === "memory" && <Memory memories={value} onOpen={(memory) => setMemorySheet({ open: true, memory })} />}
            {value && tab === "rules" && <Rules rules={value} onSave={saveRules} saving={saving} />}
            {value && tab === "activity" && <Activity items={value} />}

            {tab === "desk" && <button type="button" className="hub-fab" onClick={() => setTaskSheet({ open: true, task: null })}><Plus size={24} aria-hidden="true" /> Add task</button>}
            {tab === "memory" && <button type="button" className="hub-fab" onClick={() => setMemorySheet({ open: true, memory: null })}><Plus size={24} aria-hidden="true" /> Add memory</button>}

            <TaskDetail id={taskId} onClose={() => go(null)} onChanged={() => load("desk")} toast={toast} onEdit={(task) => { go(null); setTaskSheet({ open: true, task }); }} />
            <TaskSheet open={taskSheet.open} task={taskSheet.task} onClose={() => setTaskSheet((s) => ({ ...s, open: false }))} onSaved={() => { setTaskSheet((s) => ({ ...s, open: false })); toast(taskSheet.task ? "Task saved" : "Task added"); load("desk"); }} />
            <MemorySheet
                open={memorySheet.open}
                memory={memorySheet.memory}
                projects={[...new Set((data.memory || []).map((m) => m.project))]}
                onClose={() => setMemorySheet((s) => ({ ...s, open: false }))}
                onSaved={() => { setMemorySheet((s) => ({ ...s, open: false })); toast("Saved"); load("memory"); }}
                onDelete={(m) => { setMemorySheet((s) => ({ ...s, open: false })); setRemoving(m); }}
            />
            <ConfirmSheet open={!!removing} busy={saving} title="Delete this memory?" text="Your agents won't know it any more. This can't be undone." onClose={() => setRemoving(null)} onConfirm={removeMemory} />
            {toastNode}
        </HubPage>
    );
};

export default Agents;
