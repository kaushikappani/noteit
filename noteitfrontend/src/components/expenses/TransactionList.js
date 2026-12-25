import React, { useEffect, useMemo, useState } from 'react';
import useMediaQuery from '@mui/material/useMediaQuery';
import { Search, Trash, X } from 'react-bootstrap-icons';
import { Card, CategoryDot, Segmented } from './ui';
import { categoryOf, costOf, formatDay, formatINR, INVESTMENTS, MONTHS_LONG, sumCost } from './expenseUtils';

const PAGE = 150;
// Below the two-column layout (expenses.css, 992px) the rest of the month sits under this list, so an
// unfiltered list starts with the latest few and opens in full on request.
const PREVIEW = 15;
const STACKED = '(max-width: 991.98px)';

const matches = (e, q) => {
    if (!q) return true;
    const needle = q.toLowerCase();
    return (
        String(e.description || '').toLowerCase().includes(needle) ||
        categoryOf(e).toLowerCase().includes(needle) ||
        String(e.cost).includes(needle.replace(/[₹,\s]/g, ''))
    );
};

const TransactionList = ({ year, month, monthItems, yearItems, filters, onFiltersChange, onDelete, deletingId }) => {
    const [limit, setLimit] = useState(PAGE);
    const { query, category, day, scope } = filters;
    const set = (patch) => onFiltersChange({ ...filters, ...patch });

    const stacked = useMediaQuery(STACKED, { noSsr: true });
    const [expanded, setExpanded] = useState(false);

    useEffect(() => { setLimit(PAGE); }, [year, month, query, category, day, scope]);
    useEffect(() => { setExpanded(false); }, [year, month, scope]);

    const base = useMemo(() => {
        if (day) return monthItems.filter((e) => e._date.getDate() === day);
        return scope === 'year' ? yearItems : monthItems;
    }, [day, scope, monthItems, yearItems]);

    const categories = useMemo(
        () => Array.from(new Set(base.map(categoryOf))).sort(),
        [base]
    );

    const filtered = useMemo(
        () => base.filter((e) => (!category || categoryOf(e) === category) && matches(e, query.trim())),
        [base, category, query]
    );

    const narrowed = !!(query.trim() || category || day);
    // Folding away only a couple of rows would be sillier than showing them.
    const preview = stacked && !expanded && !narrowed && filtered.length > PREVIEW + 3;
    const visible = preview ? PREVIEW : limit;

    const groups = useMemo(() => {
        const out = [];
        filtered.slice(0, visible).forEach((e) => {
            const key = e._date.toDateString();
            let g = out[out.length - 1];
            if (!g || g.key !== key) {
                g = { key, date: e._date, items: [] };
                out.push(g);
            }
            g.items.push(e);
        });
        return out;
    }, [filtered, visible]);

    // Day totals come from every matching row, not only the ones shown: a fold can land mid-day.
    const dayTotals = useMemo(() => {
        const totals = {};
        filtered.forEach((e) => {
            const key = e._date.toDateString();
            totals[key] = (totals[key] || 0) + costOf(e);
        });
        return totals;
    }, [filtered]);

    const spentTotal = sumCost(filtered.filter((e) => categoryOf(e) !== INVESTMENTS));
    const investedTotal = sumCost(filtered.filter((e) => categoryOf(e) === INVESTMENTS));
    const scopeLabel = day
        ? formatDay(new Date(year, month, day))
        : scope === 'year' ? `all of ${year}` : `${MONTHS_LONG[month]} ${year}`;

    return (
        <Card
            className="xp-txn-card"
            title="Transactions"
            subtitle={`${filtered.length} in ${scopeLabel} · ${formatINR(spentTotal, true)} spent${investedTotal ? ` · ${formatINR(investedTotal, true)} invested` : ''}`}
        >
            <div className="xp-txn-tools">
                <label className="xp-search">
                    <Search size={14} aria-hidden="true" />
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => set({ query: e.target.value })}
                        placeholder="Search transactions"
                        aria-label="Search transactions by description, category or amount"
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
                    {groups.map((g) => (
                        <div key={g.key} className="xp-txn-group">
                            <div className="xp-txn-day">
                                <span>{formatDay(g.date)}</span>
                                <span>{formatINR(dayTotals[g.key], true)}</span>
                            </div>
                            <ul>
                                {g.items.map((e) => (
                                    <li key={e._id} className={`xp-txn-row ${deletingId === e._id ? 'deleting' : ''}`}>
                                        <CategoryDot category={categoryOf(e)} />
                                        <span className="xp-txn-main">
                                            <span className="xp-txn-desc">{e.description || 'Untitled'}</span>
                                            <span className="xp-txn-cat">{categoryOf(e)}</span>
                                        </span>
                                        <span className={`xp-txn-amt ${categoryOf(e) === INVESTMENTS ? 'xp-invest-text' : ''}`}>
                                            {formatINR(costOf(e), true)}
                                        </span>
                                        <button
                                            type="button"
                                            className="xp-txn-del"
                                            onClick={() => onDelete(e)}
                                            disabled={deletingId === e._id}
                                            aria-label={`Delete ${e.description || 'expense'}`}
                                            title="Delete"
                                        >
                                            <Trash size={14} />
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))}
                    {preview && (
                        <button type="button" className="xp-more-btn xp-more-main" onClick={() => setExpanded(true)}>
                            Show all {filtered.length} transactions
                        </button>
                    )}
                    {!preview && filtered.length > limit && (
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
