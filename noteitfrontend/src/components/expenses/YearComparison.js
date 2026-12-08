import React, { useState } from 'react';
import 'chart.js/auto';
import { Bar, Line } from 'react-chartjs-2';
import { Card, CategoryDot, Delta, Segmented } from './ui';
import { buildChartOptions } from './chartOptions';
import {
    CHART, daysInMonth, formatINR, formatPct, INVESTMENTS, MONTHS_LONG, MONTHS_SHORT, pctChange,
} from './expenseUtils';

const StatTile = ({ label, value, children }) => (
    <div className="xp-stat">
        <div className="xp-tile-label">{label}</div>
        <div className="xp-stat-value">{value}</div>
        <div className="xp-tile-sub">{children}</div>
    </div>
);

const runningTotal = (values) => {
    let sum = 0;
    return values.map((v) => {
        if (v === null) return null;
        sum += v;
        return sum;
    });
};

// Months of the year that are in the books: fractional for the month in progress.
const monthsCovered = (summary, isCurrentYear, today) => {
    const first = summary.months.findIndex((m) => m.count > 0);
    if (first < 0) return 0;
    const end = isCurrentYear ? today.getMonth() + today.getDate() / daysInMonth(today.getFullYear(), today.getMonth()) : 12;
    return Math.max(1, end - first);
};

const YearComparison = ({ summary, today, onSelectMonth }) => {
    const [mode, setMode] = useState('monthly');
    const [metric, setMetric] = useState('spent');
    const [showTable, setShowTable] = useState(false);

    const { year, current: cur, previous: prev, previousSamePeriod: same } = summary;
    const isCurrentYear = Boolean(summary.asOf);
    const prevYear = year - 1;
    // Compare like with like: a year in progress against last year up to the same day.
    const base = same || prev;
    const sameTo = same ? same.to.split('-').map(Number) : null;
    const baseLabel = sameTo ? `${prevYear} to ${sameTo[2]} ${MONTHS_SHORT[sameTo[1] - 1]}` : `${prevYear}`;
    const isFutureMonth = (i) => isCurrentYear && i > today.getMonth();

    const curMonths = cur.months.map((m, i) => (isFutureMonth(i) ? null : m[metric]));
    const prevMonths = prev.months.map((m) => m[metric]);
    const curCovered = monthsCovered(cur, isCurrentYear, today);
    const prevCovered = monthsCovered(prev, false, today);
    const avg = curCovered ? cur.spent / curCovered : 0;
    const prevAvg = prevCovered ? prev.spent / prevCovered : 0;

    const active = cur.months.map((m, i) => ({ ...m, i })).filter((m) => m.count > 0);
    const highest = active.reduce((a, b) => (!a || b.spent > a.spent ? b : a), null);
    const completed = active.filter((m) => !(isCurrentYear && m.i === today.getMonth()));
    const lowest = completed.reduce((a, b) => (!a || b.spent < a.spent ? b : a), null);

    const metricLabel = metric === 'spent' ? 'Spent' : 'Invested';
    const chartData = mode === 'monthly'
        ? {
            labels: MONTHS_SHORT,
            datasets: [
                { label: `${prevYear}`, data: prevMonths, backgroundColor: CHART.previous, borderRadius: 4, maxBarThickness: 18, categoryPercentage: 0.72, barPercentage: 0.88 },
                { label: `${year}`, data: curMonths, backgroundColor: CHART.current, borderRadius: 4, maxBarThickness: 18, categoryPercentage: 0.72, barPercentage: 0.88 },
            ],
        }
        : {
            labels: MONTHS_SHORT,
            datasets: [
                { label: `${prevYear}`, data: runningTotal(prevMonths), borderColor: CHART.previous, backgroundColor: CHART.previous, borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 12, tension: 0.25 },
                { label: `${year}`, data: runningTotal(curMonths), borderColor: CHART.current, backgroundColor: CHART.current, borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 12, tension: 0.25 },
            ],
        };
    const options = buildChartOptions({
        onIndexClick: onSelectMonth,
        tooltipTitle: (i) => (isCurrentYear && i === today.getMonth() ? `${MONTHS_LONG[i]} (${year} so far)` : MONTHS_LONG[i]),
    });

    const curTotal = cur[metric];
    const prevComparable = base[metric];
    const totalPct = pctChange(curTotal, prevComparable);

    const categoryNames = Array.from(new Set([...cur.categories, ...base.categories].map((c) => c.category)));
    const categoryRows = categoryNames
        .map((name) => {
            const now = (cur.categories.find((c) => c.category === name) || {}).total || 0;
            const then = (base.categories.find((c) => c.category === name) || {}).total || 0;
            return { name, now, then, pct: pctChange(now, then) };
        })
        .sort((a, b) => b.now - a.now || b.then - a.then);

    return (
        <>
            <div className="xp-stats">
                <StatTile label={`Spent in ${year}${isCurrentYear ? ' so far' : ''}`} value={formatINR(cur.spent)}>
                    <Delta pct={pctChange(cur.spent, base.spent)} than={baseLabel} />
                    {pctChange(cur.spent, base.spent) === null && <span className="xp-muted">No {prevYear} data to compare</span>}
                </StatTile>
                <StatTile label="Invested" value={formatINR(cur.invested)}>
                    <Delta pct={pctChange(cur.invested, base.invested)} goodWhenUp than={baseLabel} />
                    {pctChange(cur.invested, base.invested) === null && <span className="xp-muted">{formatINR(base.invested)} in {baseLabel}</span>}
                </StatTile>
                <StatTile label="Monthly average" value={formatINR(avg)}>
                    <span className="xp-muted">{prevAvg ? `${formatINR(prevAvg)}/month in ${prevYear}` : 'spending per month'}</span>
                </StatTile>
                <StatTile label="Highest month" value={highest ? `${MONTHS_SHORT[highest.i]} · ${formatINR(highest.spent)}` : '—'}>
                    <span className="xp-muted">{lowest && lowest !== highest ? `Lowest: ${MONTHS_SHORT[lowest.i]} · ${formatINR(lowest.spent)}` : ' '}</span>
                </StatTile>
            </div>

            <Card
                title={`${year} vs ${prevYear}`}
                subtitle={
                    totalPct !== null
                        ? <>{metricLabel} {formatINR(curTotal)} vs {formatINR(prevComparable)} ({baseLabel}) · <Delta pct={totalPct} goodWhenUp={metric === 'invested'} /></>
                        : `${metricLabel} by month · tap a month to open it`
                }
            >
                <div className="xp-chart-toolbar">
                    <div className="xp-legend">
                        <span><i style={{ backgroundColor: CHART.current }} />{year}</span>
                        <span><i style={{ backgroundColor: CHART.previous }} />{prevYear}</span>
                    </div>
                    <div className="xp-btn-row">
                        <Segmented size="sm" label="Metric" value={metric} onChange={setMetric} options={[{ value: 'spent', label: 'Spent' }, { value: 'invested', label: 'Invested' }]} />
                        <Segmented size="sm" label="Chart type" value={mode} onChange={setMode} options={[{ value: 'monthly', label: 'Monthly' }, { value: 'cumulative', label: 'Running total' }]} />
                    </div>
                </div>
                <div className="xp-chart xp-chart-lg">
                    {mode === 'monthly' ? <Bar data={chartData} options={options} /> : <Line data={chartData} options={options} />}
                </div>
                <button type="button" className="xp-link-btn" onClick={() => setShowTable((s) => !s)} aria-expanded={showTable}>
                    {showTable ? 'Hide table' : 'View as table'}
                </button>
                {showTable && (
                    <div className="xp-table-wrap">
                        <table className="xp-table">
                            <thead>
                                <tr><th>Month</th><th>{year}</th><th>{prevYear}</th><th>Change</th></tr>
                            </thead>
                            <tbody>
                                {MONTHS_SHORT.map((m, i) => {
                                    const a = curMonths[i];
                                    const b = prevMonths[i];
                                    const p = a === null ? null : pctChange(a, b);
                                    const inProgress = isCurrentYear && i === today.getMonth();
                                    return (
                                        <tr key={m} onClick={() => onSelectMonth(i)}>
                                            <td>{m}</td>
                                            <td>{a === null ? '—' : formatINR(a)}</td>
                                            <td>{formatINR(b)}</td>
                                            <td>{inProgress ? <span className="xp-muted">so far</span> : p === null ? '—' :`${p > 0 ? '+' : p < 0 ? '−' : ''}${formatPct(p)}`}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </Card>

            <Card title="Categories vs last year" subtitle={`${year}${isCurrentYear ? ' so far' : ''} compared with ${baseLabel}`}>
                {categoryRows.length === 0 ? (
                    <p className="xp-empty">No expenses in either year.</p>
                ) : (
                    <ul className="xp-yoy-list">
                        {categoryRows.map((r) => (
                            <li key={r.name} className="xp-yoy-row">
                                <span className="xp-yoy-name"><CategoryDot category={r.name} /> {r.name}</span>
                                <span className="xp-yoy-vals">
                                    <span>{formatINR(r.now)}</span>
                                    <span className="xp-muted xp-small">was {formatINR(r.then)}</span>
                                </span>
                                <span className="xp-yoy-delta">
                                    {r.pct !== null
                                        ? <Delta pct={r.pct} goodWhenUp={r.name === INVESTMENTS} />
                                        : <span className="xp-muted xp-small">{r.now > 0 ? 'new' : '—'}</span>}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </Card>
        </>
    );
};

export default YearComparison;
