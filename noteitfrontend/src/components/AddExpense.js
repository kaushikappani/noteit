import React, { useEffect, useRef, useState } from 'react';
import Modal from '@mui/material/Modal';
import axios from 'axios';
import Notification from './Notification';
import { categoryColor, cleanAmount, formatINR, KNOWN_CATEGORIES, localISODate, MAX_AMOUNT } from './expenses/expenseUtils';
import ReceiptScan from './expenses/ReceiptScan';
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

// Receipt saves go through the strict validator, which caps descriptions at 80 characters.
const RECEIPT_DESCRIPTION_MAX = 80;

const validate = ({ amount, category, description, date }, fromReceipt) => {
    const errors = {};
    const value = Number(amount);
    if (!amount || !Number.isFinite(value) || value <= 0) errors.amount = 'Enter an amount';
    else if (value > MAX_AMOUNT) errors.amount = 'That amount looks too large';
    if (!category) errors.category = 'Pick a category';
    if (!description.trim()) errors.description = 'Add a short description';
    else if (fromReceipt && description.trim().length > RECEIPT_DESCRIPTION_MAX) errors.description = `Keep it under ${RECEIPT_DESCRIPTION_MAX} characters`;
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

const AddExpense = ({ fetchExpenses, children }) => {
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
    const [scanKey, setScanKey] = useState(0);
    const beforeScanRef = useRef(null);
    const amountRef = useRef(null);
    const descriptionRef = useRef(null);
    const keyboardVars = useKeyboardInset(open);

    const errors = validate(form, !!receipt);
    const showErrors = touched ? errors : {};
    const today = localToday();
    const yesterday = localYesterday();
    const fromReceipt = (field) => !!(receipt && receipt.filled[field]);

    const set = (field) => (value) => {
        if (fromReceipt(field) && form[field] !== value) {
            setReceipt((r) => (r ? { ...r, filled: { ...r.filled, [field]: false } } : r));
        }
        setForm((f) => ({ ...f, [field]: value }));
    };

    const focusAmount = () => setTimeout(() => amountRef.current && amountRef.current.focus(), 60);

    const clearReceipt = () => {
        setReceipt(null);
        beforeScanRef.current = null;
        setScanKey((k) => k + 1); // remounts ReceiptScan back to its buttons
    };

    const handleOpen = () => {
        setForm((f) => ({ ...emptyForm(), category: f.category || readLastCategory() }));
        setTouched(false);
        setError(null);
        setSavedNote(null);
        clearReceipt();
        setOpen(true);
        focusAmount();
    };

    const applyReceipt = (scanned) => {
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
        setReceipt({ filled });
        setTouched(false);
        setError(null);
        setSavedNote(null);
        // Without a total the amount is the one thing left to type; otherwise keep the keyboard
        // down so the prefilled form can be reviewed in full.
        if (scanned.cost === null) focusAmount();
        else if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    };

    // Undo the scan: fields it filled and the user hasn't touched go back to what they were.
    const removeReceipt = () => {
        const before = beforeScanRef.current;
        const filled = receipt ? receipt.filled : {};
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
        beforeScanRef.current = null;
    };

    const handleClose = () => {
        if (!saving) setOpen(false);
    };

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
        // A scanned-in expense goes through the receipt route so its source is recorded.
        const url = receipt ? '/api/expenses/receipt/save' : '/api/expenses/add';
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
            ? `${formatINR(amountValue, !Number.isInteger(amountValue))}${fromReceipt('amount') ? ' · total from the receipt' : ''}`
            : 'How much did you spend?';
    const receiptTag = (field) => (fromReceipt(field) ? <span className="xp-rc-tag">from receipt</span> : null);

    return (
        <div>
            <Notification alert={alert} setAlert={setAlert} />

            <div onClick={handleOpen}>{children}</div>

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
                        <ReceiptScan key={scanKey} onScanned={applyReceipt} onRemove={removeReceipt} disabled={saving} />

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
