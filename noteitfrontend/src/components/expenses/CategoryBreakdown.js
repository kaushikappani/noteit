import React, { useEffect, useRef, useState } from 'react';
import { Card, CategoryDot, Delta } from './ui';
import {
    BUDGET_CATEGORIES, categoryColor, categoryTotals, cleanAmount, formatINR, INVESTMENTS, isInvestment, MONTHS_SHORT,
    pctChange, sumCost,
} from './expenseUtils';

const budgetLevel = (used, limit) => (used > limit ? 'critical' : used / limit >= 0.8 ? 'warning' : 'ok');

const CategoryBreakdown = ({ month, items, prevByCategory, budgets, onSaveBudgets, onSelectCategory }) => {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState({});
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState(null);
    const mounted = useRef(true);

    useEffect(() => () => {
        mounted.current = false;
    }, []);

    const totals = categoryTotals(items);
    const spent = totals.reduce((s, c) => s + c.total, 0);
    const invested = sumCost(items.filter(isInvestment));
    const prevLabel = MONTHS_SHORT[(month + 11) % 12];

    // Budgeted categories show up even before anything is spent in them.
    const rows = [...totals];
    Object.keys(budgets).forEach((c) => {
        if (c !== INVESTMENTS && !rows.find((r) => r.category === c)) rows.push({ category: c, total: 0, count: 0 });
    });

    // Budgets are kept on the server, which accepts exactly these categories.
    const editableCategories = BUDGET_CATEGORIES;

    const startEditing = () => {
        const next = {};
        editableCategories.forEach((c) => { next[c] = budgets[c] ? String(budgets[c]) : ''; });
        setDraft(next);
        setSaveError(null);
        setEditing(true);
    };

    // The editor stays open with the message when saving fails, so nothing typed is lost.
    const save = async () => {
        if (saving) return;
        setSaving(true);
        setSaveError(null);
        const error = await onSaveBudgets(draft);
        if (!mounted.current) return;
        setSaving(false);
        if (error) setSaveError(error);
        else setEditing(false);
    };

    const action = editing ? (
        <div className="xp-btn-row">
            <button type="button" className="xp-chip xp-chip-lg" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
            <button type="button" className="xp-chip xp-chip-lg active" onClick={save} disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
            </button>
        </div>
    ) : (
        <button type="button" className="xp-chip xp-chip-lg" onClick={startEditing}>
            {Object.keys(budgets).length ? 'Edit budgets' : 'Set budgets'}
        </button>
    );

    return (
        <Card title="Where it went" subtitle={spent > 0 ? `${formatINR(spent)} across ${totals.length} categor${totals.length === 1 ? 'y' : 'ies'}` : null} action={action}>
            {editing ? (
                <div className="xp-budget-editor">
                    <p className="xp-muted xp-small">
                        Monthly budget per category, saved to your account. You get an alert at 80% and when you go over. Leave blank for none.
                    </p>
                    {editableCategories.map((c) => (
                        <label key={c} className="xp-budget-input">
                            <span><CategoryDot category={c} /> {c}</span>
                            <span className="xp-input-wrap">
                                <span className="xp-input-prefix">₹</span>
                                <input
                                    type="text"
                                    inputMode="decimal"
                                    enterKeyHint="done"
                                    autoComplete="off"
                                    placeholder="No budget"
                                    aria-label={`${c} monthly budget in rupees`}
                                    value={draft[c] || ''}
                                    disabled={saving}
                                    onChange={(e) => {
                                        const value = cleanAmount(e.target.value);
                                        setDraft((d) => ({ ...d, [c]: value }));
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            save();
                                        }
                                    }}
                                />
                            </span>
                        </label>
                    ))}
                    {saveError && <p className="xp-form-error" role="alert">{saveError}</p>}
                </div>
            ) : rows.length === 0 ? (
                <p className="xp-empty">No spending this month.</p>
            ) : (
                <ul className="xp-cat-list">
                    {rows.map((r) => {
                        const share = spent ? (r.total / spent) * 100 : 0;
                        const limit = budgets[r.category];
                        const level = limit ? budgetLevel(r.total, limit) : null;
                        const prev = prevByCategory ? prevByCategory[r.category] || 0 : null;
                        const change = prev === null ? null : pctChange(r.total, prev);
                        const fill = limit ? Math.min(r.total / limit, 1) * 100 : share;
                        return (
                            <li key={r.category}>
                                <button type="button" className="xp-cat-row" onClick={() => onSelectCategory(r.category)} title={`Show ${r.category} transactions`}>
                                    <span className="xp-cat-line">
                                        <CategoryDot category={r.category} />
                                        <span className="xp-cat-name">{r.category}</span>
                                        <span className="xp-cat-share">{Math.round(share)}%</span>
                                        <span className="xp-cat-amt">{formatINR(r.total)}</span>
                                    </span>
                                    <span className="xp-progress">
                                        <span
                                            className={`xp-progress-fill ${level && level !== 'ok' ? `xp-level-${level}` : ''}`}
                                            style={{ width: `${fill}%`, backgroundColor: level && level !== 'ok' ? undefined : categoryColor(r.category) }}
                                        />
                                    </span>
                                    <span className="xp-cat-meta">
                                        {limit ? (
                                            <span className={`xp-level-text-${level}`}>
                                                {r.total > limit
                                                    ? `Over budget by ${formatINR(r.total - limit)}`
                                                    : `${formatINR(limit - r.total)} left of ${formatINR(limit)}`}
                                            </span>
                                        ) : (
                                            <span>{r.count} transaction{r.count === 1 ? '' : 's'}</span>
                                        )}
                                        {change !== null && <Delta pct={change} than={prevLabel} />}
                                        {change === null && prev === 0 && r.total > 0 && <span className="xp-muted">new vs {prevLabel}</span>}
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
            {!editing && invested > 0 && (
                <div className="xp-invest-note">
                    <CategoryDot category={INVESTMENTS} /> {formatINR(invested)} invested this month — kept out of spending.
                </div>
            )}
        </Card>
    );
};

export default CategoryBreakdown;
