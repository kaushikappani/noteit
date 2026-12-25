import React from 'react';
import { Card, Delta } from './ui';
import {
    dailySpend, formatINR, isInvestment, MONTHS_LONG, MONTHS_SHORT, monthStatus, pctChange, projectMonth, sumCost,
} from './expenseUtils';

const Tile = ({ label, value, sub }) => (
    <div className="xp-tile">
        <div className="xp-tile-label">{label}</div>
        <div className="xp-tile-value">{value}</div>
        {sub && <div className="xp-tile-sub">{sub}</div>}
    </div>
);

const BudgetBar = ({ limit, used, projected, inProgress }) => {
    const ratio = used / limit;
    const over = used > limit;
    const level = over ? 'critical' : ratio >= 0.8 ? 'warning' : 'ok';
    return (
        <div className="xp-budget">
            <div className="xp-budget-row">
                <span>Budget</span>
                <span>
                    {formatINR(used)} <span className="xp-muted">of {formatINR(limit)}</span>
                </span>
            </div>
            <div className="xp-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(ratio, 1) * 100)}>
                <span className={`xp-progress-fill xp-level-${level}`} style={{ width: `${Math.min(ratio, 1) * 100}%` }} />
            </div>
            <div className={`xp-budget-note xp-level-text-${level}`}>
                {over
                    ? `Over budget by ${formatINR(used - limit)}`
                    : inProgress && projected > limit
                        ? `${formatINR(limit - used)} left · on pace to overshoot by ${formatINR(projected - limit)}`
                        : `${formatINR(limit - used)} left`}
            </div>
        </div>
    );
};

// The month at a glance: spent, pace and budget. Kept short on purpose, since the transactions come
// right after it on a phone; the finer numbers are in MonthStats.
const MonthSummaryCard = ({ year, month, items, today, prevMonthSpent, budget }) => {
    const status = monthStatus(year, month, today);
    const inProgress = status === 'current';
    const { spent, projected, elapsed, total } = projectMonth(items, year, month, today);
    const invested = sumCost(items.filter(isInvestment));
    const prevIndex = (month + 11) % 12;
    // An unfinished month is compared on its projection, never on a partial total.
    const comparePct = pctChange(inProgress ? projected : spent, prevMonthSpent);

    return (
        <Card className="xp-hero">
            <div className="xp-hero-label">
                {MONTHS_LONG[month]} {year}
                {inProgress && <span className="xp-muted"> · day {elapsed} of {total}</span>}
            </div>
            <div className="xp-hero-amount">{formatINR(spent)}</div>
            <div className="xp-hero-caption">
                spent{invested > 0 && <> · <span className="xp-invest-text">{formatINR(invested)} invested</span></>}
            </div>

            {items.length > 0 && comparePct !== null && (
                <div className="xp-hero-compare">
                    {inProgress && <span className="xp-muted">On pace for </span>}
                    <Delta pct={comparePct} than={MONTHS_LONG[prevIndex]} />
                    <span className="xp-muted"> ({formatINR(prevMonthSpent)})</span>
                </div>
            )}

            {budget && budget.limit > 0 && status !== 'future' && (
                <BudgetBar limit={budget.limit} used={budget.used} projected={budget.projected} inProgress={inProgress} />
            )}
        </Card>
    );
};

export const MonthStats = ({ year, month, items, today, lastYearSpent }) => {
    if (!items.length) return null;
    const inProgress = monthStatus(year, month, today) === 'current';
    const { spent, projected, elapsed } = projectMonth(items, year, month, today);
    const invested = sumCost(items.filter(isInvestment));
    const noSpendDays = dailySpend(items, year, month).slice(1, elapsed + 1).filter((d) => d === 0).length;
    const lastYearPct = pctChange(inProgress ? projected : spent, lastYearSpent);

    return (
        <Card title="Month in numbers">
            <div className="xp-tiles">
                <Tile label="Daily average" value={formatINR(elapsed ? spent / elapsed : 0)} sub={`over ${elapsed} day${elapsed === 1 ? '' : 's'}`} />
                {inProgress ? (
                    <Tile label="Projected" value={formatINR(projected)} sub="at this pace; big one-offs counted once" />
                ) : (
                    <Tile label="Transactions" value={items.length} sub={`${formatINR((spent + invested) / items.length)} each on avg`} />
                )}
                <Tile label="No-spend days" value={noSpendDays} sub={`of ${elapsed} day${elapsed === 1 ? '' : 's'}`} />
                <Tile
                    label={`${MONTHS_SHORT[month]} ${year - 1}`}
                    value={lastYearSpent === null || lastYearSpent === undefined ? '—' : formatINR(lastYearSpent)}
                    sub={lastYearPct !== null ? <Delta pct={lastYearPct} suffix={inProgress ? '(projected)' : ''} /> : 'same month last year'}
                />
            </div>
        </Card>
    );
};

export default MonthSummaryCard;
