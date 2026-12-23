import React, { useEffect, useRef, useState } from 'react';
import Modal from '@mui/material/Modal';
import axios from 'axios';
import Notification from './Notification';
import { categoryColor, cleanAmount, formatINR, KNOWN_CATEGORIES, localISODate, MAX_AMOUNT } from './expenses/expenseUtils';
import useBackClose from '../hooks/useBackClose';
import ReceiptScan from './expenses/ReceiptScan';
import MessageImport from './expenses/MessageImport';
import './expenses/addExpense.css';

const localToday = () => localISODate(new Date());
const localYesterday = () => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return localISODate(d);
};

const LAST_CATEGORY_KEY = 'noteit.expenses.lastCategory';

const readLastCategory = () => {
    try {
        const c = window.localStorage.getItem(LAST_CATEGORY_KEY);
        return KNOWN_CATEGORIES.includes(c) ? c : '';
    } catch (_) {
        return '';
    }
};

// Receipt and message saves go through the strict validator, which caps descriptions at 80 characters.
const RECEIPT_DESCRIPTION_MAX = 80;

const validate = ({ amount, category, description, date }, strict) => {
    const errors = {};
    const value = Number(amount);
    if (!amount || !Number.isFinite(value) || value <= 0) errors.amount = 'Enter an amount';
    else if (value > MAX_AMOUNT) errors.amount = 'That amount looks too large';
    if (!category) errors.category = 'Pick a category';
    if (!description.trim()) errors.description = 'Add a short description';
    else if (strict && description.trim().length > RECEIPT_DESCRIPTION_MAX) errors.description = `Keep it under ${RECEIPT_DESCRIPTION_MAX} characters`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.date = 'Pick a date';
    return errors;
};

/**
 * Keep a bottom sheet above the on-screen keyboard. Mobile browsers no longer
 * shrink the layout viewport when the keyboard opens, so a `bottom: 0` sheet
 * would hide its Save button under it; the visual viewport says how much is covered.
 */
const useKeyboardInset = (active) => {
    const [vars, setVars] = useState({});
    useEffect(() => {
        const vv = window.visualViewport;
        if (!active || !vv) return undefined;
        const update = () => {
            const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
            setVars({ '--xp-kb': `${Math.round(covered)}px`, '--xp-vh': `${Math.round(vv.height * 0.94)}px` });
        };
        update();
        vv.addEventListener('resize', update);
        vv.addEventListener('scroll', update);
        return () => {
            vv.removeEventListener('resize', update);
            vv.removeEventListener('scroll', update);
        };
    }, [active]);
    return vars;
};

const emptyForm = () => ({ amount: '', category: readLastCategory(), description: '', date: localToday() });

/**
 * The add-expense sheet, opened from `children`. `request` opens it from outside — an app
 * shortcut (/expensetracker?add=1) or a bank / UPI message shared into the app or a link
 * (/expensetracker?text=…): { id, text? }; a new id opens the sheet again, with the text read
 * into the form.
 */
const AddExpense = ({ fetchExpenses, children, request = null }) => {
    const [open, setOpen] = useState(false);
    const [form, setForm] = useState(emptyForm);
    const [touched, setTouched] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const [savedNote, setSavedNote] = useState(null);
    const [alert, setAlert] = useState({ open: false, type: 'success', message: '' });
    // Set while the form holds a scan's values: { filled: { amount, category, description, date } }.
    // A field drops out of `filled` (and loses its highlight) once the user changes it.
    const [receipt, setReceipt] = useState(null);
    // Likewise for a bank / UPI message: { filled, text } — the text goes with the save, for de-duplication.
    const [message, setMessage] = useState(null);
    const [scanKey, setScanKey] = useState(0);
    const [sharedText, setSharedText] = useState('');
    const beforeScanRef = useRef(null);
    const amountRef = useRef(null);
    const descriptionRef = useRef(null);
    const keyboardVars = useKeyboardInset(open);

    const strict = !!(receipt || message);
    const errors = validate(form, strict);
    const showErrors = touched ? errors : {};
    const today = localToday();
    const yesterday = localYesterday();
    const source = receipt || message; // what prefilled the form, if anything
    const fromReceipt = (field) => !!(source && source.filled[field]);

    const set = (field) => (value) => {
        if (fromReceipt(field) && form[field] !== value) {
            const drop = (r) => (r ? { ...r, filled: { ...r.filled, [field]: false } } : r);
            setReceipt(drop);
            setMessage(drop);
        }
        setForm((f) => ({ ...f, [field]: value }));
    };

    const focusAmount = () => setTimeout(() => amountRef.current && amountRef.current.focus(), 60);

    const clearReceipt = () => {
        setReceipt(null);
        setMessage(null);
        setSharedText('');
        beforeScanRef.current = null;
        setScanKey((k) => k + 1); // remounts ReceiptScan / MessageImport back to their buttons
    };

    /** Open the sheet; `shared` is the text of a message handed in from outside (else nothing). */
    const handleOpen = (shared) => {
        const text = typeof shared === 'string' ? shared : ''; // a click event is not a message
        setForm((f) => ({ ...emptyForm(), category: f.category || readLastCategory() }));
        setTouched(false);
        setError(null);
        setSavedNote(null);
        clearReceipt();
        setSharedText(text);
        setOpen(true);
        if (!text) focusAmount();
    };

    const requestId = request && request.id;
    useEffect(() => {
        if (requestId) handleOpen((request && request.text) || '');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [requestId]);

    const prefill = (scanned) => {
        const values = {};
        if (scanned.cost !== null) values.amount = cleanAmount(String(scanned.cost));
        if (scanned.description) values.description = scanned.description;
        if (scanned.category) values.category = scanned.category;
        if (scanned.date) values.date = scanned.date;
        const filled = {};
        Object.keys(values).forEach((k) => {
            filled[k] = true;
        });
        setForm((f) => {
            beforeScanRef.current = f;
            return { ...f, ...values };
        });
        setTouched(false);
        setError(null);
        setSavedNote(null);
        // Without an amount it is the one thing left to type; otherwise keep the keyboard
        // down so the prefilled form can be reviewed in full.
        if (scanned.cost === null) focusAmount();
        else if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        return filled;
    };

    const applyReceipt = (scanned) => {
        setMessage(null);
        setReceipt({ filled: prefill(scanned) });
    };

    const applyMessage = (parsed, text) => {
        setReceipt(null);
        setMessage({ filled: prefill(parsed), text });
    };

    // Undo the scan / message: fields it filled and the user hasn't touched go back to what they were.
    const removeReceipt = () => {
        const before = beforeScanRef.current;
        const filled = source ? source.filled : {};
        if (before) {
            setForm((f) => {
                const next = { ...f };
                Object.keys(filled).forEach((k) => {
                    if (filled[k]) next[k] = before[k];
                });
                return next;
            });
        }
        setReceipt(null);
        setMessage(null);
        setSharedText('');
        beforeScanRef.current = null;
    };

    const handleClose = () => {
        if (!saving) setOpen(false);
    };
    useBackClose(open, handleClose);

    const save = async (addAnother) => {
        setTouched(true);
        setError(null);
        if (Object.keys(errors).length) {
            if (errors.amount) amountRef.current && amountRef.current.focus();
            else if (errors.description) descriptionRef.current && descriptionRef.current.focus();
            return;
        }

        setSaving(true);
        const payload = {
            cost: Number(form.amount),
            category: form.category,
            description: form.description.trim(),
            date: form.date,
        };
        // A scanned-in or message-read expense goes through its own route so its source is recorded
        // (and the same message can't be added twice).
        const url = message ? '/api/expenses/import/save' : receipt ? '/api/expenses/receipt/save' : '/api/expenses/add';
        if (message && message.text) payload.text = message.text;
        try {
            await axios.post(url, payload, { withCredentials: true, headers: { 'Content-Type': 'application/json' } });
            try {
                window.localStorage.setItem(LAST_CATEGORY_KEY, payload.category);
            } catch (_) {
                // private mode — not remembering is fine
            }
            fetchExpenses();
            setTouched(false);
            clearReceipt();
            if (addAnother) {
                // Same category and date are the likely next entry; only the specifics reset.
                setForm((f) => ({ ...f, amount: '', description: '' }));
                setSavedNote(`Saved ${formatINR(payload.cost, true)} · ${payload.category} · ${payload.description}`);
                focusAmount();
            } else {
                setOpen(false);
                setForm(emptyForm());
                setAlert({ open: true, type: 'success', message: `Added ${formatINR(payload.cost, true)} · ${payload.category}` });
            }
        } catch (e) {
            setError((e.response && e.response.data && e.response.data.message) || e.message || 'Could not save. Try again.');
        } finally {
            setSaving(false);
        }
    };

    const amountValue = Number(form.amount);
    const amountHint = showErrors.amount
        ? showErrors.amount
        : form.amount && Number.isFinite(amountValue) && amountValue > 0
            ? `${formatINR(amountValue, !Number.isInteger(amountValue))}${fromReceipt('amount') ? (message ? ' · from the message' : ' · total from the receipt') : ''}`
            : 'How much did you spend?';
    const receiptTag = (field) => (fromReceipt(field) ? <span className="xp-rc-tag">{message ? 'from message' : 'from receipt'}</span> : null);

    return (
        <div>
            <Notification alert={alert} setAlert={setAlert} />

            <div onClick={() => handleOpen()}>{children}</div>

            <Modal open={open} onClose={handleClose} disableAutoFocus aria-labelledby="xp-add-title">
                <div className="xp-sheet" style={keyboardVars} role="dialog" aria-modal="true" aria-labelledby="xp-add-title" tabIndex={-1}>
                    <div className="xp-sheet-handle" aria-hidden="true" />
                    <div className="xp-sheet-head">
                        <h2 id="xp-add-title">Add expense</h2>
                        <button type="button" className="xp-sheet-close" onClick={handleClose} aria-label="Close">×</button>
                    </div>

                    <form
                        id="xp-add-form"
                        className="xp-sheet-body"
                        noValidate
                        onSubmit={(e) => {
                            e.preventDefault();
                            save(false);
                        }}
                    >
                        {!message && <ReceiptScan key={`scan-${scanKey}`} onScanned={applyReceipt} onRemove={removeReceipt} disabled={saving} />}
                        {!receipt && (
                            <MessageImport key={`msg-${scanKey}`} initialText={sharedText} onParsed={applyMessage} onRemove={removeReceipt} disabled={saving} />
                        )}

                        <label className={`xp-sheet-amount ${showErrors.amount ? 'invalid' : ''} ${fromReceipt('amount') ? 'from-receipt' : ''}`}>
                            <span aria-hidden="true">₹</span>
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
                        <p className={`xp-sheet-hint ${showErrors.amount ? 'bad' : ''}`} aria-live="polite">{amountHint}</p>

                        <fieldset>
                            <legend className="xp-sheet-label">Category{showErrors.category ? ` — ${showErrors.category}` : ''}{receiptTag('category')}</legend>
                            <div className={`xp-sheet-chips ${showErrors.category ? 'invalid' : ''} ${fromReceipt('category') ? 'from-receipt' : ''}`} role="radiogroup">
                                {KNOWN_CATEGORIES.map((c) => (
                                    <label key={c} className={`xp-sheet-chip ${form.category === c ? 'active' : ''}`}>
                                        <input
                                            type="radio"
                                            name="xp-category"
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
                            <label className="xp-sheet-label" htmlFor="xp-add-description">
                                What for?{showErrors.description ? ` — ${showErrors.description}` : ''}{receiptTag('description')}
                            </label>
                            <input
                                id="xp-add-description"
                                ref={descriptionRef}
                                className={`xp-sheet-input ${showErrors.description ? 'invalid' : ''} ${fromReceipt('description') ? 'from-receipt' : ''}`}
                                type="text"
                                enterKeyHint="done"
                                autoCapitalize="sentences"
                                maxLength={receipt ? RECEIPT_DESCRIPTION_MAX : 200}
                                placeholder="e.g. Groceries, Uber, Rent"
                                value={form.description}
                                onChange={(e) => set('description')(e.target.value)}
                            />
                        </fieldset>

                        <fieldset>
                            <legend className="xp-sheet-label">Date{receiptTag('date')}</legend>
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
                                    className={`xp-sheet-input ${showErrors.date ? 'invalid' : ''} ${fromReceipt('date') ? 'from-receipt' : ''}`}
                                    type="date"
                                    aria-label="Date"
                                    value={form.date}
                                    onChange={(e) => set('date')(e.target.value)}
                                />
                            </div>
                        </fieldset>

                        {error && <p className="xp-sheet-error" role="alert">{error}</p>}
                        {savedNote && !error && <p className="xp-sheet-saved" aria-live="polite">✓ {savedNote}</p>}
                    </form>

                    <div className="xp-sheet-foot">
                        <button type="button" className="xp-sheet-btn" disabled={saving} onClick={() => save(true)}>
                            Save &amp; add another
                        </button>
                        <button type="submit" form="xp-add-form" className="xp-sheet-btn primary" disabled={saving}>
                            {saving ? 'Saving…' : 'Save'}
                        </button>
                    </div>
                </div>
            </Modal>
        </div>
    );
};

export default AddExpense;
