import React, { useEffect, useMemo, useState } from 'react';
import { Search, Trash, X } from 'react-bootstrap-icons';
import { Card, CategoryDot, Segmented } from './ui';
import {
    amountOf, categoryOf, costOf, formatDay, formatINR, INVESTMENTS, isIncome, MONTHS_LONG, sumAmount, sumCost,
} from './expenseUtils';

const PAGE = 150;

const matches = (e, q) => {
    if (!q) return true;
    const needle = q.toLowerCase();
    return (
        String(e.description || '').toLowerCase().includes(needle) ||
        categoryOf(e).toLowerCase().includes(needle) ||
        (isIncome(e) && 'income'.includes(needle)) ||
        String(isIncome(e) ? e.amount : e.cost).includes(needle.replace(/[₹,+\s]/g, ''))
    );
};

// Newest first; expenses and income each arrive sorted, so this is a merge.
const mergeByDate = (a, b) => {
    if (!b.length) return a;
    if (!a.length) return b;
    const out = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
        if (j >= b.length || (i < a.length && a[i]._date >= b[j]._date)) out.push(a[i++]);
        else out.push(b[j++]);
    }
    return out;
};

/**
 * Expenses and income of the month (or year), newest first. Income rows are green with a + sign
 * and never count towards the spent totals.
 */
const TransactionList = ({
    year, month, monthItems, yearItems, monthIncome = [], yearIncome = [], filters, onFiltersChange, onDelete, onDeleteIncome, deletingId,
}) => {
    const [limit, setLimit] = useState(PAGE);
    const { query, category, day, scope } = filters;
    const set = (patch) => onFiltersChange({ ...filters, ...patch });

    useEffect(() => { setLimit(PAGE); }, [year, month, query, category, day, scope]);

    const base = useMemo(() => {
        const all = scope === 'year' && !day ? mergeByDate(yearItems, yearIncome) : mergeByDate(monthItems, monthIncome);
        return day ? all.filter((e) => e._date.getDate() === day) : all;
    }, [day, scope, monthItems, yearItems, monthIncome, yearIncome]);

    const categories = useMemo(
        () => Array.from(new Set(base.map(categoryOf))).sort(),
        [base]
    );

    const filtered = useMemo(
        () => base.filter((e) => (!category || categoryOf(e) === category) && matches(e, query.trim())),
        [base, category, query]
    );

    const groups = useMemo(() => {
        const out = [];
        filtered.slice(0, limit).forEach((e) => {
            const key = e._date.toDateString();
            let g = out[out.length - 1];
            if (!g || g.key !== key) {
                g = { key, date: e._date, items: [] };
                out.push(g);
            }
            g.items.push(e);
        });
        return out;
    }, [filtered, limit]);

    const expensesShown = filtered.filter((e) => !isIncome(e));
    const spentTotal = sumCost(expensesShown.filter((e) => categoryOf(e) !== INVESTMENTS));
    const investedTotal = sumCost(expensesShown.filter((e) => categoryOf(e) === INVESTMENTS));
    const incomeTotal = sumAmount(filtered.filter(isIncome));
    const scopeLabel = day
        ? formatDay(new Date(year, month, day))
        : scope === 'year' ? `all of ${year}` : `${MONTHS_LONG[month]} ${year}`;

    return (
        <Card
            className="xp-txn-card"
            title="Transactions"
            subtitle={`${filtered.length} in ${scopeLabel} · ${formatINR(spentTotal, true)} spent${investedTotal ? ` · ${formatINR(investedTotal, true)} invested` : ''}${incomeTotal ? ` · ${formatINR(incomeTotal, true)} income` : ''}`}
        >
            <div className="xp-txn-tools">
                <label className="xp-search">
                    <Search size={14} aria-hidden="true" />
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => set({ query: e.target.value })}
                        placeholder="Search description, category or amount"
                        aria-label="Search transactions"
                    />
                    {query && (
                        <button type="button" className="xp-search-clear" onClick={() => set({ query: '' })} aria-label="Clear search">
                            <X size={16} />
                        </button>
                    )}
                </label>
                {!day && (
                    <Segmented
                        size="sm"
                        label="Search scope"
                        value={scope}
                        onChange={(v) => set({ scope: v })}
                        options={[{ value: 'month', label: MONTHS_LONG[month].slice(0, 3) }, { value: 'year', label: `All ${year}` }]}
                    />
                )}
            </div>

            <div className="xp-chips" role="group" aria-label="Filter by category">
                {day && (
                    <button type="button" className="xp-chip active" onClick={() => set({ day: null })}>
                        {formatDay(new Date(year, month, day))} <X size={14} aria-label="Clear day filter" />
                    </button>
                )}
                <button type="button" className={`xp-chip ${!category ? 'active' : ''}`} onClick={() => set({ category: '' })}>All</button>
                {categories.map((c) => (
                    <button
                        key={c}
                        type="button"
                        className={`xp-chip ${category === c ? 'active' : ''}`}
                        onClick={() => set({ category: category === c ? '' : c })}
                    >
                        <CategoryDot category={c} /> {c}
                    </button>
                ))}
                {category && !categories.includes(category) && (
                    <button type="button" className="xp-chip active" onClick={() => set({ category: '' })}>
                        <CategoryDot category={category} /> {category} <X size={14} aria-label="Clear category filter" />
                    </button>
                )}
            </div>

            {groups.length === 0 ? (
                <p className="xp-empty">{base.length ? 'Nothing matches these filters.' : 'No transactions here yet. Tap + to add one.'}</p>
            ) : (
                <div className="xp-txn-groups">
                    {groups.map((g) => {
                        const dayIncome = sumAmount(g.items.filter(isIncome));
                        const daySpend = sumCost(g.items.filter((e) => !isIncome(e)));
                        return (
                            <div key={g.key} className="xp-txn-group">
                                <div className="xp-txn-day">
                                    <span>{formatDay(g.date)}</span>
                                    <span>
                                        {dayIncome > 0 && <span className="xp-income-text">+{formatINR(dayIncome, true)}</span>}
                                        {dayIncome > 0 && daySpend > 0 && ' · '}
                                        {(daySpend > 0 || !dayIncome) && formatINR(daySpend, true)}
                                    </span>
                                </div>
                                <ul>
                                    {g.items.map((e) => {
                                        const income = isIncome(e);
                                        const what = income ? 'income' : 'expense';
                                        return (
                                            <li key={`${what}-${e._id}`} className={`xp-txn-row ${income ? 'income' : ''} ${deletingId === e._id ? 'deleting' : ''}`}>
                                                <CategoryDot category={categoryOf(e)} />
                                                <span className="xp-txn-main">
                                                    <span className="xp-txn-desc">{e.description || (income ? categoryOf(e) : 'Untitled')}</span>
                                                    <span className="xp-txn-cat">{income ? `Income · ${categoryOf(e)}` : categoryOf(e)}</span>
                                                </span>
                                                <span className={`xp-txn-amt ${income ? 'xp-income-text' : categoryOf(e) === INVESTMENTS ? 'xp-invest-text' : ''}`}>
                                                    {income ? `+${formatINR(amountOf(e), true)}` : formatINR(costOf(e), true)}
                                                </span>
                                                <button
                                                    type="button"
                                                    className="xp-txn-del"
                                                    onClick={() => (income ? onDeleteIncome(e) : onDelete(e))}
                                                    disabled={deletingId === e._id}
                                                    aria-label={`Delete ${what} ${e.description || ''}`.trim()}
                                                    title="Delete"
                                                >
                                                    <Trash size={14} />
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        );
                    })}
                    {filtered.length > limit && (
                        <button type="button" className="xp-more-btn" onClick={() => setLimit((l) => l + PAGE)}>
                            Show {Math.min(PAGE, filtered.length - limit)} more
                        </button>
                    )}
                </div>
            )}
        </Card>
    );
};

export default TransactionList;
