import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { Bell, BellFill } from 'react-bootstrap-icons';
import { Card, CategoryDot } from './ui';
import { formatINR, formatShortDate, MONTHS_LONG } from './expenseUtils';
import './recurringBell.css';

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

// ---- bill reminders: one tap on a row's bell sets a repeating reminder the day before it's due

const REPEAT = { weekly: 'weekly', monthly: 'monthly', yearly: 'yearly' };
const REMIND_HOUR = 9;
const billText = (item) => `Pay ${item.label} (${formatINR(item.expectedAmount)} due tomorrow)`;
// Also matches a reminder set before the amount changed: same bill, older price.
const isBillReminder = (reminder, item) => {
    const d = String(reminder.description || '').toLowerCase();
    const name = `pay ${String(item.label).toLowerCase()}`;
    return d === name || d.startsWith(`${name} (`);
};

/** 9 AM the day before the next due date that's still ahead, stepping a cycle at a time. */
const firstReminderTime = (item, dueDay) => {
    const due = parseDay(dueDay);
    const at = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, REMIND_HOUR, 0, 0);
    const soon = Date.now() + 60 * 1000;
    for (let i = 0; i < 60 && at(due).getTime() <= soon; i += 1) {
        if (item.cadence === 'weekly') due.setDate(due.getDate() + 7);
        else if (item.cadence === 'yearly') due.setFullYear(due.getFullYear() + 1);
        else due.setMonth(due.getMonth() + 1);
    }
    return at(due);
};

/** Pending reminders (to show which bills already have one) and a way to add one. */
function useBillReminders(enabled) {
    const [reminders, setReminders] = useState(null);
    const [busyKey, setBusyKey] = useState(null);
    const [status, setStatus] = useState(null); // { type: 'ok' | 'error', text }

    const load = useCallback(async () => {
        try {
            const { data } = await axios.get('/api/remainders', { withCredentials: true });
            setReminders(Array.isArray(data) ? data : []);
        } catch (e) {
            setReminders([]); // the bells still work; they just can't show "already set"
        }
    }, []);

    useEffect(() => {
        if (enabled) load();
    }, [enabled, load]);

    useEffect(() => {
        if (!status) return undefined;
        const t = setTimeout(() => setStatus(null), 5000);
        return () => clearTimeout(t);
    }, [status]);

    const add = async (item, dueDay) => {
        if (busyKey) return;
        setBusyKey(item.key);
        setStatus(null);
        const when = firstReminderTime(item, dueDay);
        try {
            const { data } = await axios.post(
                '/api/remainders/add',
                { description: billText(item), date: when.toISOString(), repeat: REPEAT[item.cadence] || 'monthly' },
                { withCredentials: true, headers: { 'Content-Type': 'application/json' } }
            );
            if (data && data.reminder) setReminders((list) => [...(list || []), data.reminder]);
            const day = when.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
            setStatus({ type: 'ok', text: `Reminder set for ${item.label}: ${day}, 9 AM, then ${REPEAT[item.cadence] || 'monthly'}.` });
        } catch (e) {
            const msg = (e.response && e.response.data && e.response.data.message) || e.message;
            setStatus({ type: 'error', text: `Couldn't set a reminder for ${item.label}: ${msg}` });
        } finally {
            setBusyKey(null);
        }
    };

    const has = (item) => !!reminders && reminders.some((r) => isBillReminder(r, item));
    return { has, add, busyKey, status, ready: reminders !== null };
}

const RecurringCard = ({ data, loading, error, onRetry, today }) => {
    const [expanded, setExpanded] = useState(false);
    const monthName = MONTHS_LONG[today.getMonth()];
    const bills = useBillReminders(!!(data && data.items && data.items.length));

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
                                    {bills.has(item) ? (
                                        <span className="xp-rec-bell is-set" title="Reminder set" role="img" aria-label={`Reminder set for ${item.label}`}>
                                            <BellFill aria-hidden="true" />
                                        </span>
                                    ) : (
                                        <button
                                            type="button"
                                            className="xp-rec-bell"
                                            onClick={() => bills.add(item, due ? due.date : item.nextDate)}
                                            disabled={!bills.ready || !!bills.busyKey}
                                            aria-busy={bills.busyKey === item.key}
                                            aria-label={`Remind me the day before ${item.label} is due, every ${item.cadence === 'weekly' ? 'week' : item.cadence === 'yearly' ? 'year' : 'month'}`}
                                            title="Remind me the day before"
                                        >
                                            {bills.busyKey === item.key ? <span className="xp-rec-bell-spin" aria-hidden="true" /> : <Bell aria-hidden="true" />}
                                        </button>
                                    )}
                                </li>
                            );
                        })}
                    </ul>

                    {bills.status && (
                        <p className={`xp-rec-status ${bills.status.type}`} role={bills.status.type === 'ok' ? 'status' : 'alert'}>
                            {bills.status.text}
                        </p>
                    )}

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
