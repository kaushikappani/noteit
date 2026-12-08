import React from 'react';
import { ArrowDownShort, ArrowUpShort } from 'react-bootstrap-icons';
import { categoryColor, formatPct } from './expenseUtils';

export const Card = ({ title, subtitle, action, className = '', children }) => (
    <section className={`xp-card ${className}`}>
        {(title || action) && (
            <header className="xp-card-head">
                <div>
                    {title && <h3 className="xp-card-title">{title}</h3>}
                    {subtitle && <div className="xp-card-sub">{subtitle}</div>}
                </div>
                {action && <div className="xp-card-action">{action}</div>}
            </header>
        )}
        {children}
    </section>
);

export const CategoryDot = ({ category }) => (
    <span className="xp-dot" style={{ backgroundColor: categoryColor(category) }} aria-hidden="true" />
);

// Change indicator: arrow + words, so colour never carries the meaning alone.
// For spending "up" is worse; pass goodWhenUp for investments. `than` names the comparison
// ("12% more than November" / "Same as November"); `suffix` is appended as-is.
export const Delta = ({ pct, goodWhenUp = false, than, suffix }) => {
    if (pct === null || pct === undefined || !Number.isFinite(pct)) return null;
    const flat = Math.abs(pct) < 0.5;
    const up = pct > 0;
    const good = flat ? null : up === goodWhenUp;
    const cls = flat ? 'xp-delta-flat' : good ? 'xp-delta-good' : 'xp-delta-bad';
    let words = flat ? 'Same' : `${formatPct(pct)} ${up ? 'more' : 'less'}`;
    if (than) words += flat ? ` as ${than}` : ` than ${than}`;
    if (suffix) words += ` ${suffix}`;
    return (
        <span className={`xp-delta ${cls}`}>
            {!flat && (up ? <ArrowUpShort size={16} aria-hidden="true" /> : <ArrowDownShort size={16} aria-hidden="true" />)}
            {words}
        </span>
    );
};

export const Segmented = ({ options, value, onChange, label, size }) => (
    <div className={`xp-seg ${size === 'sm' ? 'xp-seg-sm' : ''}`} role="tablist" aria-label={label}>
        {options.map((o) => (
            <button
                key={o.value}
                type="button"
                role="tab"
                aria-selected={value === o.value}
                className={`xp-seg-btn ${value === o.value ? 'active' : ''}`}
                onClick={() => onChange(o.value)}
            >
                {o.label}
            </button>
        ))}
    </div>
);
