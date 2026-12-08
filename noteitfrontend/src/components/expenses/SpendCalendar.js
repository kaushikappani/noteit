import React from 'react';
import { Card } from './ui';
import {
    dailySpend, daysInMonth, formatCompactINR, formatDay, formatINR, monthStatus, WEEKDAYS_MON_FIRST,
} from './expenseUtils';

// One-hue (blue) sequential steps for the dark surface: dim = little, bright = a lot.
const STEPS = [
    { bg: '#173f73', ink: '#ffffff' },
    { bg: '#1b64be', ink: '#ffffff' },
    { bg: '#338ced', ink: '#0b0b0b' },
    { bg: '#84b9f3', ink: '#0b0b0b' },
];

const stepFor = (value, max) => {
    if (value <= 0 || max <= 0) return null;
    // sqrt keeps one huge day (rent) from washing out every other day.
    const t = Math.sqrt(value / max);
    return STEPS[Math.min(STEPS.length - 1, Math.floor(t * STEPS.length))];
};

const SpendCalendar = ({ year, month, items, today, selectedDay, onSelectDay }) => {
    const days = dailySpend(items, year, month);
    const total = daysInMonth(year, month);
    const max = Math.max(0, ...days);
    const lead = (new Date(year, month, 1).getDay() + 6) % 7;
    const status = monthStatus(year, month, today);
    const todayDate = status === 'current' ? today.getDate() : null;

    let busiest = 0;
    for (let d = 1; d <= total; d += 1) if (days[d] > (days[busiest] || 0)) busiest = d;

    const cells = [];
    for (let i = 0; i < lead; i += 1) cells.push(<span key={`b${i}`} className="xp-cal-cell xp-cal-blank" aria-hidden="true" />);
    for (let d = 1; d <= total; d += 1) {
        const value = days[d];
        const step = stepFor(value, max);
        const future = status === 'future' || (todayDate !== null && d > todayDate);
        const date = new Date(year, month, d);
        cells.push(
            <button
                key={d}
                type="button"
                className={`xp-cal-cell ${future ? 'future' : ''} ${d === todayDate ? 'today' : ''} ${selectedDay === d ? 'selected' : ''}`}
                style={step ? { backgroundColor: step.bg, color: step.ink } : undefined}
                onClick={() => onSelectDay(selectedDay === d ? null : d)}
                aria-pressed={selectedDay === d}
                aria-label={`${formatDay(date)}: ${value ? `${formatINR(value)} spent` : 'no spend'}`}
                title={`${formatDay(date)} · ${value ? formatINR(value) : 'No spend'}`}
            >
                <span className="xp-cal-day">{d}</span>
                {value > 0 && <span className="xp-cal-amt">{formatCompactINR(value)}</span>}
            </button>
        );
    }

    return (
        <Card
            title="Spending calendar"
            subtitle={busiest ? `Biggest day: ${formatDay(new Date(year, month, busiest))} · ${formatINR(days[busiest])}` : 'No spending yet'}
        >
            <div className="xp-cal">
                {WEEKDAYS_MON_FIRST.map((w) => <span key={w} className="xp-cal-head">{w.charAt(0)}</span>)}
                {cells}
            </div>
            <div className="xp-cal-legend" aria-hidden="true">
                <span>Less</span>
                <span className="xp-cal-swatch" style={{ backgroundColor: 'rgba(255,255,255,0.05)' }} />
                {STEPS.map((s) => <span key={s.bg} className="xp-cal-swatch" style={{ backgroundColor: s.bg }} />)}
                <span>More</span>
                <span className="xp-muted xp-cal-hint">Tap a day to see its transactions</span>
            </div>
        </Card>
    );
};

export default SpendCalendar;
