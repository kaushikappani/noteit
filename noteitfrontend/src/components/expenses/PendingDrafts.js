import React, { useState } from 'react';
import { CheckLg, XLg } from 'react-bootstrap-icons';
import { Card, CategoryDot } from './ui';
import {
    categoryOf, draftDate, draftTitle, formatDraftAmount, formatShortDate, INCOME_CATEGORIES, isIncomeDraft, KNOWN_CATEGORIES,
} from './expenseUtils';
import DraftSheet from './DraftSheet';

const PAGE = 5;

// One tap can accept a draft only when it already has what an expense (or income) needs.
// Income drafts are always marked for review, but a confident one can still be accepted in one tap.
const readyToAccept = (d) => Number(d.cost) > 0 && (isIncomeDraft(d) ? INCOME_CATEGORIES : KNOWN_CATEGORIES).includes(d.category);

/**
 * Expenses (debit alerts) and income (credit alerts) drafted from Gmail, waiting for a yes/no.
 * Accept saves it as a real expense or income;
 * Decline removes it (the page holds the actual request back while its Undo toast is up).
 * Tapping a row opens the sheet to edit before accepting.
 */
const PendingDrafts = ({ drafts, acceptingId, onAccept, onDecline }) => {
    const [limit, setLimit] = useState(PAGE);
    const [openId, setOpenId] = useState(null);

    if (!drafts.length) return null;

    const open = drafts.find((d) => d._id === openId) || null;
    const shown = drafts.slice(0, limit);
    const count = drafts.length;

    const quickAccept = (d) => {
        if (readyToAccept(d)) onAccept(d, {});
        else setOpenId(d._id);
    };

    return (
        <Card
            className="xp-drafts"
            title={`${count} draft${count === 1 ? '' : 's'} from Gmail`}
            subtitle="Accept to add, or tap one to edit first."
        >
            <ul className="xp-draft-list">
                {shown.map((d) => {
                    const title = draftTitle(d);
                    const date = draftDate(d);
                    const income = isIncomeDraft(d);
                    const amount = `${income ? '+' : ''}${formatDraftAmount(d)}`;
                    const busy = acceptingId === d._id;
                    const meta = [income && 'Income', d.bankName, date && formatShortDate(date), d.senderDomain].filter(Boolean).join(' · ');
                    return (
                        <li key={d._id} className={`xp-draft-row ${busy ? 'busy' : ''}`} aria-busy={busy}>
                            <button
                                type="button"
                                className="xp-draft-main"
                                onClick={() => setOpenId(d._id)}
                                aria-label={`Review ${title}, ${amount}`}
                            >
                                <CategoryDot category={categoryOf(d)} />
                                <span className="xp-draft-text">
                                    <span className="xp-draft-title">{title}</span>
                                    {meta && <span className="xp-draft-meta">{meta}</span>}
                                </span>
                                <span className={`xp-draft-amt ${income ? 'xp-income-text' : ''}`}>
                                    {amount}
                                    {d.needsReview && <span className="xp-draft-check">Check</span>}
                                </span>
                            </button>
                            <button
                                type="button"
                                className="xp-draft-btn accept"
                                onClick={() => quickAccept(d)}
                                disabled={!!acceptingId}
                                aria-label={`Accept ${title}, ${amount}`}
                                title="Accept"
                            >
                                {busy ? <span className="xp-spinner" aria-hidden="true" /> : <CheckLg size={16} aria-hidden="true" />}
                                <span className="xp-draft-btn-label">Accept</span>
                            </button>
                            <button
                                type="button"
                                className="xp-draft-btn decline"
                                onClick={() => onDecline(d)}
                                disabled={busy}
                                aria-label={`Decline ${title}, ${amount}`}
                                title="Decline"
                            >
                                <XLg size={14} aria-hidden="true" />
                                <span className="xp-draft-btn-label">Decline</span>
                            </button>
                        </li>
                    );
                })}
            </ul>
            {count > limit && (
                <button type="button" className="xp-more-btn" onClick={() => setLimit((l) => l + PAGE * 4)}>
                    Show {Math.min(PAGE * 4, count - limit)} more
                </button>
            )}

            <DraftSheet
                draft={open}
                busy={!!open && acceptingId === open._id}
                onClose={() => setOpenId(null)}
                onAccept={async (fields) => {
                    const error = await onAccept(open, fields, { fromSheet: true });
                    if (!error) setOpenId(null);
                    return error;
                }}
                onDecline={(opts) => {
                    const target = open;
                    setOpenId(null);
                    onDecline(target, opts);
                }}
            />
        </Card>
    );
};

export default PendingDrafts;
