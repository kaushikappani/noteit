import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { ChatLeftText, Clipboard, X } from 'react-bootstrap-icons';
import { KNOWN_CATEGORIES, formatINR, localISODate, localTimezone, MAX_AMOUNT } from './expenseUtils';

/**
 * "From a message" for the add-expense sheet: a bank, card or UPI alert pasted (or shared into
 * the app) becomes the fields of an expense. The text goes to /api/expenses/import/parse, which
 * reads it with rules on NoteIt's own server — never an AI service — and doesn't keep it.
 *
 * `initialText`: text handed in from a share (Android) or a link; it is read at once.
 * onParsed(fields, text) → the parent prefills its form; onRemove asks it to undo that.
 * Remount (change `key`) to reset.
 */

const PARSE_URL = '/api/expenses/import/parse';
const MAX_TEXT = 2000;

const parseErrorMessage = (e) => {
    const res = e && e.response;
    if (!res) return "Couldn't reach the server. Check your connection and try again.";
    if (res.status === 429) return "That's a lot of messages at once. Try again in a few minutes, or enter this one by hand.";
    return (res.data && res.data.message) || "Couldn't read that message.";
};

/** The server already validated; this only keeps the form from ever getting junk. */
const cleanResult = (data) => {
    const d = data && typeof data === 'object' ? data : {};
    const warnings = Array.isArray(d.warnings) ? d.warnings.filter((w) => typeof w === 'string' && w).slice(0, 4) : [];
    let date = typeof d.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : null;
    if (date && date > localISODate(new Date())) {
        date = null;
        warnings.push('The date in the message is after today, so today is used.');
    }
    return {
        cost: typeof d.cost === 'number' && Number.isFinite(d.cost) && d.cost > 0 && d.cost <= MAX_AMOUNT ? d.cost : null,
        description: typeof d.description === 'string' ? d.description.trim().slice(0, 80) : '',
        merchant: typeof d.merchant === 'string' ? d.merchant.trim().slice(0, 60) : '',
        category: KNOWN_CATEGORIES.includes(d.category) ? d.category : null,
        date,
        paymentMethod: typeof d.paymentMethod === 'string' ? d.paymentMethod : '',
        bankName: typeof d.bankName === 'string' ? d.bankName : '',
        warnings,
    };
};

const canReadClipboard = () => typeof navigator !== 'undefined' && !!(navigator.clipboard && navigator.clipboard.readText);

const MessageImport = ({ initialText = '', onParsed, onRemove, disabled }) => {
    const shared = typeof initialText === 'string' ? initialText : '';
    const [open, setOpen] = useState(!!shared);
    const [text, setText] = useState(shared);
    const [phase, setPhase] = useState('idle'); // idle | reading | done | error
    const [error, setError] = useState(null);
    const [result, setResult] = useState(null);
    const areaRef = useRef(null);
    const runRef = useRef(0);
    const onParsedRef = useRef(onParsed);
    onParsedRef.current = onParsed;

    const read = async (value) => {
        const body = String(value || '').trim().slice(0, MAX_TEXT);
        if (!body) {
            setError('Paste the text of the message first.');
            setPhase('error');
            return;
        }
        const run = ++runRef.current;
        setPhase('reading');
        setError(null);
        try {
            const { data } = await axios.post(PARSE_URL, { text: body, tz: localTimezone() }, { withCredentials: true, headers: { 'Content-Type': 'application/json' } });
            if (run !== runRef.current) return;
            const clean = cleanResult(data);
            setResult(clean);
            setPhase('done');
            onParsedRef.current(clean, body);
        } catch (e) {
            if (run !== runRef.current) return;
            setError(parseErrorMessage(e));
            setPhase('error');
        }
    };

    // Shared-in text is read straight away.
    useEffect(() => {
        if (shared) read(shared);
        return () => {
            runRef.current += 1;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (open && phase === 'idle' && !shared && areaRef.current) areaRef.current.focus();
    }, [open, phase, shared]);

    const paste = async () => {
        try {
            const clip = await navigator.clipboard.readText();
            if (clip && clip.trim()) {
                setText(clip);
                read(clip);
            } else {
                setError('Nothing to paste. Copy the message first.');
                setPhase('error');
            }
        } catch (e) {
            // Permission refused or unsupported: the text box is right there.
            if (areaRef.current) areaRef.current.focus();
        }
    };

    const remove = () => {
        runRef.current += 1;
        setResult(null);
        setError(null);
        setPhase('idle');
        setText('');
        setOpen(false);
        onRemove();
    };

    if (!open) {
        return (
            <div className="xp-msg">
                <button type="button" className="xp-rc-btn" onClick={() => setOpen(true)} disabled={disabled}>
                    <ChatLeftText aria-hidden="true" /> From a bank / UPI message
                </button>
            </div>
        );
    }

    if (phase === 'done' && result) {
        const bits = [
            result.cost !== null ? formatINR(result.cost, !Number.isInteger(result.cost)) : null,
            result.merchant || result.description || null,
            result.paymentMethod ? `via ${result.paymentMethod}${result.bankName ? ` · ${result.bankName}` : ''}` : result.bankName || null,
        ].filter(Boolean);
        return (
            <div className="xp-msg">
                <div className="xp-rc-card done">
                    <span className="xp-msg-icon" aria-hidden="true">
                        <ChatLeftText />
                    </span>
                    <div className="xp-rc-text">
                        <strong>Read from the message</strong>
                        <span>{bits.join(' · ')}</span>
                    </div>
                    <button type="button" className="xp-rc-x" onClick={remove} aria-label="Remove the message and clear what it filled in" title="Remove" disabled={disabled}>
                        <X aria-hidden="true" />
                    </button>
                </div>
                {result.warnings.length > 0 && (
                    <ul className="xp-rc-warn" aria-label="Please check">
                        {result.warnings.map((w) => (
                            <li key={w}>{w}</li>
                        ))}
                    </ul>
                )}
            </div>
        );
    }

    return (
        <div className="xp-msg">
            <div className="xp-msg-head">
                <span className="xp-sheet-label">Bank / UPI message</span>
                <button type="button" className="xp-rc-x" onClick={remove} aria-label="Close" title="Close" disabled={disabled || phase === 'reading'}>
                    <X aria-hidden="true" />
                </button>
            </div>
            <textarea
                ref={areaRef}
                className={`xp-sheet-input xp-msg-text ${phase === 'error' ? 'invalid' : ''}`}
                rows={3}
                maxLength={MAX_TEXT}
                placeholder="Paste the SMS or app message here, e.g. Rs.450.00 debited from A/c XX1234 to VPA swiggy@ybl…"
                aria-label="Message text"
                value={text}
                disabled={disabled || phase === 'reading'}
                onChange={(e) => {
                    setText(e.target.value);
                    if (phase === 'error') setPhase('idle');
                }}
            />
            {error && (
                <p className="xp-sheet-error" role="alert">
                    {error}
                </p>
            )}
            <div className="xp-rc-actions">
                {canReadClipboard() && (
                    <button type="button" className="xp-rc-btn" onClick={paste} disabled={disabled || phase === 'reading'}>
                        <Clipboard aria-hidden="true" /> Paste
                    </button>
                )}
                <button type="button" className="xp-rc-btn primary" onClick={() => read(text)} disabled={disabled || phase === 'reading' || !text.trim()}>
                    {phase === 'reading' ? <span className="xp-spinner" aria-hidden="true" /> : <ChatLeftText aria-hidden="true" />}
                    {phase === 'reading' ? 'Reading…' : 'Read message'}
                </button>
            </div>
            <p className="xp-msg-hint">
                Read on NoteIt's server, never by an outside AI, and not kept. On Android you can also share a message
                straight to NoteIt; on iPhone, copy it and paste it here.
            </p>
        </div>
    );
};

export default MessageImport;
