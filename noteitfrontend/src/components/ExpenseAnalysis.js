import React, { useEffect, useRef, useState } from 'react';
import Modal from '@mui/material/Modal';
import axios from 'axios';
import 'chart.js/auto';
import { Bar } from 'react-chartjs-2';
import {
    ArrowDownShort, ArrowUpShort, CheckCircleFill, ExclamationTriangleFill, InfoCircleFill, XLg,
} from 'react-bootstrap-icons';
import { buildChartOptions } from './expenses/chartOptions';
import {
    CHART, categoryColor, formatCompactINR, formatINR, formatPct, formatRate, INCOME_COLOR, SAVINGS_TARGET,
} from './expenses/expenseUtils';
import './css/ExpenseAnalysis.css';

/**
 * Financial analysis: a full-height sheet over the expenses page (a page of its own on phones).
 * Few sections, each answering one question, in this order:
 *   this month at a glance → what stands out (plain-language insights) → 50/30/20 → savings rate
 *   over 12 months → what changed → fixed vs flexible → budgets → looking ahead.
 * Everything is computed by GET /api/expenses/analysis (functions/expenseAnalysis.js).
 */

// Orange, not red, for months that spent more than came in: green vs red fails red-green colour blindness.
const NEGATIVE_COLOR = '#e76624';
const SAVINGS_ID = 'xp-an-title';

const signedINR = (n) => `${n < 0 ? '−' : ''}${formatINR(Math.abs(n))}`;
const shortDate = (ymd) => {
    const d = ymd ? new Date(`${ymd}T00:00:00`) : null;
    return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
};

// ─── small pieces ───

const Section = ({ id, title, sub, children, className = '' }) => (
    <section className={`xp-an-card ${className}`} aria-labelledby={id}>
        <header className="xp-an-card-head">
            <h3 id={id}>{title}</h3>
            {sub && <p>{sub}</p>}
        </header>
        {children}
    </section>
);

// Arrow + words, so colour never carries the meaning alone. For spending, up is bad.
const Change = ({ pct, goodWhenUp = false, suffix = '' }) => {
    if (pct === null || pct === undefined || !Number.isFinite(pct)) return <span className="xp-an-muted">no comparison yet</span>;
    if (Math.abs(pct) < 0.5) return <span className="xp-an-flat">about the same{suffix}</span>;
    const up = pct > 0;
    const good = up === goodWhenUp;
    const words = pct >= 100 ? `${Math.round((pct / 100 + 1) * 10) / 10}×` : `${formatPct(pct)} ${up ? 'more' : 'less'}`;
    return (
        <span className={good ? 'xp-an-good' : 'xp-an-bad'}>
            {up ? <ArrowUpShort size={16} aria-hidden="true" /> : <ArrowDownShort size={16} aria-hidden="true" />}
            {words}{suffix}
        </span>
    );
};

const Points = ({ points }) => {
    if (points === null || points === undefined) return null;
    if (Math.abs(points) < 1) return <span className="xp-an-flat">same savings rate</span>;
    const up = points > 0;
    return (
        <span className={up ? 'xp-an-good' : 'xp-an-bad'}>
            savings rate {up ? '+' : '−'}{Math.round(Math.abs(points))} pts
        </span>
    );
};

const Kpi = ({ label, value, sub, tone }) => (
    <div className="xp-an-kpi">
        <div className="xp-an-kpi-label">{label}</div>
        <div className={`xp-an-kpi-value ${tone ? `xp-an-${tone}` : ''}`}>{value}</div>
        {sub && <div className="xp-an-kpi-sub">{sub}</div>}
    </div>
);

const TONE_ICONS = {
    good: <CheckCircleFill size={16} aria-hidden="true" />,
    bad: <ExclamationTriangleFill size={15} aria-hidden="true" />,
    neutral: <InfoCircleFill size={15} aria-hidden="true" />,
};
const TONE_WORDS = { good: 'Good', bad: 'Watch', neutral: 'Note' };

// ─── 1. This month at a glance ───

const Glance = ({ g, addIncome }) => {
    const hasIncome = g.income > 0;
    const soFarRate = hasIncome ? ((g.income - g.spent) / g.income) * 100 : null;
    const compare = [
        g.lastMonth && { label: `vs ${g.lastMonth.label}`, base: g.lastMonth, change: g.vsLastMonth },
        g.average && g.average.months >= 2 && { label: `vs ${g.average.months}-month average`, base: g.average, change: g.vsAverage },
    ].filter(Boolean);

    return (
        <section className="xp-an-card xp-an-hero" aria-labelledby="xp-an-glance">
            <h3 id="xp-an-glance" className="xp-an-eyebrow">
                {g.label} <span className="xp-an-muted">· day {g.day} of {g.daysInMonth}</span>
            </h3>
            {hasIncome ? (
                <>
                    <div className="xp-an-hero-label">On pace to save</div>
                    <div className={`xp-an-hero-value ${g.projectedSavingsRate < 0 ? 'xp-an-bad' : ''}`}>{formatRate(g.projectedSavingsRate)}</div>
                    <div className="xp-an-hero-sub">
                        {g.projectedSaved < 0
                            ? `Spending is on pace to pass your ${formatINR(g.income)} income by ${formatINR(-g.projectedSaved)}`
                            : `${formatINR(g.projectedSaved)} of ${formatINR(g.income)} income, if spending keeps this pace`}
                    </div>
                </>
            ) : (
                <>
                    <div className="xp-an-hero-label">Spent so far</div>
                    <div className="xp-an-hero-value">{formatINR(g.spent)}</div>
                    <div className="xp-an-hero-sub">on pace for {formatINR(g.projectedSpent)} by month end</div>
                </>
            )}

            <div className="xp-an-kpis">
                <Kpi label="Income" value={hasIncome ? `+${formatINR(g.income)}` : '—'} tone={hasIncome ? 'income' : ''} sub={hasIncome ? 'this month' : 'none recorded'} />
                <Kpi label="Spent" value={formatINR(g.spent)} sub={`→ ${formatCompactINR(g.projectedSpent)} projected`} />
                <Kpi label="Invested" value={formatINR(g.invested)} sub={hasIncome ? 'part of saved' : 'set aside'} />
                <Kpi
                    label="Saved so far"
                    value={hasIncome ? signedINR(g.saved) : '—'}
                    sub={hasIncome ? `${formatRate(soFarRate)} of income` : 'needs income'}
                />
            </div>

            {compare.length > 0 && (
                <ul className="xp-an-compare">
                    {compare.map((c) => (
                        <li key={c.label}>
                            <span className="xp-an-compare-label">{c.label}</span>
                            <span className="xp-an-compare-vals">
                                <span>
                                    Spending <Change pct={c.change.spentPct} />
                                    <span className="xp-an-muted"> ({formatCompactINR(c.base.spent)})</span>
                                </span>
                                {c.change.savingsRatePoints !== null && <Points points={c.change.savingsRatePoints} />}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {!hasIncome && (
                <div className="xp-an-nudge">
                    <span>Add this month's income to see your savings rate.</span>
                    {addIncome}
                </div>
            )}
            <p className="xp-an-foot">Projection: today's daily pace for the rest of the month, with big one-off payments counted once.</p>
        </section>
    );
};

// ─── 2. Insights ───

const Insights = ({ items }) => (
    <Section id="xp-an-insights" title="What stands out">
        <ul className="xp-an-insights">
            {items.map((i) => (
                <li key={i.id} className={`xp-an-insight tone-${i.tone}`}>
                    <span className="xp-an-insight-icon" title={TONE_WORDS[i.tone]}>{TONE_ICONS[i.tone] || TONE_ICONS.neutral}</span>
                    <span>
                        <span className="xp-an-sr">{TONE_WORDS[i.tone]}: </span>
                        {i.text}
                    </span>
                </li>
            ))}
        </ul>
    </Section>
);

// ─── 3. 50/30/20 ───

const bucketVerdict = (b) => {
    const pct = Math.round(b.pct);
    if (b.direction === 'max') {
        return b.pct <= b.target ? { ok: true, text: `within ${b.target}%` } : { ok: false, text: `${pct - b.target} pts over` };
    }
    return b.pct >= b.target ? { ok: true, text: `at least ${b.target}%` } : { ok: false, text: `${b.target - pct} pts short` };
};

const Rule503020 = ({ rule, addIncome }) => {
    if (!rule) return null;
    if (!rule.available) {
        const s = rule.spending;
        const needs = s.needsPct || 0;
        return (
            <Section id="xp-an-rule" title="50/30/20 check" sub={`Needs vs wants of your spending · ${rule.basis.label}`}>
                <div className="xp-an-split" role="img" aria-label={`Needs ${Math.round(needs)}%, wants ${Math.round(100 - needs)}% of spending`}>
                    <span style={{ width: `${needs}%` }} className="needs" />
                    <span style={{ width: `${100 - needs}%` }} className="wants" />
                </div>
                <div className="xp-an-split-legend">
                    <span><i className="needs" />Needs {Math.round(needs)}% · {formatINR(s.needs)}/mo</span>
                    <span><i className="wants" />Wants {Math.round(100 - needs)}% · {formatINR(s.wants)}/mo</span>
                </div>
                <div className="xp-an-nudge">
                    <span>The 50/30/20 guide compares spending with income: needs ≤ 50%, wants ≤ 30%, savings ≥ 20%. Add your income to see where you stand.</span>
                    {addIncome}
                </div>
            </Section>
        );
    }

    return (
        <Section
            id="xp-an-rule"
            title="50/30/20 check"
            sub={`Share of ${formatINR(rule.income)}/month income · ${rule.basis.label}`}
        >
            <ul className="xp-an-meters">
                {rule.buckets.map((b) => {
                    const v = bucketVerdict(b);
                    const fill = Math.max(0, Math.min(b.pct, 100));
                    return (
                        <li key={b.key} className="xp-an-meter">
                            <div className="xp-an-meter-head">
                                <span className="xp-an-meter-name">
                                    {b.label}
                                    <span className="xp-an-muted"> · guide {b.direction === 'max' ? '≤' : '≥'} {b.target}%</span>
                                </span>
                                <span className="xp-an-meter-val">
                                    <strong>{formatRate(b.pct)}</strong>
                                    <span className="xp-an-muted"> {signedINR(b.amount)}</span>
                                </span>
                            </div>
                            <div className="xp-an-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fill)} aria-label={`${b.label} ${formatRate(b.pct)} of income, guide ${b.target}%`}>
                                <span className={`xp-an-fill ${b.key}`} style={{ width: `${fill}%` }} />
                                <i className="xp-an-tick" style={{ left: `${b.target}%` }} aria-hidden="true" />
                            </div>
                            <div className={`xp-an-meter-verdict ${v.ok ? 'xp-an-good' : 'xp-an-bad'}`}>
                                {v.ok ? <CheckCircleFill size={12} aria-hidden="true" /> : <ExclamationTriangleFill size={12} aria-hidden="true" />}
                                {' '}{v.text}
                                {b.key === 'savings' && b.invested > 0 && <span className="xp-an-muted"> · {formatINR(b.invested)} of it invested</span>}
                            </div>
                        </li>
                    );
                })}
            </ul>
            <p className={`xp-an-verdict tone-${rule.verdict.tone}`}>{rule.verdict.text}</p>
            <p className="xp-an-foot">
                Needs = Needs + Food (the app can't tell groceries from delivery), wants = Wants + Others, savings = income left after
                spending, investments included.{rule.basis.partial ? ' This month is projected to month end.' : ''}
            </p>
        </Section>
    );
};

// ─── 4. Trend ───

const Trend = ({ trend, hasIncome }) => {
    const [table, setTable] = useState(false);
    const months = trend.months;
    if (!months.length) return null;
    const showRate = hasIncome && months.some((m) => m.savingsRate !== null);
    const labels = months.map((m) => (m.partial ? `${m.short}*` : m.short));
    const avg = trend.average;

    const rateColors = months.map((m) => {
        const base = m.savingsRate !== null && m.savingsRate < 0 ? NEGATIVE_COLOR : INCOME_COLOR;
        return m.partial ? `${base}80` : base; // the month in progress is lighter: not final
    });
    const data = showRate
        ? {
            labels,
            datasets: [
                { type: 'bar', label: 'Savings rate', data: months.map((m) => m.savingsRate), backgroundColor: rateColors, borderRadius: 4, maxBarThickness: 22, order: 2 },
                { type: 'line', label: `${SAVINGS_TARGET}% guide`, data: months.map(() => SAVINGS_TARGET), borderColor: 'rgba(255,255,255,0.55)', borderWidth: 1.5, pointRadius: 0, pointHitRadius: 0, order: 1 },
            ],
        }
        : {
            labels,
            datasets: [
                { type: 'bar', label: 'Spent', data: months.map((m) => m.spent), backgroundColor: months.map((m) => (m.partial ? `${CHART.current}80` : CHART.current)), borderRadius: 4, maxBarThickness: 22, order: 2 },
                avg && { type: 'line', label: 'Monthly average', data: months.map(() => avg.spent), borderColor: 'rgba(255,255,255,0.55)', borderWidth: 1.5, pointRadius: 0, pointHitRadius: 0, order: 1 },
            ].filter(Boolean),
        };

    const options = buildChartOptions({ tooltipTitle: (i) => `${months[i].label}${months[i].partial ? ' (so far)' : ''}` });
    options.interaction = { mode: 'index', intersect: false };
    // Every month labelled, the one in progress included (its * explains the lighter bar).
    options.scales.x.ticks = { ...options.scales.x.ticks, autoSkip: false, font: { size: 10 } };
    if (showRate) {
        options.scales.y.beginAtZero = true;
        options.scales.y.ticks.callback = (v) => `${v}%`;
        options.plugins.tooltip.filter = (item) => item.dataset.type === 'bar' && item.parsed.y !== null;
        options.plugins.tooltip.callbacks.label = (ctx) => ` Savings rate: ${formatRate(ctx.parsed.y)}`;
        options.plugins.tooltip.callbacks.afterLabel = (ctx) => {
            const m = months[ctx.dataIndex];
            return ` Income ${formatINR(m.income)} · spent ${formatINR(m.spent)}`;
        };
    } else {
        options.plugins.tooltip.filter = (item) => item.dataset.type === 'bar';
    }

    const sub = showRate
        ? `${avg && avg.savingsRate !== null ? `Average ${formatRate(avg.savingsRate)} (${avg.label})` : 'Share of income not spent'} · * = month so far`
        : `${avg ? `Average ${formatINR(avg.spent)}/month (${avg.label})` : 'Monthly spending'} · * = month so far`;

    return (
        <Section id="xp-an-trend" title={showRate ? 'Savings rate, month by month' : 'Spending, month by month'} sub={sub}>
            <div className="xp-an-legend">
                {showRate ? (
                    <>
                        <span><i style={{ background: INCOME_COLOR }} />Saved</span>
                        <span><i style={{ background: NEGATIVE_COLOR }} />Spent more than income</span>
                        <span><i className="line" />{SAVINGS_TARGET}% guide</span>
                    </>
                ) : (
                    <>
                        <span><i style={{ background: CHART.current }} />Spent</span>
                        {avg && <span><i className="line" />Average</span>}
                    </>
                )}
            </div>
            <div className="xp-an-chart">
                <Bar data={data} options={options} />
            </div>
            <button type="button" className="xp-an-link" onClick={() => setTable((t) => !t)} aria-expanded={table}>
                {table ? 'Hide table' : 'View as table'}
            </button>
            {table && (
                <div className="xp-an-table-wrap">
                    <table className="xp-an-table">
                        <thead>
                            <tr><th>Month</th><th>Income</th><th>Spent</th><th>Invested</th><th>Rate</th></tr>
                        </thead>
                        <tbody>
                            {months.map((m) => (
                                <tr key={m.key}>
                                    <td>{m.label}{m.partial ? '*' : ''}</td>
                                    <td>{m.income ? formatINR(m.income) : '—'}</td>
                                    <td>{formatINR(m.spent)}</td>
                                    <td>{formatINR(m.invested)}</td>
                                    <td>{m.savingsRate === null ? '—' : formatRate(m.savingsRate)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {!showRate && <p className="xp-an-foot">Add income to turn this into your savings rate.</p>}
        </Section>
    );
};

// ─── 5. What changed ───

const MoverRow = ({ name, dot, now, usual, pct }) => (
    <li className="xp-an-row">
        <span className="xp-an-row-main">
            <span className="xp-an-row-name">
                {dot && <i className="xp-an-dot" style={{ background: categoryColor(dot) }} aria-hidden="true" />}
                {name}
            </span>
            <span className="xp-an-row-meta">{usual > 0 ? `usually ${formatINR(usual)}` : 'nothing here usually'}</span>
        </span>
        <span className="xp-an-row-side">
            <strong>{formatINR(now)}</strong>
            {usual > 0 ? <Change pct={pct} /> : <span className="xp-an-bad">new</span>}
        </span>
    </li>
);

const Changes = ({ changes }) => {
    if (!changes) return null;
    if (!changes.available) {
        return (
            <Section id="xp-an-changes" title="What changed">
                <p className="xp-an-empty">{changes.reason}</p>
            </Section>
        );
    }
    const { focus, baseline, total, categories, merchants, outliers } = changes;
    const nothing = !categories.length && !merchants.length && !outliers.length;
    return (
        <Section
            id="xp-an-changes"
            title="What changed"
            sub={`${focus.label} vs ${focus.partial ? `the same days of ${baseline.label}` : `your average for ${baseline.label}`}`}
        >
            <div className="xp-an-total">
                <span>Spent <strong>{formatINR(total.now)}</strong> vs usual {formatINR(total.usual)}</span>
                <Change pct={total.pct} />
            </div>
            {categories.length > 0 && (
                <>
                    <h4 className="xp-an-h4">Categories</h4>
                    <ul className="xp-an-rows">
                        {categories.map((c) => <MoverRow key={c.category} name={c.category} dot={c.category} now={c.now} usual={c.usual} pct={c.pct} />)}
                    </ul>
                </>
            )}
            {merchants.length > 0 && (
                <>
                    <h4 className="xp-an-h4">Where</h4>
                    <ul className="xp-an-rows">
                        {merchants.map((m) => <MoverRow key={m.name} name={m.name} dot={m.category} now={m.now} usual={m.usual} pct={m.pct} />)}
                    </ul>
                </>
            )}
            {outliers.length > 0 && (
                <>
                    <h4 className="xp-an-h4">One-off spends</h4>
                    <ul className="xp-an-rows">
                        {outliers.map((o) => (
                            <li key={`${o.date}-${o.description}-${o.amount}`} className="xp-an-row">
                                <span className="xp-an-row-main">
                                    <span className="xp-an-row-name">
                                        <i className="xp-an-dot" style={{ background: categoryColor(o.category) }} aria-hidden="true" />
                                        {o.description}
                                    </span>
                                    <span className="xp-an-row-meta">
                                        {shortDate(o.date)} · {o.category} · {Math.round(o.times)}× a typical {formatINR(o.typical)}
                                    </span>
                                </span>
                                <span className="xp-an-row-side"><strong>{formatINR(o.amount)}</strong></span>
                            </li>
                        ))}
                    </ul>
                </>
            )}
            {nothing && <p className="xp-an-empty">Nothing unusual: no category or merchant moved much from normal.</p>}
        </Section>
    );
};

// ─── 6. Fixed vs flexible ───

const CADENCE = { weekly: 'weekly', monthly: 'monthly', yearly: 'yearly' };

const Commitments = ({ c }) => {
    if (!c) return null;
    const share = c.shareOfIncome !== null ? { pct: c.shareOfIncome, of: 'income' } : c.shareOfSpending !== null ? { pct: c.shareOfSpending, of: 'spending' } : null;
    return (
        <Section id="xp-an-fixed" title="Fixed vs flexible" sub={`${c.count} recurring payment${c.count === 1 ? '' : 's'} spotted in your expenses`}>
            <div className="xp-an-big">
                {formatINR(c.monthlyTotal)}<span> a month is committed</span>
            </div>
            {share && (
                <>
                    <div className="xp-an-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(share.pct, 100))} aria-label={`${formatRate(share.pct)} of your ${share.of}`}>
                        <span className="xp-an-fill fixed" style={{ width: `${Math.min(share.pct, 100)}%` }} />
                    </div>
                    <p className="xp-an-meter-verdict xp-an-muted">
                        {formatRate(share.pct)} of your {share.of}{share.of === 'income' && c.shareOfSpending !== null ? ` · ${formatRate(Math.min(c.shareOfSpending, 100))} of what you usually spend` : ''}
                    </p>
                </>
            )}
            <ul className="xp-an-rows">
                {c.items.map((i) => (
                    <li key={`${i.label}-${i.cadence}`} className="xp-an-row">
                        <span className="xp-an-row-main">
                            <span className="xp-an-row-name">
                                <i className="xp-an-dot" style={{ background: categoryColor(i.category) }} aria-hidden="true" />
                                {i.label}
                            </span>
                            <span className="xp-an-row-meta">
                                {CADENCE[i.cadence] || i.cadence} · next {shortDate(i.nextDate)}
                                {i.priceChange && <span className="xp-an-bad"> · up {Math.round(i.priceChange.pct)}%</span>}
                            </span>
                        </span>
                        <span className="xp-an-row-side inline">
                            <strong>{formatINR(i.monthlyAmount)}</strong>
                            <span className="xp-an-muted">/mo</span>
                        </span>
                    </li>
                ))}
            </ul>
            {c.upcoming && c.upcoming.count > 0 && (
                <p className="xp-an-foot">{formatINR(c.upcoming.total)} of it is still due this month ({c.upcoming.count} payment{c.upcoming.count === 1 ? '' : 's'}).</p>
            )}
        </Section>
    );
};

// ─── 7. Budgets ───

const BUDGET_WORDS = {
    over: (b) => `Over by ${formatINR(b.used - b.limit)}`,
    at_risk: (b) => `On pace for ${formatINR(b.projected)}`,
    warning: (b) => `${formatINR(b.limit - b.used)} left`,
    ok: (b) => `${formatINR(b.limit - b.used)} left`,
};

const Budgets = ({ b }) => {
    if (!b || !b.items.length) return null;
    return (
        <Section id="xp-an-budgets" title={`Budgets · ${b.month}`} sub={`${b.daysLeft} day${b.daysLeft === 1 ? '' : 's'} left · ${formatINR(b.total.used)} of ${formatINR(b.total.limit)} used`}>
            <ul className="xp-an-meters">
                {b.items.map((i) => {
                    const fill = Math.min(i.used / i.limit, 1) * 100;
                    const pace = Math.min(i.projected / i.limit, 1) * 100;
                    const bad = i.status === 'over' || i.status === 'at_risk';
                    return (
                        <li key={i.category} className="xp-an-meter">
                            <div className="xp-an-meter-head">
                                <span className="xp-an-meter-name">
                                    <i className="xp-an-dot" style={{ background: categoryColor(i.category) }} aria-hidden="true" />
                                    {i.category}
                                </span>
                                <span className="xp-an-meter-val">
                                    <strong>{formatINR(i.used)}</strong>
                                    <span className="xp-an-muted"> of {formatINR(i.limit)}</span>
                                </span>
                            </div>
                            <div className="xp-an-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fill)} aria-label={`${i.category}: ${formatINR(i.used)} of ${formatINR(i.limit)}`}>
                                <span className={`xp-an-fill budget-${i.status}`} style={{ width: `${fill}%` }} />
                                {i.status !== 'over' && pace > fill + 1 && <i className="xp-an-pace" style={{ left: `${pace}%` }} aria-hidden="true" />}
                            </div>
                            <div className={`xp-an-meter-verdict ${bad ? 'xp-an-bad' : 'xp-an-muted'}`}>
                                {BUDGET_WORDS[i.status](i)}
                                {i.of > 0 && <span className="xp-an-muted"> · kept {i.kept} of the last {i.of} month{i.of === 1 ? '' : 's'}</span>}
                            </div>
                        </li>
                    );
                })}
            </ul>
            <p className="xp-an-foot">The faint mark is where this month is heading at its current pace. Past months are checked against today's limits.</p>
        </Section>
    );
};

// ─── 8. Looking ahead ───

const Outlook = ({ o, hasIncome }) => (
    <Section id="xp-an-outlook" title="Looking ahead">
        <dl className="xp-an-outlook">
            <div>
                <dt>This month, at this pace</dt>
                <dd>
                    {formatINR(o.projectedSpent)} spent
                    {o.projectedSaved !== null && (o.projectedSaved < 0
                        ? <>, <span className="xp-an-bad">{formatINR(-o.projectedSaved)} more than income</span></>
                        : <>, {formatINR(o.projectedSaved)} saved</>)}
                </dd>
            </div>
            {hasIncome && o.yearlySaved !== null && (
                <div>
                    <dt>At your recent savings rate ({formatRate(o.savingsRate)}, {o.basisLabel})</dt>
                    <dd>about {signedINR(o.yearlySaved)} saved over 12 months ({signedINR(o.monthlySaved)}/month)</dd>
                </div>
            )}
            {o.emergencyTarget > 0 && (
                <div>
                    <dt>Emergency fund to aim for</dt>
                    <dd>{formatINR(o.emergencyTarget)} <span className="xp-an-muted">· 6 months of needs + food ({formatINR(o.essentialsMonthly)}/month)</span></dd>
                </div>
            )}
        </dl>
    </Section>
);

// ─── the sheet ───

const ExpenseAnalysis = ({ open, onClose, tz, dataVersion = 0, addIncome = null }) => {
    const [analysis, setAnalysis] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const bodyRef = useRef(null);

    useEffect(() => {
        if (!open) return undefined;
        let live = true;
        setLoading(true);
        setError(null);
        axios.get('/api/expenses/analysis', { withCredentials: true, params: tz ? { tz } : undefined })
            .then(({ data }) => { if (live) setAnalysis(data); })
            .catch((e) => { if (live) setError((e.response && e.response.data && e.response.data.message) || e.message || 'Could not load the analysis'); })
            .finally(() => { if (live) setLoading(false); });
        return () => { live = false; };
    }, [open, tz, dataVersion]);

    const a = analysis;
    const ready = a && a.version >= 2 && !a.empty && a.glance;
    const asOf = a && a.asOf ? new Date(`${a.asOf}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

    return (
        <Modal open={!!open} onClose={onClose} aria-labelledby={SAVINGS_ID}>
            <div className="xp-an" role="dialog" aria-modal="true" aria-labelledby={SAVINGS_ID} tabIndex={-1}>
                <header className="xp-an-head">
                    <div className="xp-an-head-text">
                        <h2 id={SAVINGS_ID}>Financial analysis</h2>
                        <p>{asOf ? `As of ${asOf}` : 'Your income and spending'}{loading && a ? ' · updating…' : ''}</p>
                    </div>
                    <button type="button" className="xp-an-close" onClick={onClose} aria-label="Close analysis">
                        <XLg size={18} />
                    </button>
                </header>

                <div className="xp-an-body" ref={bodyRef} aria-busy={loading}>
                    {!a && loading && <p className="xp-an-empty">Crunching your numbers…</p>}
                    {error && !a && <p className="xp-an-empty" role="alert">Couldn't load the analysis: {error}</p>}
                    {a && !ready && (
                        <div className="xp-an-card">
                            <p className="xp-an-empty">
                                {(a.insights && a.insights[0] && a.insights[0].text) || 'Add a few expenses and your income, and this page will show where your money goes.'}
                            </p>
                            {addIncome && <div className="xp-an-center">{addIncome}</div>}
                        </div>
                    )}
                    {ready && (
                        <div className={`xp-an-grid ${loading ? 'xp-an-stale' : ''}`}>
                            <Glance g={a.glance} addIncome={addIncome} />
                            {a.insights && a.insights.length > 0 && <Insights items={a.insights} />}
                            <Rule503020 rule={a.rule503020} addIncome={addIncome} />
                            {a.trend && <Trend trend={a.trend} hasIncome={a.hasIncome} />}
                            <Changes changes={a.changes} />
                            <Commitments c={a.commitments} />
                            <Budgets b={a.budgets} />
                            {a.outlook && <Outlook o={a.outlook} hasIncome={a.hasIncome} />}
                            <details className="xp-an-card xp-an-how">
                                <summary>How these numbers are worked out</summary>
                                <ul>
                                    <li><strong>Spent</strong> is every expense except Investments.</li>
                                    <li><strong>Saved</strong> = income − spent, so money you invested is part of what you saved. <strong>Savings rate</strong> = saved ÷ income.</li>
                                    <li><strong>Usual</strong> is the average of up to 6 earlier months. Mid-month, this month's 1st to today is compared with the same days of those months.</li>
                                    <li><strong>Recurring payments</strong> are spotted from descriptions and amounts that repeat weekly, monthly or yearly.</li>
                                    <li>Everything is computed from what you've recorded here; nothing is sent to an AI service.</li>
                                </ul>
                            </details>
                        </div>
                    )}
                </div>
            </div>
        </Modal>
    );
};

export default ExpenseAnalysis;
