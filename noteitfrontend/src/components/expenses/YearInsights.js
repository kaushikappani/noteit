import React from 'react';
import 'chart.js/auto';
import { Bar } from 'react-chartjs-2';
import { Card, CategoryDot } from './ui';
import { buildChartOptions } from './chartOptions';
import {
    CHART, detectRecurring, formatINR, formatShortDate, weekdayAverages, weekdayLong, WEEKDAYS_MON_FIRST,
} from './expenseUtils';

// Bills and subscriptions: the same description + category, about once a month, similar amount.
// `asOf` is today for the current year, or the last day of a past year.
export const RecurringPayments = ({ items, asOf, isCurrentYear }) => {
    const recurring = detectRecurring(items, asOf);
    const running = recurring.filter((r) => r.active);
    const monthly = running.reduce((s, r) => s + r.typical, 0);

    return (
        <Card
            title="Recurring payments"
            subtitle={running.length ? `About ${formatINR(monthly)} a month across ${running.length}${isCurrentYear ? ' still running' : ' at year end'}` : 'Bills and subscriptions spotted from your entries'}
        >
            {recurring.length === 0 ? (
                <p className="xp-empty">
                    Nothing recurring yet. Entries with the same description and category for a similar amount in 3+ months show up here.
                </p>
            ) : (
                <ul className="xp-rec-list">
                    {recurring.slice(0, 8).map((r) => (
                        <li key={r.id} className={`xp-rec-row ${r.active ? '' : 'inactive'}`}>
                            <CategoryDot category={r.category} />
                            <span className="xp-rec-main">
                                <span className="xp-rec-name">{r.name}</span>
                                <span className="xp-rec-meta">
                                    {r.months} months · last {formatShortDate(r.lastDate)}
                                    {isCurrentYear && r.active && r.nextDate ? ` · next ~${formatShortDate(r.nextDate)}` : ''}
                                    {!r.active ? ' · stopped?' : ''}
                                </span>
                            </span>
                            <span className="xp-rec-amt">
                                {r.fixed ? '' : '~'}{formatINR(r.typical)}
                                <span className="xp-muted xp-small">/mo</span>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </Card>
    );
};

export const WeekdayPattern = ({ items, year, today }) => {
    const averages = weekdayAverages(items, year, today);
    const max = Math.max(...averages);
    if (max <= 0) return null;

    const peak = averages.indexOf(max);
    const others = averages.filter((_, i) => i !== peak);
    const othersAvg = others.reduce((s, v) => s + v, 0) / others.length;
    const ratio = othersAvg > 0 ? max / othersAvg : null;

    const data = {
        labels: WEEKDAYS_MON_FIRST,
        datasets: [{
            label: 'Average per day',
            data: averages,
            backgroundColor: averages.map((_, i) => (i === peak ? CHART.current : CHART.muted)),
            borderRadius: 4,
            maxBarThickness: 28,
        }],
    };

    return (
        <Card
            title="Spending by weekday"
            subtitle={`${weekdayLong(peak)}s cost the most: ${formatINR(max)} per day on average${ratio && ratio >= 1.2 ? `, ${ratio.toFixed(1)}× other days` : ''}`}
        >
            <div className="xp-chart xp-chart-sm">
                <Bar data={data} options={buildChartOptions({ tooltipTitle: (i) => `${weekdayLong(i)}s in ${year}` })} />
            </div>
        </Card>
    );
};

// Every year on record, so the selected one can be seen in context. Tap a bar to open that year.
export const YearByYear = ({ years, year, currentYear, onSelectYear }) => {
    if (!years || years.length < 2) return null;
    const data = {
        labels: years.map((y) => (y.year === currentYear ? `${y.year} (so far)` : String(y.year))),
        datasets: [{
            label: 'Spent',
            data: years.map((y) => y.spent),
            backgroundColor: years.map((y) => (y.year === year ? CHART.current : CHART.previous)),
            borderRadius: 4,
            maxBarThickness: 36,
        }],
    };
    const options = buildChartOptions({
        onIndexClick: (i) => onSelectYear(years[i].year),
        tooltipTitle: (i) => `${years[i].year}${years[i].year === currentYear ? ' so far' : ''} · ${formatINR(years[i].invested)} invested`,
    });

    return (
        <Card title="Year by year" subtitle="Total spent each year · tap a year to open it">
            <div className="xp-chart xp-chart-sm">
                <Bar data={data} options={options} />
            </div>
        </Card>
    );
};
