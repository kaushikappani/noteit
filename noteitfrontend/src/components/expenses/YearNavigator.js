import React, { useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'react-bootstrap-icons';
import { formatCompactINR, formatINR, MONTHS_LONG, MONTHS_SHORT, monthStatus } from './expenseUtils';

// Year pager: one year at a time, with its spent / invested (and income, when recorded) totals.
export const YearPager = ({ year, minYear, maxYear, spent, invested, income = 0, onChange, onToday, isToday, loading }) => (
    <div className="xp-yearbar">
        <button
            type="button"
            className="xp-icon-btn"
            onClick={() => onChange(year - 1)}
            disabled={year <= minYear}
            aria-label={`Show ${year - 1}`}
        >
            <ChevronLeft size={20} />
        </button>
        <div className="xp-yearbar-center">
            <div className="xp-yearbar-year">
                {year}
                {loading && <span className="xp-spinner" aria-label="Loading" />}
            </div>
            <div className="xp-yearbar-totals">
                <span>{formatINR(spent)} spent</span>
                {invested > 0 && <span className="xp-muted"> · {formatINR(invested)} invested</span>}
                {income > 0 && <span className="xp-muted"> · <span className="xp-income-text">+{formatINR(income)}</span> in</span>}
            </div>
        </div>
        <button
            type="button"
            className="xp-icon-btn"
            onClick={() => onChange(year + 1)}
            disabled={year >= maxYear}
            aria-label={`Show ${year + 1}`}
        >
            <ChevronRight size={20} />
        </button>
        {!isToday && (
            <button type="button" className="xp-today-btn" onClick={onToday}>
                Today
            </button>
        )}
    </div>
);

// The selected year broken into months; each chip shows that month's spend.
export const MonthStrip = ({ year, month, months, today, onSelect }) => {
    const stripRef = useRef(null);
    const max = Math.max(1, ...months.map((m) => m.spent));

    // Keep the selected month centred in the strip (horizontal scroll only, never the page).
    useEffect(() => {
        const strip = stripRef.current;
        const el = strip && strip.querySelector('.xp-month-chip.active');
        if (!el || !strip.scrollTo) return;
        strip.scrollTo({ left: el.offsetLeft - strip.clientWidth / 2 + el.clientWidth / 2, behavior: 'smooth' });
    }, [month, year]);

    return (
        <div className="xp-monthstrip" ref={stripRef} role="tablist" aria-label={`Months of ${year}`}>
            {months.map((m, i) => {
                const future = monthStatus(year, i, today) === 'future' && m.count === 0;
                return (
                    <button
                        key={MONTHS_SHORT[i]}
                        type="button"
                        role="tab"
                        aria-selected={i === month}
                        aria-label={`${MONTHS_LONG[i]} ${year}: ${formatINR(m.spent)} spent`}
                        className={`xp-month-chip ${i === month ? 'active' : ''} ${m.count === 0 ? 'empty' : ''}`}
                        disabled={future}
                        onClick={() => onSelect(i)}
                    >
                        <span className="xp-month-name">{MONTHS_SHORT[i]}</span>
                        <span className="xp-month-bar" aria-hidden="true">
                            <span style={{ height: `${Math.max(m.spent > 0 ? 8 : 0, (m.spent / max) * 100)}%` }} />
                        </span>
                        <span className="xp-month-amt">{m.count ? formatCompactINR(m.spent) : '—'}</span>
                    </button>
                );
            })}
        </div>
    );
};
