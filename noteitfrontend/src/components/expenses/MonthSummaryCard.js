import React from 'react';
import { Card, Delta } from './ui';
import {
    dailySpend, formatINR, formatRate, isInvestment, MONTHS_LONG, MONTHS_SHORT, monthStatus, pctChange, projectMonth,
    SAVINGS_TARGET, savingsRate, sumCost,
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

// Income, what was saved and the savings rate (invested money is part of what was saved).
// A month in progress also shows where the rate is heading at the current spending pace.
const IncomeBlock = ({ income, spent, invested, projected, inProgress }) => {
    const saved = income - spent;
    const rate = savingsRate(income, spent);
    const pace = inProgress ? savingsRate(income, projected) : null;
    const shown = inProgress ? pace : rate;
    const fill = Math.max(0, Math.min(shown, 100));
    const level = shown >= SAVINGS_TARGET ? 'ok' : shown >= 0 ? 'warning' : 'critical';
    return (
        <div className="xp-hero-income">
            <div className="xp-hero-income-row">
                <span>Income</span>
                <strong className="xp-income-text">+{formatINR(income)}</strong>
            </div>
            <div className="xp-hero-income-row">
                <span>{inProgress ? 'Saved so far' : 'Saved'}</span>
                <strong className={saved < 0 ? 'xp-bad-text' : ''}>
                    {saved < 0 ? '−' : ''}{formatINR(Math.abs(saved))}
                </strong>
            </div>
            {invested > 0 && saved > 0 && (
                <div className="xp-hero-income-note">including {formatINR(invested)} invested</div>
            )}
            <div className="xp-rate">
                <div className="xp-rate-row">
                    <span>{inProgress ? 'Savings rate on pace for' : 'Savings rate'}</span>
                    <strong>{formatRate(shown)}</strong>
                </div>
                <div
                    className="xp-progress xp-rate-track"
                    role="meter"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(fill)}
                    aria-label={`Savings rate ${formatRate(shown)}, guide ${SAVINGS_TARGET}%`}
                >
                    <span className={`xp-progress-fill xp-rate-${level}`} style={{ width: `${fill}%` }} />
                    <i className="xp-rate-target" style={{ left: `${SAVINGS_TARGET}%` }} aria-hidden="true" />
                </div>
                <div className="xp-budget-note xp-muted">
                    {shown >= SAVINGS_TARGET
                        ? `At or above the ${SAVINGS_TARGET}% guide`
                        : shown < 0
                            ? `Spending ${inProgress ? 'is on pace to pass' : 'passed'} income by ${formatINR(Math.abs(inProgress ? income - projected : saved))}`
                            : `${formatINR((SAVINGS_TARGET / 100) * income - (inProgress ? income - projected : saved))} short of the ${SAVINGS_TARGET}% guide`}
                </div>
            </div>
        </div>
    );
};

const MonthSummaryCard = ({ year, month, items, today, prevMonthSpent, lastYearSpent, budget, income = 0, incomeAction = null }) => {
    const status = monthStatus(year, month, today);
    const inProgress = status === 'current';
    const { spent, projected, elapsed, total } = projectMonth(items, year, month, today);
    const invested = sumCost(items.filter(isInvestment));
    const days = dailySpend(items, year, month);
    const noSpendDays = days.slice(1, elapsed + 1).filter((d) => d === 0).length;
    const dailyAvg = elapsed ? spent / elapsed : 0;
    const prevIndex = (month + 11) % 12;
    const comparePct = pctChange(inProgress ? projected : spent, prevMonthSpent);
    // An unfinished month is compared on its projection, never on a partial total.
    const lastYearPct = pctChange(inProgress ? projected : spent, lastYearSpent);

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

            {income > 0 && status !== 'future' && (
                <IncomeBlock income={income} spent={spent} invested={invested} projected={projected} inProgress={inProgress} />
            )}
            {income === 0 && items.length > 0 && status !== 'future' && incomeAction && (
                <div className="xp-hero-nudge">
                    <span>Add this month's income to see what you saved.</span>
                    {incomeAction}
                </div>
            )}

            {items.length === 0 ? (
                <p className="xp-empty">
                    {status === 'future' ? 'This month has not started yet.' : `No expenses recorded in ${MONTHS_LONG[month]} ${year}${income > 0 ? ' yet' : ''}.`}
                </p>
            ) : (
                comparePct !== null && (
                    <div className="xp-hero-compare">
                        {inProgress && <span className="xp-muted">On pace for </span>}
                        <Delta pct={comparePct} than={MONTHS_LONG[prevIndex]} />
                        <span className="xp-muted"> ({formatINR(prevMonthSpent)})</span>
                    </div>
                )
            )}

            {items.length > 0 && (
                <div className="xp-tiles">
                    <Tile label="Daily average" value={formatINR(dailyAvg)} sub={`over ${elapsed} day${elapsed === 1 ? '' : 's'}`} />
                    {inProgress ? (
                        <Tile label="Projected" value={formatINR(projected)} sub="at this pace; big one-offs counted once" />
                    ) : (
                        <Tile label="Transactions" value={items.length} sub={`${formatINR(items.length ? (spent + invested) / items.length : 0)} each on avg`} />
                    )}
                    <Tile label="No-spend days" value={noSpendDays} sub={`of ${elapsed} day${elapsed === 1 ? '' : 's'}`} />
                    <Tile
                        label={`${MONTHS_SHORT[month]} ${year - 1}`}
                        value={lastYearSpent === null || lastYearSpent === undefined ? '—' : formatINR(lastYearSpent)}
                        sub={lastYearPct !== null ? <Delta pct={lastYearPct} suffix={inProgress ? '(projected)' : ''} /> : 'same month last year'}
                    />
                </div>
            )}

            {budget && budget.limit > 0 && status !== 'future' && (
                <BudgetBar limit={budget.limit} used={budget.used} projected={budget.projected} inProgress={inProgress} />
            )}
        </Card>
    );
};

export default MonthSummaryCard;
