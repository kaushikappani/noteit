import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useHistory } from 'react-router-dom';
import axios from 'axios';
import {
    Alarm,
    ArrowRight,
    BellFill,
    CheckLg,
    ChevronRight,
    CurrencyRupee,
    GeoAltFill,
    GraphUpArrow,
    JournalText,
    Newspaper,
    PencilSquare,
    PiggyBank,
    PinAngleFill,
    Robot,
    Stars,
    Wallet2,
    Window,
} from 'react-bootstrap-icons';
import Header from '../components/Header';
import PullToRefresh from '../components/PullToRefresh';
import InstallCard from '../components/InstallCard';
import primeKeyboard from '../utils/primeKeyboard';
import useRefreshOnReturn from '../utils/useRefreshOnReturn';
import { ensureUserInfo } from '../utils/session';
import { getBudgets } from '../components/expenses/expensesApi';
import { getDrafts, getGmailStatus } from '../components/expenses/gmailApi';
import { BUDGET_CATEGORIES, formatINR, localTimezone, pctChange } from '../components/expenses/expenseUtils';
import { editedLabel, noteTitle, plainText } from '../components/notesv2/noteUtils';
import { announceRemindersChanged, byDue, formatRelative, isPlace, reminderWhen } from '../components/notesv2/reminderUtils';
import QuestionCard from '../components/agents/QuestionCard';
import { getApps, getDesk, getDiscoverHome } from '../components/agents/agentsApi';
import DiscoverTeaser from '../components/discover/DiscoverTeaser';
import { AppLink } from './MyApps';
import './Home.css';
import './hub.css';

/*
 * Home (/home): the day at a glance — quick actions, what's due, this month's spending against
 * its budget, drafts waiting from Gmail, pinned and recent notes, and the portfolio. Every card
 * reads an endpoint the other pages already use (so it works offline from the service worker's
 * last copies) and links to the page that owns it.
 */

const config = { withCredentials: true };
const TIMEZONE = localTimezone();
const RECENT_NOTES = 6;
const DUE_SOON = 5;
const errorMessage = (e, fallback) => (e && e.response && e.response.data && e.response.data.message) || (e && e.message) || fallback;

const greeting = (d = new Date()) => {
    const h = d.getHours();
    if (h < 5) return 'Good night';
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
};

const firstName = (user) => {
    const name = String((user && user.name) || '').trim();
    return name ? name.split(/\s+/)[0] : '';
};

const QUICK_ACTIONS = [
    { to: '/notesv2?new=1', label: 'New note', icon: PencilSquare, cls: 'note' },
    { to: '/expensetracker?add=1', label: 'Add expense', icon: CurrencyRupee, cls: 'expense' },
    { to: '/notesv2?view=reminders&new=1', label: 'Reminder', icon: Alarm, cls: 'reminder' },
    { to: '/genai', label: 'Ask AI', icon: Stars, cls: 'ai' },
    { to: '/agents', label: 'Agents', icon: Robot, cls: 'agents' },
    { to: '/apps', label: 'My apps', icon: Window, cls: 'apps' },
];

const Card = ({ title, icon: Icon, to, linkLabel = 'See all', children, className = '' }) => (
    <section className={`hm-card ${className}`}>
        <header className="hm-card-head">
            <h2 className="hm-card-title">
                {Icon && <Icon aria-hidden="true" />} {title}
            </h2>
            {to && (
                <Link to={to} className="hm-card-link">
                    {linkLabel} <ChevronRight aria-hidden="true" />
                </Link>
            )}
        </header>
        {children}
    </section>
);

const Skeleton = ({ lines = 3 }) => (
    <div className="hm-skel" aria-hidden="true">
        {Array.from({ length: lines }, (_, i) => (
            <span key={i} className="hm-skel-line" style={{ width: `${88 - i * 14}%` }} />
        ))}
    </div>
);

const Home = () => {
    const history = useHistory();
    const [user, setUser] = useState(null);
    const [now, setNow] = useState(() => new Date());
    const [notes, setNotes] = useState({ items: null, error: null });
    const [reminders, setReminders] = useState({ items: null, error: null });
    const [month, setMonth] = useState({ summary: null, budgets: null, error: null });
    const [drafts, setDrafts] = useState(null); // null: Gmail not linked / off
    const [portfolio, setPortfolio] = useState({ overall: null, count: 0, loading: true, error: null });
    const [desk, setDesk] = useState(null);
    const [deskError, setDeskError] = useState(null);
    const [apps, setApps] = useState([]);
    const [discover, setDiscover] = useState(null);
    const [busyId, setBusyId] = useState(null);
    const mounted = useRef(true);

    const loadNotes = useCallback(async () => {
        try {
            const { data } = await axios.get('/api/notes', config);
            if (!mounted.current) return;
            setNotes({ items: data.modifiedNotes || [], error: null });
            if (data.user) setUser((u) => ({ ...(u || {}), ...data.user }));
        } catch (e) {
            if (!mounted.current) return;
            if (e.response && e.response.status === 401) {
                localStorage.removeItem('userInfo');
                history.push('/');
                return;
            }
            setNotes((n) => ({ ...n, error: errorMessage(e, "Couldn't load your notes.") }));
        }
    }, [history]);

    const loadReminders = useCallback(async () => {
        try {
            const { data } = await axios.get('/api/remainders', config);
            if (mounted.current) setReminders({ items: Array.isArray(data) ? data : [], error: null });
        } catch (e) {
            if (mounted.current) setReminders((r) => ({ ...r, error: errorMessage(e, "Couldn't load reminders.") }));
        }
    }, []);

    const loadMonth = useCallback(async () => {
        const year = new Date().getFullYear();
        const [summary, budgets] = await Promise.allSettled([
            axios.get('/api/expenses/summary', { ...config, params: { year, tz: TIMEZONE } }).then((r) => r.data),
            getBudgets(),
        ]);
        if (!mounted.current) return;
        setMonth({
            summary: summary.status === 'fulfilled' ? summary.value : null,
            budgets: budgets.status === 'fulfilled' ? budgets.value : {},
            error: summary.status === 'rejected' ? errorMessage(summary.reason, "Couldn't load this month.") : null,
        });
    }, []);

    const loadDrafts = useCallback(async () => {
        try {
            const status = await getGmailStatus();
            if (!mounted.current) return;
            if (!status || !status.enabled || !status.connected) {
                setDrafts(null);
                return;
            }
            const list = await getDrafts();
            if (mounted.current) setDrafts(list);
        } catch (e) {
            if (mounted.current) setDrafts(null);
        }
    }, []);

    // Extras: when they can't load, their cards just aren't there.
    const loadAgents = useCallback(async () => {
        const [d, a, n] = await Promise.allSettled([getDesk(), getApps(), getDiscoverHome()]);
        if (!mounted.current) return;
        if (d.status === 'fulfilled') setDesk(d.value);
        if (a.status === 'fulfilled') setApps(a.value.apps);
        if (n.status === 'fulfilled') setDiscover(n.value);
    }, []);

    // Live prices make this the slow one: it loads on its own and the card waits for it.
    const loadPortfolio = useCallback(async () => {
        setPortfolio((p) => ({ ...p, loading: true, error: null }));
        try {
            const { data } = await axios.get('/api/stock/v2/portfolio', config);
            if (!mounted.current) return;
            const holdings = Object.values(data.groupedPortfolio || {}).filter((s) => s.totalQuantity > 0);
            setPortfolio({ overall: data.overall || null, count: holdings.length, loading: false, error: null });
        } catch (e) {
            if (mounted.current) setPortfolio({ overall: null, count: 0, loading: false, error: errorMessage(e, "Couldn't load the portfolio.") });
        }
    }, []);

    const loadAll = useCallback(() => {
        setNow(new Date());
        loadPortfolio();
        return Promise.all([loadNotes(), loadReminders(), loadMonth(), loadDrafts(), loadAgents()]);
    }, [loadNotes, loadReminders, loadMonth, loadDrafts, loadAgents, loadPortfolio]);

    useEffect(() => {
        mounted.current = true;
        ensureUserInfo().then((info) => {
            if (!mounted.current) return;
            if (!info) {
                history.push('/');
                return;
            }
            setUser((u) => ({ ...info, ...(u || {}) }));
            axios.get('/api/users/info', config).then(({ data }) => mounted.current && setUser((u) => ({ ...(u || {}), ...data }))).catch(() => {});
            loadAll();
        });
        const tick = setInterval(() => setNow(new Date()), 60 * 1000);
        return () => {
            mounted.current = false;
            clearInterval(tick);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useRefreshOnReturn(loadAll);

    const doneReminder = async (r) => {
        setBusyId(r._id);
        try {
            await axios.post(`/api/remainders/${r._id}/done`, {}, { ...config, headers: { 'Content-Type': 'application/json' } });
            setReminders((s) => ({ ...s, items: (s.items || []).filter((x) => x._id !== r._id) }));
            announceRemindersChanged();
        } catch (e) {
            loadReminders();
        } finally {
            if (mounted.current) setBusyId(null);
        }
    };

    // ---- derived
    const due = useMemo(() => {
        const list = reminders.items || [];
        const timed = list.filter((r) => !isPlace(r)).sort(byDue);
        const places = list.filter(isPlace);
        return { timed: timed.slice(0, DUE_SOON), more: Math.max(0, timed.length - DUE_SOON), places, overdue: timed.filter((r) => new Date(r.date) < now).length };
    }, [reminders.items, now]);

    const thisMonth = useMemo(() => {
        const s = month.summary;
        if (!s || !s.current) return null;
        const m = now.getMonth();
        const cur = s.current.months[m];
        const prev = m > 0 ? s.current.months[m - 1] : s.previous && s.previous.months[11];
        const limits = month.budgets || {};
        const limit = BUDGET_CATEGORIES.reduce((sum, c) => sum + (Number(limits[c]) || 0), 0);
        const budgeted = BUDGET_CATEGORIES.reduce((sum, c) => sum + (limits[c] ? Number(cur.byCategory[c] || 0) : 0), 0);
        const top = Object.entries(cur.byCategory || {})
            .filter(([c]) => c !== 'Investments')
            .sort((a, b) => b[1] - a[1])[0];
        return {
            spent: cur.spent,
            invested: cur.invested,
            count: cur.count,
            change: prev ? pctChange(cur.spent, prev.spent) : null,
            budget: limit ? { limit, used: budgeted } : null,
            top: top ? { category: top[0], total: top[1] } : null,
        };
    }, [month, now]);

    const noteLists = useMemo(() => {
        const all = notes.items || [];
        const pinned = all.filter((n) => n.pinned);
        const recent = all
            .filter((n) => !n.pinned)
            .sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0))
            .slice(0, Math.max(2, RECENT_NOTES - Math.min(pinned.length, 3)));
        return { pinned: pinned.slice(0, 3), recent, total: all.length };
    }, [notes.items]);

    const openNote = (n) => history.push(`/notesv2?note=${encodeURIComponent(n._id)}`);
    const name = firstName(user);
    const dateLine = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });

    return (
        <div className="hm-page">
            <Header user={user} page="home" fetchNotes={loadAll} />
            <PullToRefresh onRefresh={loadAll} />

            <main className="hm-main">
                <section className="hm-hero">
                    <div className="hm-hero-text">
                        <p className="hm-date">{dateLine}</p>
                        <h1 className="hm-greeting">
                            {greeting(now)}
                            {name ? `, ${name}` : ''}
                        </h1>
                    </div>
                    <Link to="/profile" className="hm-avatar" aria-label="Profile">
                        {user && user.pic ? <img src={user.pic} alt="" /> : <span>{(name || 'N')[0].toUpperCase()}</span>}
                    </Link>
                </section>

                <nav className="hm-actions" aria-label="Quick actions">
                    {QUICK_ACTIONS.map(({ to, label, icon: Icon, cls }) => (
                        <Link key={to} to={to} className={`hm-action ${cls}`} onClick={cls === 'note' ? primeKeyboard : undefined}>
                            <span className="hm-action-icon" aria-hidden="true">
                                <Icon />
                            </span>
                            <span className="hm-action-label">{label}</span>
                        </Link>
                    ))}
                </nav>

                <InstallCard />

                <div className="hm-grid">
                    {/* ------------------------------------------------ agents: only when something is going on */}
                    {desk && desk.questions.length + desk.working.length + desk.queued.length > 0 && (
                        <Card title={desk.questions.length ? 'Agents need you' : 'Agents'} icon={Robot} to="/agents" linkLabel="Agent Desk">
                            {deskError && <p className="hm-error" role="alert">{deskError}</p>}
                            {desk.questions.slice(0, 2).map((q) => (
                                <div key={q._id} style={{ marginBottom: 8 }}>
                                    <QuestionCard question={q} onAnswered={() => { setDeskError(null); loadAgents(); }} onError={(message) => { setDeskError(message); loadAgents(); }} />
                                </div>
                            ))}
                            <p className="hm-empty">
                                {[
                                    desk.questions.length > 2 && `${desk.questions.length - 2} more question${desk.questions.length === 3 ? '' : 's'}`,
                                    desk.working.length > 0 && `${desk.working.length} in progress`,
                                    desk.queued.length > 0 && `${desk.queued.length} waiting`,
                                ].filter(Boolean).join(' · ')}
                            </p>
                        </Card>
                    )}

                    {/* ------------------------------------------------ reminders */}
                    <Card title="Reminders" icon={BellFill} to="/notesv2?view=reminders" className={due.overdue ? 'hm-attention' : ''}>
                        {reminders.items === null ? (
                            reminders.error ? <p className="hm-error">{reminders.error}</p> : <Skeleton />
                        ) : !due.timed.length && !due.places.length ? (
                            <p className="hm-empty">Nothing coming up. <Link to="/notesv2?view=reminders&new=1">Set a reminder</Link></p>
                        ) : (
                            <ul className="hm-list">
                                {due.timed.map((r) => {
                                    const overdue = new Date(r.date) < now;
                                    return (
                                        <li key={r._id} className={`hm-rem ${overdue ? 'overdue' : ''}`}>
                                            <button
                                                type="button"
                                                className="hm-rem-done"
                                                disabled={busyId === r._id}
                                                onClick={() => doneReminder(r)}
                                                aria-label={`Done: ${r.description || noteTitle(r.note)}`}
                                                title="Done"
                                            >
                                                <CheckLg aria-hidden="true" />
                                            </button>
                                            <button type="button" className="hm-rem-main" onClick={() => history.push(r.note ? `/notesv2?note=${r.note._id}` : '/notesv2?view=reminders')}>
                                                <span className="hm-rem-text">{r.description || noteTitle(r.note)}</span>
                                                <span className="hm-rem-when">
                                                    {reminderWhen(r, now)} · <em>{formatRelative(r.date, now)}</em>
                                                </span>
                                            </button>
                                        </li>
                                    );
                                })}
                                {due.places.map((r) => (
                                    <li key={r._id} className="hm-rem place">
                                        <span className="hm-rem-pin" aria-hidden="true">
                                            <GeoAltFill />
                                        </span>
                                        <button type="button" className="hm-rem-main" onClick={() => history.push('/notesv2?view=reminders')}>
                                            <span className="hm-rem-text">{r.description || noteTitle(r.note)}</span>
                                            <span className="hm-rem-when">When you get to {r.location.name}</span>
                                        </button>
                                    </li>
                                ))}
                                {due.more > 0 && (
                                    <li className="hm-more">
                                        <Link to="/notesv2?view=reminders">{due.more} more</Link>
                                    </li>
                                )}
                            </ul>
                        )}
                    </Card>

                    {/* ------------------------------------------------ discover */}
                    {discover && (
                        <Card title="Discover" icon={Newspaper} to="/discover" linkLabel={discover.unread ? `${discover.unread} new` : 'Open'}>
                            <DiscoverTeaser page={discover.page} />
                        </Card>
                    )}

                    {/* ------------------------------------------------ this month */}
                    <Card title="This month" icon={Wallet2} to="/expensetracker" linkLabel="Expenses">
                        {month.summary === null && !month.error ? (
                            <Skeleton />
                        ) : month.error && !thisMonth ? (
                            <p className="hm-error">{month.error}</p>
                        ) : (
                            <>
                                <div className="hm-tiles">
                                    <div className="hm-tile">
                                        <span className="hm-tile-label">Spent</span>
                                        <span className="hm-tile-value">{formatINR(thisMonth.spent)}</span>
                                        <span className="hm-tile-sub">
                                            {thisMonth.change === null
                                                ? `${thisMonth.count} expense${thisMonth.count === 1 ? '' : 's'}`
                                                : `${Math.abs(Math.round(thisMonth.change))}% ${thisMonth.change >= 0 ? 'more' : 'less'} than last month`}
                                        </span>
                                    </div>
                                    <div className="hm-tile">
                                        <span className="hm-tile-label">Invested</span>
                                        <span className="hm-tile-value invest">{formatINR(thisMonth.invested)}</span>
                                        {thisMonth.top && (
                                            <span className="hm-tile-sub">
                                                Most on {thisMonth.top.category}: {formatINR(thisMonth.top.total)}
                                            </span>
                                        )}
                                    </div>
                                </div>
                                {thisMonth.budget && (
                                    <div className="hm-budget">
                                        <div className="hm-budget-row">
                                            <span>Budget</span>
                                            <span>
                                                {formatINR(thisMonth.budget.used)} <span className="hm-muted">of {formatINR(thisMonth.budget.limit)}</span>
                                            </span>
                                        </div>
                                        <div
                                            className="hm-progress"
                                            role="progressbar"
                                            aria-valuemin={0}
                                            aria-valuemax={100}
                                            aria-valuenow={Math.round(Math.min(thisMonth.budget.used / thisMonth.budget.limit, 1) * 100)}
                                        >
                                            <span
                                                className={`hm-progress-fill ${thisMonth.budget.used > thisMonth.budget.limit ? 'over' : thisMonth.budget.used / thisMonth.budget.limit >= 0.8 ? 'warn' : ''}`}
                                                style={{ width: `${Math.min(thisMonth.budget.used / thisMonth.budget.limit, 1) * 100}%` }}
                                            />
                                        </div>
                                    </div>
                                )}
                                {drafts && drafts.length > 0 && (
                                    <Link to="/expensetracker" className="hm-drafts">
                                        <span>
                                            {drafts.length} draft{drafts.length === 1 ? '' : 's'} from Gmail waiting for a yes or no
                                        </span>
                                        <ArrowRight aria-hidden="true" />
                                    </Link>
                                )}
                            </>
                        )}
                    </Card>

                    {/* ------------------------------------------------ notes */}
                    <Card title="Notes" icon={JournalText} to="/notesv2" linkLabel="All notes" className="hm-notes">
                        {notes.items === null ? (
                            notes.error ? <p className="hm-error">{notes.error}</p> : <Skeleton lines={4} />
                        ) : !noteLists.total ? (
                            <p className="hm-empty">No notes yet. <Link to="/notesv2?new=1" onClick={primeKeyboard}>Write the first one</Link></p>
                        ) : (
                            <ul className="hm-list">
                                {[...noteLists.pinned, ...noteLists.recent].map((n) => (
                                    <li key={n._id}>
                                        <button type="button" className="hm-note" onClick={() => openNote(n)}>
                                            <span className="hm-note-icon" aria-hidden="true">
                                                {n.pinned ? <PinAngleFill /> : <JournalText />}
                                            </span>
                                            <span className="hm-note-text">
                                                <span className="hm-note-title">{noteTitle(n)}</span>
                                                <span className="hm-note-preview">{plainText(n.content).slice(0, 90) || 'Empty note'}</span>
                                            </span>
                                            <span className="hm-note-time">{editedLabel(n.updatedAt || n.createdAt, now)}</span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </Card>

                    {/* ------------------------------------------------ my apps */}
                    {apps.length > 0 && (
                        <Card title="My apps" icon={Window} to="/apps" linkLabel="All apps">
                            <div className="hub-in-sheet hm-apps">
                                {apps.slice(0, 3).map((a) => <AppLink key={a._id} app={a} />)}
                            </div>
                        </Card>
                    )}

                    {/* ------------------------------------------------ portfolio */}
                    <Card title="Portfolio" icon={PiggyBank} to="/stock/portfolio" linkLabel="Portfolio">
                        {portfolio.loading ? (
                            <Skeleton />
                        ) : portfolio.error ? (
                            <p className="hm-error">{portfolio.error}</p>
                        ) : !portfolio.count ? (
                            <p className="hm-empty">No holdings yet. <Link to="/stock/portfolio">Add a stock</Link></p>
                        ) : (
                            <div className="hm-tiles">
                                <div className="hm-tile">
                                    <span className="hm-tile-label">Current value</span>
                                    <span className="hm-tile-value">{formatINR(portfolio.overall.currentValue)}</span>
                                    <span className="hm-tile-sub">{portfolio.count} holding{portfolio.count === 1 ? '' : 's'}</span>
                                </div>
                                <div className="hm-tile">
                                    <span className="hm-tile-label">Today</span>
                                    <span className={`hm-tile-value ${portfolio.overall.totalDayPAndL >= 0 ? 'up' : 'down'}`}>
                                        <GraphUpArrow aria-hidden="true" /> {portfolio.overall.totalDayPAndL >= 0 ? '+' : ''}
                                        {formatINR(portfolio.overall.totalDayPAndL)}
                                    </span>
                                    {portfolio.overall.topGainer && (
                                        <span className="hm-tile-sub">
                                            Top: {portfolio.overall.topGainer.name} {portfolio.overall.topGainer.percentage}%
                                        </span>
                                    )}
                                </div>
                            </div>
                        )}
                    </Card>
                </div>
            </main>
        </div>
    );
};

export default Home;
