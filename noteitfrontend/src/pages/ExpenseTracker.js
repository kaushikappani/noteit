import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useHistory, useLocation } from 'react-router-dom';
import Header from '../components/Header';
import axios from 'axios';
import Snackbar from '@mui/material/Snackbar';
import { Container } from 'react-bootstrap';
import 'chart.js/auto';
import './Expense.css';
import '../components/expenses/expenses.css';
import { PlusCircle } from 'react-bootstrap-icons';
import AddExpense from '../components/AddExpense';
import Notification from '../components/Notification';
import ExpenseAnalysis from '../components/ExpenseAnalysis';
import { MonthStrip, YearPager } from '../components/expenses/YearNavigator';
import MonthSummaryCard from '../components/expenses/MonthSummaryCard';
import CategoryBreakdown from '../components/expenses/CategoryBreakdown';
import SpendCalendar from '../components/expenses/SpendCalendar';
import TopExpenses from '../components/expenses/TopExpenses';
import TransactionList from '../components/expenses/TransactionList';
import YearComparison from '../components/expenses/YearComparison';
import IncomeVsSpending from '../components/expenses/IncomeVsSpending';
import { RecurringPayments, WeekdayPattern, YearByYear } from '../components/expenses/YearInsights';
import { Card, Segmented } from '../components/expenses/ui';
import useBudgets from '../components/expenses/useBudgets';
import useRecurring from '../components/expenses/useRecurring';
import RecurringCard from '../components/expenses/RecurringCard';
import ExportControl from '../components/expenses/ExportControl';
import GmailConnect from '../components/expenses/GmailConnect';
import PendingDrafts from '../components/expenses/PendingDrafts';
import useRefreshOnReturn from '../utils/useRefreshOnReturn';
import PullToRefresh from '../components/PullToRefresh';
import {
    acceptDraft as acceptDraftRequest, declineDraft as declineDraftRequest, getDrafts, getGmailStatus, gmailResultMessage,
    readGmailResult, stripGmailQuery, syncGmail,
} from '../components/expenses/gmailApi';
import {
    amountOf, categoryOf, categoryTotals, formatINR, INVESTMENTS, isInvestment, localTimezone, prepareIncome, prepareYear,
    projectMonth, sumCost,
} from '../components/expenses/expenseUtils';

const TIMEZONE = localTimezone();
const EMPTY_FILTERS = { query: '', category: '', day: null, scope: 'month' };

// Gmail drafts: sync on open when the last sync is older than this; poll while the server syncs.
const AUTO_SYNC_AFTER_MS = 30 * 60 * 1000;
const POLL_EVERY_MS = 4000;
const POLL_FOR_MS = 2 * 60 * 1000;
const UNDO_MS = 5000;

const errorMessage = (e) => (e && e.response && e.response.data && e.response.data.message) || (e && e.message) || 'Something went wrong';

const shouldAutoSync = (s) => {
    if (!s.connected || s.status !== 'active' || !s.modelReady || s.syncing) return false;
    const last = s.lastSyncAt ? new Date(s.lastSyncAt).getTime() : NaN;
    return !Number.isFinite(last) || Date.now() - last > AUTO_SYNC_AFTER_MS;
};

const insertAt = (list, index, item) => {
    const next = list.slice();
    next.splice(Math.min(Math.max(index, 0), next.length), 0, item);
    return next;
};

let toastSeq = 0;

const buttonStyle = {
    borderRadius: "100%",
    height: "60px",
    width: "60px",
    position: "fixed",
    bottom: "20px",
    right: "20px",
    zIndex: "1000",
};

const ExpenseTracker = () => {
    const today = useMemo(() => new Date(), []);
    const currentYear = today.getFullYear();

    const [user, setUser] = useState();
    const [alert, setAlert] = useState({ open: false, type: "success", message: "" });
    const [year, setYear] = useState(currentYear);
    const [month, setMonth] = useState(today.getMonth());
    const [view, setView] = useState('month');
    // The year currently on screen; while another year loads, it stays visible (dimmed).
    const [data, setData] = useState({ year: null, expenses: [], summary: null, summaryError: null });
    const [yearsIndex, setYearsIndex] = useState(null);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState(null);
    const [filters, setFilters] = useState(EMPTY_FILTERS);
    const [deletingId, setDeletingId] = useState(null);
    const [showAnalysis, setShowAnalysis] = useState(false);
    const [budgets, saveBudgets] = useBudgets(user && (user._id || user.email));
    // Bumped whenever expenses change, so server-derived views (recurring payments) reload.
    const [dataVersion, setDataVersion] = useState(0);
    // Gmail drafts. `gmail` stays null when the feature is off, which hides all of it.
    const [gmail, setGmail] = useState(null);
    const [drafts, setDrafts] = useState([]);
    const [acceptingId, setAcceptingId] = useState(null);
    const [syncRequesting, setSyncRequesting] = useState(false);
    const [toast, setToast] = useState(null);

    const history = useHistory();
    const location = useLocation();
    const cache = useRef({});
    const latestRequest = useRef(0);
    const transactionsRef = useRef(null);
    const mounted = useRef(true);
    const poll = useRef(null);
    // A declined draft waits here while its Undo toast is up; the DELETE goes out when the toast closes.
    const pendingDecline = useRef(null);

    const loadYear = useCallback(async (targetYear, force = false) => {
        const requestId = latestRequest.current + 1;
        latestRequest.current = requestId;

        if (!force && cache.current[targetYear]) {
            setData(cache.current[targetYear]);
            setLoadError(null);
            setLoading(false);
            return;
        }

        setLoading(true);
        const config = { withCredentials: true, params: { year: targetYear, tz: TIMEZONE } };
        const [expensesResult, summaryResult, incomeResult] = await Promise.allSettled([
            axios.get("/api/expenses", config),
            axios.get("/api/expenses/summary", config),
            axios.get("/api/income", config),
        ]);
        if (requestId !== latestRequest.current) return; // a newer year was requested meanwhile

        setLoading(false);
        if (expensesResult.status === 'rejected') {
            setLoadError(errorMessage(expensesResult.reason));
            setData({ year: targetYear, expenses: [], summary: null, summaryError: null });
            return;
        }

        const entry = {
            year: targetYear,
            expenses: Array.isArray(expensesResult.value.data) ? expensesResult.value.data : [],
            // Income failing to load only hides the income figures; the expenses still show.
            incomes: incomeResult.status === 'fulfilled' && Array.isArray(incomeResult.value.data) ? incomeResult.value.data : [],
            summary: summaryResult.status === 'fulfilled' ? summaryResult.value.data : null,
            summaryError: summaryResult.status === 'rejected' ? errorMessage(summaryResult.reason) : null,
        };
        if (entry.summary) {
            cache.current[targetYear] = entry;
            setYearsIndex(entry.summary.years || []);
        }
        setLoadError(null);
        setData(entry);
    }, []);

    const refresh = useCallback(() => {
        cache.current = {};
        setDataVersion((v) => v + 1);
        return loadYear(year, true); // pull-to-refresh keeps its spinner until this settles
    }, [loadYear, year]);

    // Back in the app after a while: pick up expenses added elsewhere (Gmail, Telegram, a receipt
    // on another device). Phones have no header refresh button any more.
    useRefreshOnReturn(refresh);

    useEffect(() => {
        const fetchUser = async () => {
            try {
                const { data: info } = await axios.get("/api/users/info", { withCredentials: true });
                setUser(info);
            } catch (e) {
                setAlert({ open: true, type: "warning", message: errorMessage(e) });
            }
        };
        fetchUser();
    }, []);

    useEffect(() => {
        loadYear(year);
    }, [year, loadYear]);

    // ─── Gmail drafts ───
    const showToast = useCallback((t) => setToast({ id: ++toastSeq, ...t }), []);

    const loadDrafts = useCallback(async () => {
        try {
            const list = await getDrafts();
            if (!mounted.current) return;
            const held = pendingDecline.current && pendingDecline.current.draft._id;
            setDrafts(list.filter((d) => d && d._id && d._id !== held));
        } catch (e) {
            // keep whatever is on screen
        }
    }, []);

    const stopPolling = () => {
        if (poll.current) clearTimeout(poll.current.timer);
        poll.current = null;
    };

    // While the server syncs, re-read its status every few seconds; reload drafts when it's done.
    const pollWhileSyncing = useCallback(() => {
        if (poll.current) clearTimeout(poll.current.timer);
        const run = { timer: null, until: Date.now() + POLL_FOR_MS };
        poll.current = run;
        const tick = async () => {
            let s = null;
            try {
                s = await getGmailStatus();
            } catch (e) {
                s = null;
            }
            if (!mounted.current || poll.current !== run) return;
            if (s) setGmail(s.enabled ? s : null);
            if (s && s.syncing && Date.now() < run.until) {
                run.timer = setTimeout(tick, POLL_EVERY_MS);
                return;
            }
            poll.current = null;
            loadDrafts();
        };
        run.timer = setTimeout(tick, POLL_EVERY_MS);
    }, [loadDrafts]);

    const requestSync = useCallback(async ({ quiet = false } = {}) => {
        setSyncRequesting(true);
        try {
            await syncGmail();
            if (!mounted.current) return;
            setGmail((g) => (g ? { ...g, syncing: true } : g));
            pollWhileSyncing();
        } catch (e) {
            if (!mounted.current || quiet) return;
            const status = e.response && e.response.status;
            const data = (e.response && e.response.data) || {};
            if (status === 429) {
                const wait = Number(data.retryAfterSeconds);
                showToast({ message: data.message || `Synced a moment ago. Try again${wait > 0 ? ` in ${Math.ceil(wait)}s` : ' shortly'}.` });
            } else {
                showToast({ message: errorMessage(e), type: 'error' });
            }
            if (status === 409) {
                getGmailStatus().then((s) => mounted.current && setGmail(s.enabled ? s : null)).catch(() => {});
            }
        } finally {
            if (mounted.current) setSyncRequesting(false);
        }
    }, [pollWhileSyncing, showToast]);

    const commitDecline = useCallback(() => {
        const pending = pendingDecline.current;
        if (!pending) return;
        pendingDecline.current = null;
        declineDraftRequest(pending.draft._id, { ignoreSender: pending.ignoreSender }).catch((e) => {
            if (!mounted.current || (e.response && e.response.status === 404)) return; // gone already
            setDrafts((ds) => (ds.some((d) => d._id === pending.draft._id) ? ds : insertAt(ds, pending.index, pending.draft)));
            showToast({ message: `Couldn't decline: ${errorMessage(e)}`, type: 'error' });
        });
    }, [showToast]);

    // The Undo toast closed (timed out, dismissed or replaced by another toast) → decline for real.
    useEffect(() => {
        const pending = pendingDecline.current;
        if (pending && (!toast || toast.id !== pending.toastId)) commitDecline();
    }, [toast, commitDecline]);

    const undoDecline = () => {
        const pending = pendingDecline.current;
        if (!pending) return;
        pendingDecline.current = null;
        setDrafts((ds) => (ds.some((d) => d._id === pending.draft._id) ? ds : insertAt(ds, pending.index, pending.draft)));
    };

    const declineDraft = (draft, { ignoreSender = false } = {}) => {
        commitDecline(); // one undo at a time: an earlier decline goes through now
        const index = drafts.findIndex((d) => d._id === draft._id);
        if (index === -1) return;
        setDrafts((ds) => ds.filter((d) => d._id !== draft._id));
        const id = ++toastSeq;
        pendingDecline.current = { draft, index, ignoreSender: ignoreSender && !!draft.senderDomain, toastId: id };
        setToast({
            id,
            message: ignoreSender && draft.senderDomain ? `Declined. No more drafts from ${draft.senderDomain}` : 'Draft declined',
            action: { label: 'Undo', run: undoDecline },
        });
    };

    // Resolves to null on success, or an error message (the sheet shows it inline; a row tap gets a toast).
    const acceptDraft = async (draft, fields, { fromSheet = false } = {}) => {
        setAcceptingId(draft._id);
        try {
            const data = await acceptDraftRequest(draft._id, fields);
            setDrafts((ds) => ds.filter((d) => d._id !== draft._id));
            refresh();
            // An income draft comes back as { kind: 'income', income: { amount, … } }.
            const isIncomeSaved = !!(data && data.income);
            const saved = (data && (data.income || data.expense)) || {};
            const savedAmount = isIncomeSaved ? saved.amount : saved.cost;
            const cost = savedAmount !== undefined ? savedAmount : fields.cost !== undefined ? fields.cost : draft.cost;
            const category = saved.category || fields.category || draft.category;
            showToast({ message: `Added ${isIncomeSaved ? 'income ' : ''}${formatINR(cost, true)}${category ? ` · ${category}` : ''}` });
            return null;
        } catch (e) {
            if (e.response && e.response.status === 404) {
                setDrafts((ds) => ds.filter((d) => d._id !== draft._id));
                showToast({ message: 'That draft was already handled.', type: 'error' });
                return null;
            }
            const message = errorMessage(e);
            if (!fromSheet) showToast({ message, type: 'error' });
            return message;
        } finally {
            if (mounted.current) setAcceptingId(null);
        }
    };

    // On open: Gmail status, drafts, the ?gmail= result of a linking round-trip, and a sync if it's stale.
    useEffect(() => {
        mounted.current = true;
        const result = readGmailResult(location.search);
        if (result) stripGmailQuery(history, location);

        (async () => {
            let s = null;
            try {
                s = await getGmailStatus();
            } catch (e) {
                s = null;
            }
            if (!mounted.current) return;
            if (result) showToast(gmailResultMessage(result, s && s.mailbox));
            if (!s || !s.enabled) return;
            setGmail(s);
            loadDrafts();
            if (s.syncing) pollWhileSyncing();
            else if (shouldAutoSync(s)) requestSync({ quiet: true });
        })();

        return () => {
            mounted.current = false;
            stopPolling();
            commitDecline();
        };
        // Once per visit; stripping the query changes `location`, which must not re-run this.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // ─── Navigation ───
    const changeYear = (nextYear) => {
        setYear(nextYear);
        if (nextYear === currentYear && month > today.getMonth()) setMonth(today.getMonth());
        setFilters((f) => ({ ...f, day: null }));
    };

    const selectMonth = (index) => {
        setMonth(index);
        setView('month');
        setFilters((f) => ({ ...f, day: null }));
    };

    const goToToday = () => {
        setYear(currentYear);
        setMonth(today.getMonth());
        setView('month');
        setFilters((f) => ({ ...f, day: null }));
    };

    const scrollToTransactions = () => {
        if (transactionsRef.current && transactionsRef.current.scrollIntoView) {
            transactionsRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    };

    const selectDay = (day) => {
        setFilters((f) => ({ ...f, day }));
        if (day) scrollToTransactions();
    };

    const selectCategory = (category) => {
        setFilters((f) => ({ ...f, category, day: null }));
        scrollToTransactions();
    };

    const removeExpense = async (expense) => {
        if (!window.confirm(`Delete "${expense.description || 'this expense'}" (${formatINR(expense.cost, true)})?`)) return;
        setDeletingId(expense._id);
        try {
            await axios.delete(`/api/expenses/remove/${expense._id}`, { withCredentials: true });
            setAlert({ open: true, type: "success", message: "Removed!" });
            refresh();
        } catch (e) {
            setAlert({ open: true, type: "warning", message: errorMessage(e) });
        } finally {
            setDeletingId(null);
        }
    };

    const removeIncome = async (income) => {
        if (!window.confirm(`Delete income "${income.description || income.category}" (+${formatINR(amountOf(income), true)})?`)) return;
        setDeletingId(income._id);
        try {
            await axios.delete(`/api/income/remove/${income._id}`, { withCredentials: true });
            setAlert({ open: true, type: "success", message: "Removed!" });
            refresh();
        } catch (e) {
            setAlert({ open: true, type: "warning", message: errorMessage(e) });
        } finally {
            setDeletingId(null);
        }
    };

    // ─── Derived data for the year on screen ───
    const shownYear = data.year;
    const summary = data.summary;
    const prepared = useMemo(
        () => (data.year === null ? null : prepareYear(data.expenses, data.year)),
        [data]
    );
    const preparedIncome = useMemo(
        () => (data.year === null ? null : prepareIncome(data.incomes, data.year)),
        [data]
    );
    const monthIncomeItems = useMemo(() => (preparedIncome ? preparedIncome.months[month].items : []), [preparedIncome, month]);
    const monthIncome = preparedIncome ? preparedIncome.months[month].total : 0;
    const yearIncome = preparedIncome && shownYear === year ? preparedIncome.total : 0;
    // "Add income" links open the add sheet already on Income.
    const addIncomeButton = (
        <AddExpense fetchExpenses={refresh} initialKind="income">
            <button type="button" className="xp-chip xp-chip-income">+ Add income</button>
        </AddExpense>
    );

    const dataYears = (yearsIndex || []).map((y) => y.year);
    const minYear = yearsIndex ? Math.min(currentYear, ...(dataYears.length ? dataYears : [currentYear])) : 1970;
    const maxYear = Math.max(currentYear, ...dataYears);

    const yearSpent = prepared && shownYear === year ? prepared.months.reduce((s, m) => s + m.spent, 0) : 0;
    const yearInvested = prepared && shownYear === year ? prepared.months.reduce((s, m) => s + m.invested, 0) : 0;

    const monthItems = useMemo(() => (prepared ? prepared.months[month].items : []), [prepared, month]);
    const previousMonth = useMemo(() => {
        if (!prepared) return { spent: null, byCategory: null };
        if (month > 0) {
            const prev = prepared.months[month - 1];
            const byCategory = {};
            categoryTotals(prev.items).forEach((c) => { byCategory[c.category] = c.total; });
            return { spent: prev.spent, byCategory };
        }
        // January compares with December of the previous year, which only the summary has.
        if (summary && summary.previous) {
            const december = summary.previous.months[11];
            return { spent: december.spent, byCategory: december.byCategory };
        }
        return { spent: null, byCategory: null };
    }, [prepared, month, summary]);

    const lastYearSameMonth = summary && summary.previous ? summary.previous.months[month].spent : null;

    const budget = useMemo(() => {
        if (!prepared) return null;
        const limit = Object.entries(budgets)
            .filter(([c]) => c !== INVESTMENTS)
            .reduce((s, [, v]) => s + v, 0);
        if (!limit) return null;
        const budgeted = monthItems.filter((e) => !isInvestment(e) && budgets[categoryOf(e)]);
        return {
            limit,
            used: sumCost(budgeted),
            projected: projectMonth(budgeted, shownYear, month, today).projected,
        };
    }, [budgets, monthItems, prepared, shownYear, month, today]);

    const isCurrentYearShown = shownYear === currentYear;
    const recurringAsOf = isCurrentYearShown ? today : new Date(shownYear, 11, 31);
    // The server's recurring card is about now ("upcoming this month"): it shows for the current
    // month, and for the current year in the year view. Past years keep the in-page summary.
    const isCurrentMonthShown = isCurrentYearShown && month === today.getMonth();
    const showRecurringCard = !!prepared && (view === 'month' ? isCurrentMonthShown : isCurrentYearShown);
    const recurring = useRecurring(TIMEZONE, showRecurringCard, dataVersion);
    const recurringCard = (
        <RecurringCard
            data={recurring.data}
            loading={recurring.loading}
            error={recurring.error}
            onRetry={() => setDataVersion((v) => v + 1)}
            today={today}
        />
    );
    const atToday = year === currentYear && month === today.getMonth() && view === 'month';

    return (
        <div className="expense-tracker xp-page">
            <Notification alert={alert} setAlert={setAlert} />

            <Container style={{ padding: "0px" }}>
                <Header page="expense" user={user} loading={loading} fetchNotes={refresh} />
                <PullToRefresh onRefresh={refresh} />

                <div className="xp-wrap">
                    {gmail && (
                        <>
                            <GmailConnect status={gmail} syncRequesting={syncRequesting} onSync={() => requestSync()} />
                            <PendingDrafts drafts={drafts} acceptingId={acceptingId} onAccept={acceptDraft} onDecline={declineDraft} />
                        </>
                    )}

                    <YearPager
                        year={year}
                        minYear={minYear}
                        maxYear={maxYear}
                        spent={yearSpent}
                        invested={yearInvested}
                        income={yearIncome}
                        onChange={changeYear}
                        onToday={goToToday}
                        isToday={atToday}
                        loading={loading}
                    />

                    <div className="xp-viewbar">
                        <Segmented
                            label="View"
                            value={view}
                            onChange={setView}
                            options={[{ value: 'month', label: 'Month' }, { value: 'year', label: 'Year' }]}
                        />
                        <ExportControl year={year} tz={TIMEZONE} />
                    </div>

                    {prepared && (
                        <MonthStrip
                            year={shownYear}
                            month={view === 'month' ? month : -1}
                            months={prepared.months}
                            today={today}
                            onSelect={selectMonth}
                        />
                    )}

                    {loadError && (
                        <div className="xp-error" role="alert">
                            Couldn't load {year}: {loadError}
                            <button type="button" className="xp-chip" onClick={refresh}>Retry</button>
                        </div>
                    )}

                    {!prepared ? (
                        <Card><p className="xp-empty">Loading your expenses…</p></Card>
                    ) : (
                        <div className={`xp-content ${loading ? 'xp-stale' : ''}`} aria-busy={loading}>
                            {view === 'month' ? (
                                <>
                                    <MonthSummaryCard
                                        year={shownYear}
                                        month={month}
                                        items={monthItems}
                                        today={today}
                                        prevMonthSpent={previousMonth.spent}
                                        lastYearSpent={lastYearSameMonth}
                                        budget={budget}
                                        income={monthIncome}
                                        incomeAction={addIncomeButton}
                                    />
                                    <div className="xp-grid">
                                        <CategoryBreakdown
                                            month={month}
                                            items={monthItems}
                                            prevByCategory={previousMonth.byCategory}
                                            budgets={budgets}
                                            onSaveBudgets={saveBudgets}
                                            onSelectCategory={selectCategory}
                                        />
                                        <SpendCalendar
                                            year={shownYear}
                                            month={month}
                                            items={monthItems}
                                            today={today}
                                            selectedDay={filters.day}
                                            onSelectDay={selectDay}
                                        />
                                    </div>
                                    {showRecurringCard && recurringCard}
                                    <TopExpenses items={monthItems} />
                                    <div ref={transactionsRef} className="xp-anchor">
                                        <TransactionList
                                            year={shownYear}
                                            month={month}
                                            monthItems={monthItems}
                                            yearItems={prepared.items}
                                            monthIncome={monthIncomeItems}
                                            yearIncome={preparedIncome ? preparedIncome.items : []}
                                            filters={filters}
                                            onFiltersChange={setFilters}
                                            onDelete={removeExpense}
                                            onDeleteIncome={removeIncome}
                                            deletingId={deletingId}
                                        />
                                    </div>
                                </>
                            ) : (
                                <>
                                    {summary ? (
                                        <>
                                            <YearComparison summary={summary} today={today} onSelectMonth={selectMonth} />
                                            <IncomeVsSpending summary={summary} today={today} onSelectMonth={selectMonth} addIncome={addIncomeButton} />
                                        </>
                                    ) : (
                                        <Card title="Year comparison">
                                            <p className="xp-empty">
                                                Couldn't load the comparison{data.summaryError ? `: ${data.summaryError}` : ''}.{' '}
                                                <button type="button" className="xp-chip" onClick={refresh}>Retry</button>
                                            </p>
                                        </Card>
                                    )}
                                    <div className="xp-grid">
                                        {showRecurringCard
                                            ? recurringCard
                                            : <RecurringPayments items={prepared.items} asOf={recurringAsOf} isCurrentYear={isCurrentYearShown} />}
                                        <WeekdayPattern items={prepared.items} year={shownYear} today={today} />
                                    </div>
                                    <TopExpenses items={prepared.items} title={`Biggest spends of ${shownYear}`} />
                                    {summary && (
                                        <YearByYear years={summary.years} year={shownYear} currentYear={currentYear} onSelectYear={changeYear} />
                                    )}
                                </>
                            )}
                        </div>
                    )}
                </div>

                <button
                    type="button"
                    className="analysis-trigger-btn"
                    onClick={() => setShowAnalysis(true)}
                    title="Financial analysis"
                    aria-label="Open financial analysis"
                >
                    📊
                </button>

                <AddExpense fetchExpenses={refresh}>
                    <button type="button" style={buttonStyle} className="btn btn-success" aria-label="Add expense" title="Add expense">
                        <PlusCircle size={22} />
                    </button>
                </AddExpense>
            </Container>

            <ExpenseAnalysis
                open={showAnalysis}
                onClose={() => setShowAnalysis(false)}
                tz={TIMEZONE}
                dataVersion={dataVersion}
                addIncome={addIncomeButton}
            />

            {/* Gmail draft messages (Undo after a decline). Sits above the floating buttons on phones. */}
            <Snackbar
                key={toast ? toast.id : 'none'}
                open={!!toast}
                autoHideDuration={toast && toast.action ? UNDO_MS : 3500}
                onClose={(e, reason) => {
                    if (reason !== 'clickaway') setToast(null);
                }}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
                className="xp-toast-wrap"
                ContentProps={{ className: `xp-toast ${toast && toast.type === 'error' ? 'error' : ''}` }}
                message={toast && toast.message}
                action={
                    toast && toast.action ? (
                        <button
                            type="button"
                            className="xp-toast-action"
                            onClick={() => {
                                const run = toast.action.run;
                                run();
                                setToast(null);
                            }}
                        >
                            {toast.action.label}
                        </button>
                    ) : null
                }
            />
        </div>
    );
};

export default ExpenseTracker;
