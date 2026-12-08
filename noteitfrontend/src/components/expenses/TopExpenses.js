import React from 'react';
import { Card, CategoryDot } from './ui';
import { costOf, formatINR, formatShortDate, isInvestment } from './expenseUtils';

const TopExpenses = ({ items, title = 'Biggest spends', limit = 5 }) => {
    const spends = items.filter((e) => !isInvestment(e));
    const total = spends.reduce((s, e) => s + costOf(e), 0);
    const top = [...spends].sort((a, b) => costOf(b) - costOf(a)).slice(0, limit);
    if (!top.length) return null;
    const topShare = total ? (top.reduce((s, e) => s + costOf(e), 0) / total) * 100 : 0;

    return (
        <Card title={title} subtitle={`These ${top.length} make up ${Math.round(topShare)}% of spending`}>
            <ol className="xp-top-list">
                {top.map((e, i) => (
                    <li key={e._id || i} className="xp-top-row">
                        <span className="xp-top-rank">{i + 1}</span>
                        <span className="xp-top-main">
                            <span className="xp-top-desc">{e.description || 'Untitled'}</span>
                            <span className="xp-top-meta">
                                <CategoryDot category={e.category} /> {e.category || 'Others'} · {formatShortDate(e._date)}
                            </span>
                        </span>
                        <span className="xp-top-amt">
                            {formatINR(costOf(e), true)}
                            <span className="xp-top-share">{total ? Math.round((costOf(e) / total) * 100) : 0}%</span>
                        </span>
                    </li>
                ))}
            </ol>
        </Card>
    );
};

export default TopExpenses;
