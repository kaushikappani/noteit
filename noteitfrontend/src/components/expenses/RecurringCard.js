import React, { useState } from 'react';
import { Card, CategoryDot } from './ui';
import { formatINR, formatShortDate, MONTHS_LONG } from './expenseUtils';

// Bills and subscriptions the server spotted over the last ~15 months (weekly, monthly or yearly,
// similar amount each time), with what is still due this month. Rows past the first few fold away.

const CADENCE = { weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };
const PER = { weekly: '/wk', monthly: '/mo', yearly: '/yr' };
const FOLDED_ROWS = 5;

// 'YYYY-MM-DD' as a local date (new Date('2026-12-15') is UTC midnight: the 14th west of UTC).
const parseDay = (s) => {
    const [y, m, d] = String(s).split('-').map(Number);
    return new Date(y, m - 1, d);
};

const RecurringCard = ({ data, loading, error, onRetry, today }) => {
    const [expanded, setExpanded] = useState(false);
    const monthName = MONTHS_LONG[today.getMonth()];

    if (!data) {
        return (
            <Card title="Recurring & subscriptions" className="xp-recurring">
                {error ? (
                    <p className="xp-empty">
                        Couldn't check for recurring payments: {error}{' '}
                        <button type="button" className="xp-chip xp-chip-lg" onClick={onRetry}>Retry</button>
                    </p>
                ) : (
                    <p className="xp-empty">{loading ? 'Looking for repeating payments…' : 'No recurring payments yet.'}</p>
                )}
            </Card>
        );
    }

    const { items, upcoming, monthlyTotal } = data;
    // First payment still due this month, per charge.
    const dueByKey = {};
    (upcoming.items || []).forEach((u) => {
        if (!dueByKey[u.key]) dueByKey[u.key] = u;
    });
    const lateCount = (upcoming.items || []).filter((u) => u.overdue).length;
    const shown = expanded ? items : items.slice(0, FOLDED_ROWS);

    return (
        <Card
            title="Recurring & subscriptions"
            subtitle={items.length ? `About ${formatINR(monthlyTotal)} a month across ${items.length}` : 'Bills and subscriptions spotted from your entries'}
            className={`xp-recurring ${loading ? 'xp-stale' : ''}`}
        >
            {items.length === 0 ? (
                <p className="xp-empty">
                    Nothing recurring spotted yet. A payment with the same description and a similar amount every week, month or year
                    shows up here after a few times.
                </p>
            ) : (
                <>
                    <div className="xp-upcoming">
                        <div className="xp-upcoming-label">Upcoming this month</div>
                        <div className="xp-upcoming-amount">{formatINR(upcoming.total)}</div>
                        <div className="xp-upcoming-sub">
                            {upcoming.count
                                ? `${upcoming.count} payment${upcoming.count === 1 ? '' : 's'} still expected in ${monthName}`
                                : `Nothing else expected in ${monthName}`}
                            {lateCount > 0 && <span className="xp-rec-late"> · {lateCount} not seen yet</span>}
                        </div>
                    </div>

                    <ul className="xp-rec-list">
                        {shown.map((item) => {
                            const due = dueByKey[item.key];
                            const change = item.priceChange;
                            return (
                                <li key={item.key} className="xp-rec-row">
                                    <CategoryDot category={item.category} />
                                    <span className="xp-rec-main">
                                        <span className="xp-rec-name">{item.label}</span>
                                        <span className="xp-rec-meta">
                                            <span>{CADENCE[item.cadence] || item.cadence}</span>
                                            <span aria-hidden="true">·</span>
                                            {due ? (
                                                <span className={due.overdue ? 'xp-rec-late' : 'xp-rec-due'}>
                                                    {due.overdue ? `was due ${formatShortDate(parseDay(due.date))}` : `due ${formatShortDate(parseDay(due.date))}`}
                                                </span>
                                            ) : (
                                                <span>next {formatShortDate(parseDay(item.nextDate))}</span>
                                            )}
                                        </span>
                                    </span>
                                    <span className="xp-rec-side">
                                        <span className="xp-rec-amt">
                                            {formatINR(item.expectedAmount)}
                                            <span className="xp-muted xp-small">{PER[item.cadence] || ''}</span>
                                        </span>
                                        {change && (
                                            <span
                                                className="xp-rec-badge"
                                                title={`Price went up from ${formatINR(change.from, true)} to ${formatINR(change.to, true)}`}
                                            >
                                                Price +{Math.round(change.pct)}%
                                                <span className="xp-sr-only">, was {formatINR(change.from, true)}</span>
                                            </span>
                                        )}
                                    </span>
                                </li>
                            );
                        })}
                    </ul>

                    {items.length > FOLDED_ROWS && (
                        <button type="button" className="xp-more-btn" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
                            {expanded ? 'Show fewer' : `Show all ${items.length}`}
                        </button>
                    )}
                </>
            )}
        </Card>
    );
};

export default RecurringCard;
