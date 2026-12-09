import React, { useEffect, useRef, useState } from 'react';
import Sheet from '../notesv2/Sheet';
import {
    categoryColor, cleanAmount, draftDate, draftTitle, formatINR, INCOME_CATEGORIES, isIncomeDraft, KNOWN_CATEGORIES,
    localISODate, MAX_AMOUNT,
} from './expenseUtils';
import '../../pages/NotesV2.css'; // .nv2-sheet* (Sheet's own styles live there)
import './addExpense.css'; // .xp-sheet-amount / -chip / -input, shared with the Add expense form

const DESCRIPTION_MAX = 80;

const localToday = () => localISODate(new Date());
const localYesterday = () => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return localISODate(d);
};

const pct = (x) => {
    if (x === null || x === undefined || x === '' || !Number.isFinite(Number(x))) return null;
    return `${Math.round(Number(x) * 100)}%`;
};

const categoriesFor = (draft) => (isIncomeDraft(draft) ? INCOME_CATEGORIES : KNOWN_CATEGORIES);

const formFor = (draft) => {
    const date = draftDate(draft);
    return {
        id: draft._id,
        amount: draft.cost === null || draft.cost === undefined ? '' : cleanAmount(draft.cost),
        category: categoriesFor(draft).includes(draft.category) ? draft.category : '',
        description: String(draft.description || draft.merchant || '').slice(0, DESCRIPTION_MAX),
        date: date ? localISODate(date) : localToday(),
    };
};

// Same rules as the Add expense form (income may go without a description).
const validate = ({ amount, category, description, date }, income) => {
    const errors = {};
    const value = Number(amount);
    if (!amount || !Number.isFinite(value) || value <= 0) errors.amount = 'Enter an amount';
    else if (value > MAX_AMOUNT) errors.amount = 'That amount looks too large';
    if (!category) errors.category = 'Pick a category';
    if (!income && !description.trim()) errors.description = 'Add a short description';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.date = 'Pick a date';
    return errors;
};

/** Only what the person changed, so an untouched draft keeps the alert's exact time. */
const changedFields = (form, draft, initial) => {
    const fields = {};
    const cost = Number(form.amount);
    if (cost !== Number(draft.cost)) fields.cost = cost;
    if (form.category !== draft.category) fields.category = form.category;
    const description = form.description.trim();
    if (description !== String(draft.description || '')) fields.description = description;
    if (form.date !== initial.date) fields.date = form.date;
    return fields;
};

const ContextRow = ({ label, value }) =>
    value ? (
        <div className="xp-draft-ctx-row">
            <dt>{label}</dt>
            <dd>{value}</dd>
        </div>
    ) : null;

/** Edit a Gmail draft before accepting it. Bottom sheet on phones, dialog from 576px. */
const DraftSheet = ({ draft, busy, onClose, onAccept, onDecline }) => {
    const [form, setForm] = useState(null);
    const [touched, setTouched] = useState(false);
    const [error, setError] = useState(null);
    const [ignoreSender, setIgnoreSender] = useState(false);
    const initial = useRef(null);
    const amountRef = useRef(null);
    const descriptionRef = useRef(null);

    const draftId = draft ? draft._id : null;
    useEffect(() => {
        if (!draft) return;
        const f = formFor(draft);
        initial.current = f;
        setForm(f);
        setTouched(false);
        setError(null);
        setIgnoreSender(false);
        // Only when a different draft opens; later list refreshes must not wipe edits.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [draftId]);

    // The form belongs to the draft on screen (not one rendered before the effect above ran).
    const ready = !!draft && !!form && form.id === draft._id;
    const income = isIncomeDraft(draft);
    const errors = ready ? validate(form, income) : {};
    const showErrors = touched ? errors : {};
    const today = localToday();
    const yesterday = localYesterday();

    const set = (field) => (value) => setForm((f) => ({ ...f, [field]: value }));

    const accept = async () => {
        setTouched(true);
        setError(null);
        if (Object.keys(errors).length) {
            if (errors.amount) amountRef.current && amountRef.current.focus();
            else if (errors.description) descriptionRef.current && descriptionRef.current.focus();
            return;
        }
        const message = await onAccept(changedFields(form, draft, initial.current));
        if (message) setError(message);
    };

    const amountValue = ready ? Number(form.amount) : 0;
    const amountHint = showErrors.amount
        ? showErrors.amount
        : ready && form.amount && Number.isFinite(amountValue) && amountValue > 0
            ? formatINR(amountValue, !Number.isInteger(amountValue))
            : 'Amount';

    const paidVia = draft ? [draft.paymentMethod, draft.paymentChannel].filter(Boolean).join(' · ') : '';
    const confidence = draft
        ? [pct(draft.extractionConfidence) && `details ${pct(draft.extractionConfidence)}`, pct(draft.categoryConfidence) && `${income ? 'money in' : 'category'} ${pct(draft.categoryConfidence)}`]
            .filter(Boolean)
            .join(' · ')
        : '';
    const foreign = draft && draft.currency && String(draft.currency).toUpperCase() !== 'INR';

    return (
        <Sheet
            open={!!draft && ready}
            onClose={onClose}
            busy={busy}
            className="xp-draft-sheet"
            title={income ? 'Review income' : 'Review draft'}
            subtitle={draft ? (income && !draft.merchant ? `Credit alert from ${draft.bankName || draft.senderDomain || 'your bank'}` : `From ${draftTitle(draft)}`) : ''}
            footer={
                <>
                    <button type="button" className="nv2-sheet-btn" onClick={() => onDecline({ ignoreSender })} disabled={busy}>
                        Decline
                    </button>
                    <button type="submit" form="xp-draft-form" className="nv2-sheet-btn primary" disabled={busy}>
                        {busy ? 'Accepting…' : 'Accept'}
                    </button>
                </>
            }
        >
            {ready && (
                <form
                    id="xp-draft-form"
                    noValidate
                    onSubmit={(e) => {
                        e.preventDefault();
                        accept();
                    }}
                >
                    {income ? (
                        <p className="xp-draft-review">
                            Money that came in, read from a credit alert. Check it isn't a transfer from your own account or a refund
                            you already counted. Accepting adds it to your income, not your expenses.
                        </p>
                    ) : draft.needsReview && (
                        <p className="xp-draft-review">The model wasn't sure about this one. Check the details before accepting.</p>
                    )}

                    <label className={`xp-sheet-amount ${income ? 'income' : ''} ${showErrors.amount ? 'invalid' : ''}`}>
                        <span aria-hidden="true">{income ? '+₹' : '₹'}</span>
                        <input
                            ref={amountRef}
                            type="text"
                            inputMode="decimal"
                            enterKeyHint="next"
                            autoComplete="off"
                            placeholder="0"
                            aria-label="Amount in rupees"
                            aria-invalid={!!showErrors.amount}
                            value={form.amount}
                            onChange={(e) => set('amount')(cleanAmount(e.target.value))}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    descriptionRef.current && descriptionRef.current.focus();
                                }
                            }}
                        />
                    </label>
                    <p className={`xp-sheet-hint ${showErrors.amount ? 'bad' : ''}`} aria-live="polite">
                        {amountHint}
                        {foreign ? ` · alert was in ${String(draft.currency).toUpperCase()}` : ''}
                    </p>

                    <fieldset>
                        <legend className="xp-sheet-label">Category{showErrors.category ? ` — ${showErrors.category}` : ''}</legend>
                        <div className={`xp-sheet-chips ${showErrors.category ? 'invalid' : ''}`} role="radiogroup">
                            {categoriesFor(draft).map((c) => (
                                <label key={c} className={`xp-sheet-chip ${form.category === c ? 'active' : ''}`}>
                                    <input
                                        type="radio"
                                        name="xp-draft-category"
                                        value={c}
                                        checked={form.category === c}
                                        onChange={() => set('category')(c)}
                                    />
                                    <i style={{ background: categoryColor(c) }} aria-hidden="true" />
                                    {c}
                                </label>
                            ))}
                        </div>
                    </fieldset>

                    <fieldset>
                        <label className="xp-sheet-label" htmlFor="xp-draft-description">
                            {income ? 'From / what for?' : 'What for?'}{showErrors.description ? ` — ${showErrors.description}` : ''}
                        </label>
                        <input
                            id="xp-draft-description"
                            ref={descriptionRef}
                            className={`xp-sheet-input ${showErrors.description ? 'invalid' : ''}`}
                            type="text"
                            enterKeyHint="done"
                            autoCapitalize="sentences"
                            maxLength={DESCRIPTION_MAX}
                            placeholder={income ? 'e.g. Acme Corp salary' : 'e.g. Groceries, Uber, Rent'}
                            value={form.description}
                            onChange={(e) => set('description')(e.target.value)}
                        />
                    </fieldset>

                    <fieldset>
                        <legend className="xp-sheet-label">Date{showErrors.date ? ` — ${showErrors.date}` : ''}</legend>
                        <div className="xp-sheet-date">
                            <button
                                type="button"
                                className={`xp-sheet-chip ${form.date === today ? 'active' : ''}`}
                                onClick={() => set('date')(today)}
                            >
                                Today
                            </button>
                            <button
                                type="button"
                                className={`xp-sheet-chip ${form.date === yesterday ? 'active' : ''}`}
                                onClick={() => set('date')(yesterday)}
                            >
                                Yesterday
                            </button>
                            <input
                                className={`xp-sheet-input ${showErrors.date ? 'invalid' : ''}`}
                                type="date"
                                aria-label="Date"
                                value={form.date}
                                onChange={(e) => set('date')(e.target.value)}
                            />
                        </div>
                    </fieldset>

                    <dl className="xp-draft-ctx" aria-label="From the alert">
                        <ContextRow label={income ? 'From' : 'Merchant'} value={draft.merchant} />
                        <ContextRow label="Bank" value={draft.bankName} />
                        <ContextRow label="Sender" value={draft.senderDomain} />
                        <ContextRow label={income ? 'Via' : 'Paid via'} value={paidVia} />
                        <ContextRow label="Card" value={draft.cardId} />
                        <ContextRow label="Confidence" value={confidence} />
                    </dl>

                    {draft.senderDomain && (
                        <label className="xp-draft-ignore">
                            <input type="checkbox" checked={ignoreSender} onChange={(e) => setIgnoreSender(e.target.checked)} />
                            <span>If I decline, stop drafting from {draft.senderDomain}</span>
                        </label>
                    )}

                    {error && <p className="nv2-sheet-error" role="alert">{error}</p>}
                </form>
            )}
        </Sheet>
    );
};

export default DraftSheet;
