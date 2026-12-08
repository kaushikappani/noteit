import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Header from '../components/Header';
import axios from 'axios';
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
import { RecurringPayments, WeekdayPattern, YearByYear } from '../components/expenses/YearInsights';
import { Card, Segmented } from '../components/expenses/ui';
import useBudgets from '../components/expenses/useBudgets';
import {
    categoryOf, categoryTotals, formatINR, INVESTMENTS, isInvestment, localTimezone, prepareYear, projectMonth, sumCost,
} from '../components/expenses/expenseUtils';

const TIMEZONE = localTimezone();
const EMPTY_FILTERS = { query: '', category: '', day: null, scope: 'month' };

const errorMessage = (e) => (e && e.response && e.response.data && e.response.data.message) || (e && e.message) || 'Something went wrong';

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

    const cache = useRef({});
    const latestRequest = useRef(0);
    const transactionsRef = useRef(null);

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
        const [expensesResult, summaryResult] = await Promise.allSettled([
            axios.get("/api/expenses", config),
            axios.get("/api/expenses/summary", config),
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
        loadYear(year, true);
    }, [loadYear, year]);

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

    // ─── Derived data for the year on screen ───
    const shownYear = data.year;
    const summary = data.summary;
    const prepared = useMemo(
        () => (data.year === null ? null : prepareYear(data.expenses, data.year)),
        [data]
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
    const atToday = year === currentYear && month === today.getMonth() && view === 'month';

    return (
        <div className="expense-tracker xp-page">
            <Notification alert={alert} setAlert={setAlert} />

            <Container style={{ padding: "0px" }}>
                <Header page="expense" user={user} loading={loading} fetchNotes={refresh} />

                <div className="xp-wrap">
                    <YearPager
                        year={year}
                        minYear={minYear}
                        maxYear={maxYear}
                        spent={yearSpent}
                        invested={yearInvested}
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
                                    <TopExpenses items={monthItems} />
                                    <div ref={transactionsRef} className="xp-anchor">
                                        <TransactionList
                                            year={shownYear}
                                            month={month}
                                            monthItems={monthItems}
                                            yearItems={prepared.items}
                                            filters={filters}
                                            onFiltersChange={setFilters}
                                            onDelete={removeExpense}
                                            deletingId={deletingId}
                                        />
                                    </div>
                                </>
                            ) : (
                                <>
                                    {summary ? (
                                        <YearComparison summary={summary} today={today} onSelectMonth={selectMonth} />
                                    ) : (
                                        <Card title="Year comparison">
                                            <p className="xp-empty">
                                                Couldn't load the comparison{data.summaryError ? `: ${data.summaryError}` : ''}.{' '}
                                                <button type="button" className="xp-chip" onClick={refresh}>Retry</button>
                                            </p>
                                        </Card>
                                    )}
                                    <div className="xp-grid">
                                        <RecurringPayments items={prepared.items} asOf={recurringAsOf} isCurrentYear={isCurrentYearShown} />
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
                    className="analysis-trigger-btn"
                    onClick={() => setShowAnalysis(true)}
                    title="Financial Analysis"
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
            />
        </div>
    );
};

export default ExpenseTracker;
