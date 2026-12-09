import React, { useState } from 'react';
import 'chart.js/auto';
import { Bar } from 'react-chartjs-2';
import { Card } from './ui';
import { buildChartOptions } from './chartOptions';
import {
    CHART, formatINR, formatRate, INCOME_COLOR, MONTHS_LONG, MONTHS_SHORT, SAVINGS_TARGET, savingsRate,
} from './expenseUtils';

/**
 * Year view: income vs spending per month, with what was saved and the savings rate.
 * Reads the income fields of GET /api/expenses/summary. Spending leaves out Investments, so money
 * invested is part of "saved". Without any income in the year it is a short nudge instead.
 */
const IncomeVsSpending = ({ summary, today, onSelectMonth, addIncome }) => {
    const [showTable, setShowTable] = useState(false);
    const { year, current: cur } = summary;
    const isCurrentYear = Boolean(summary.asOf);
    const future = (i) => isCurrentYear && i > today.getMonth();

    if (!cur || !(cur.income > 0)) {
        return (
            <Card title={`Income vs spending · ${year}`}>
                <div className="xp-hero-nudge xp-nudge-plain">
                    <span>Record your income to see how much of it you keep each month (your savings rate).</span>
                    {addIncome}
                </div>
            </Card>
        );
    }

    const months = cur.months.map((m, i) => ({ ...m, i, hidden: future(i) }));
    const withIncome = months.filter((m) => m.income > 0);
    // The year's rate counts only months with income: months before you started recording it
    // would otherwise read as -100%.
    const incomeTotal = withIncome.reduce((s, m) => s + m.income, 0);
    const spentInThose = withIncome.reduce((s, m) => s + m.spent, 0);
    const yearRate = savingsRate(incomeTotal, spentInThose);
    const best = withIncome.filter((m) => !(isCurrentYear && m.i === today.getMonth()))
        .reduce((a, b) => (!a || b.savingsRate > a.savingsRate ? b : a), null);

    const data = {
        labels: MONTHS_SHORT,
        datasets: [
            { label: 'Income', data: months.map((m) => (m.hidden ? null : m.income)), backgroundColor: INCOME_COLOR, borderRadius: 4, maxBarThickness: 18, categoryPercentage: 0.72, barPercentage: 0.88 },
            { label: 'Spent', data: months.map((m) => (m.hidden ? null : m.spent)), backgroundColor: CHART.current, borderRadius: 4, maxBarThickness: 18, categoryPercentage: 0.72, barPercentage: 0.88 },
        ],
    };
    const options = buildChartOptions({
        onIndexClick: onSelectMonth,
        tooltipTitle: (i) => (isCurrentYear && i === today.getMonth() ? `${MONTHS_LONG[i]} (so far)` : MONTHS_LONG[i]),
    });
    options.plugins.tooltip.callbacks.afterBody = (ctx) => {
        const m = ctx.length ? months[ctx[0].dataIndex] : null;
        if (!m || !(m.income > 0)) return '';
        return `Saved: ${m.saved < 0 ? '−' : ''}${formatINR(Math.abs(m.saved))} (${formatRate(m.savingsRate)})`;
    };

    return (
        <Card
            title={`Income vs spending · ${year}`}
            subtitle={`Saved ${formatINR(incomeTotal - spentInThose)} of ${formatINR(incomeTotal)} income${isCurrentYear ? ' so far' : ''} · ${formatRate(yearRate)} savings rate`}
        >
            <div className="xp-chart-toolbar">
                <div className="xp-legend">
                    <span><i style={{ backgroundColor: INCOME_COLOR }} />Income</span>
                    <span><i style={{ backgroundColor: CHART.current }} />Spent</span>
                </div>
                {best && <span className="xp-muted xp-small">Best: {MONTHS_SHORT[best.i]} · {formatRate(best.savingsRate)}</span>}
            </div>
            <div className="xp-chart xp-chart-lg">
                <Bar data={data} options={options} />
            </div>

            <ul className="xp-rate-strip" aria-label="Savings rate by month">
                {months.filter((m) => !m.hidden && (m.income > 0 || m.spent > 0)).map((m) => {
                    const r = m.savingsRate;
                    const tone = r === null ? 'none' : r >= SAVINGS_TARGET ? 'ok' : r >= 0 ? 'warning' : 'critical';
                    return (
                        <li key={m.i}>
                            <button type="button" className={`xp-rate-chip xp-rate-chip-${tone}`} onClick={() => onSelectMonth(m.i)}>
                                <span>{MONTHS_SHORT[m.i]}</span>
                                <strong>{r === null ? '—' : formatRate(r)}</strong>
                            </button>
                        </li>
                    );
                })}
            </ul>

            <button type="button" className="xp-link-btn" onClick={() => setShowTable((s) => !s)} aria-expanded={showTable}>
                {showTable ? 'Hide table' : 'View as table'}
            </button>
            {showTable && (
                <div className="xp-table-wrap">
                    <table className="xp-table">
                        <thead>
                            <tr><th>Month</th><th>Income</th><th>Spent</th><th>Saved</th><th>Rate</th></tr>
                        </thead>
                        <tbody>
                            {months.filter((m) => !m.hidden).map((m) => (
                                <tr key={m.i} onClick={() => onSelectMonth(m.i)}>
                                    <td>{MONTHS_SHORT[m.i]}</td>
                                    <td>{m.income ? formatINR(m.income) : '—'}</td>
                                    <td>{formatINR(m.spent)}</td>
                                    <td>{m.income ? `${m.saved < 0 ? '−' : ''}${formatINR(Math.abs(m.saved))}` : '—'}</td>
                                    <td>{m.savingsRate === null ? '—' : formatRate(m.savingsRate)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            <p className="xp-footnote">Spent leaves out Investments: money invested counts as saved.</p>
        </Card>
    );
};

export default IncomeVsSpending;
