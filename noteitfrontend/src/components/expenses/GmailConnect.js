import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, Envelope, ExclamationTriangle } from 'react-bootstrap-icons';
import { Card } from './ui';
import { errorMessage, startGmailConnect, timeAgo } from './gmailApi';

const GMAIL_EXPLAINER =
    'Read-only. Only bank, card & UPI transaction alerts are processed: debits become expense drafts, and credits (salary, interest, refunds) become income drafts you check before accepting. OTPs and other mail are skipped by code before our model sees them. Emails are never stored, and nothing is sent to outside AI services. Delink anytime.';

const OPEN_KEY = 'noteit.expenses.gmailCard.';

// Expanded/collapsed is remembered per state: the explainer starts open until Gmail is
// linked; once linked the card is a single row unless opened.
const readOpen = (mode, fallback) => {
    try {
        const v = window.localStorage.getItem(OPEN_KEY + mode);
        return v === null ? fallback : v === '1';
    } catch (_) {
        return fallback;
    }
};

const writeOpen = (mode, open) => {
    try {
        window.localStorage.setItem(OPEN_KEY + mode, open ? '1' : '0');
    } catch (_) {
        // private mode — not remembering is fine
    }
};

// A narrow row trims the name, never the domain: "appani.kau…@gmail.com".
const Mailbox = ({ address }) => {
    const at = address.lastIndexOf('@');
    return (
        <span className="xp-gmail-mailbox">
            <span className="xp-gmail-local">{at > 0 ? address.slice(0, at) : address}</span>
            {at > 0 && <span className="xp-gmail-domain">{address.slice(at)}</span>}
        </span>
    );
};

/**
 * Expense page → link Gmail so bank / card / UPI alerts become draft expenses (debits) and income (credits).
 * Compact on purpose: once linked it is one row (mailbox, last sync, Sync now).
 */
const GmailConnect = ({ status, syncRequesting, onSync }) => {
    const [connecting, setConnecting] = useState(false);
    const [error, setError] = useState(null);
    const [, setTick] = useState(0);

    const linked = !!status.connected;
    const removed = linked && (status.status === 'revoked' || status.status === 'error');
    const mode = linked ? 'linked' : 'connect';
    const [open, setOpen] = useState(() => readOpen(mode, !linked));

    useEffect(() => {
        setOpen(readOpen(mode, mode === 'connect'));
    }, [mode]);

    // Keep "Synced 5m ago" honest while the page stays open.
    useEffect(() => {
        if (!linked) return undefined;
        const id = setInterval(() => setTick((t) => t + 1), 60000);
        return () => clearInterval(id);
    }, [linked]);

    const toggle = () => {
        setOpen((o) => {
            writeOpen(mode, !o);
            return !o;
        });
    };

    const connect = async () => {
        setConnecting(true);
        setError(null);
        try {
            await startGmailConnect('/expensetracker');
            // The browser is leaving for Google; keep the busy state until it does.
        } catch (e) {
            setError(errorMessage(e));
            setConnecting(false);
        }
    };

    if (removed) {
        return (
            <Card className="xp-gmail xp-gmail-removed">
                <div className="xp-gmail-row">
                    <div className="xp-gmail-head">
                        <span className="xp-gmail-icon warn" aria-hidden="true"><ExclamationTriangle size={16} /></span>
                        <span className="xp-gmail-text">
                            <span className="xp-gmail-title wrap">Gmail access was removed</span>
                            {status.mailbox && <span className="xp-gmail-sub">{status.mailbox}</span>}
                        </span>
                    </div>
                    <button type="button" className="xp-gmail-btn primary" onClick={connect} disabled={connecting}>
                        {connecting ? 'Opening…' : 'Reconnect'}
                    </button>
                </div>
                {error && <p className="xp-gmail-error" role="alert">{error}</p>}
            </Card>
        );
    }

    if (!linked) {
        return (
            <Card className="xp-gmail">
                <button
                    type="button"
                    className="xp-gmail-head xp-gmail-toggle"
                    aria-expanded={open}
                    aria-controls="xp-gmail-details"
                    onClick={toggle}
                >
                    <span className="xp-gmail-icon" aria-hidden="true"><Envelope size={16} /></span>
                    <span className="xp-gmail-text">
                        <span className="xp-gmail-title">Add expenses &amp; income from Gmail</span>
                        <span className="xp-gmail-sub wrap">Bank, card &amp; UPI alerts become drafts you approve</span>
                    </span>
                    <ChevronDown size={16} className={`xp-gmail-chev ${open ? 'open' : ''}`} aria-hidden="true" />
                </button>
                {open && (
                    <div id="xp-gmail-details" className="xp-gmail-details">
                        <p className="xp-gmail-note">{GMAIL_EXPLAINER}</p>
                        <button type="button" className="xp-gmail-btn primary wide" onClick={connect} disabled={connecting}>
                            {connecting ? 'Opening Google…' : 'Connect Gmail'}
                        </button>
                    </div>
                )}
                {error && <p className="xp-gmail-error" role="alert">{error}</p>}
            </Card>
        );
    }

    const syncing = !!status.syncing;
    const ago = timeAgo(status.lastSyncAt);

    return (
        <Card className="xp-gmail">
            <div className="xp-gmail-row">
                <button
                    type="button"
                    className="xp-gmail-head xp-gmail-toggle"
                    aria-expanded={open}
                    aria-controls="xp-gmail-details"
                    onClick={toggle}
                >
                    <span className="xp-gmail-icon" aria-hidden="true"><Envelope size={16} /></span>
                    <span className="xp-gmail-text">
                        <span className="xp-gmail-title linked">
                            <span className="xp-gmail-label">Linked:</span>
                            <Mailbox address={status.mailbox || 'Gmail'} />
                        </span>
                        <span className="xp-gmail-sub" aria-live="polite">
                            {syncing ? (
                                <>
                                    <span className="xp-spinner" aria-hidden="true" /> Syncing…
                                </>
                            ) : ago ? `Synced ${ago}` : 'Not synced yet'}
                            <ChevronDown size={12} className={`xp-gmail-chev ${open ? 'open' : ''}`} aria-hidden="true" />
                        </span>
                    </span>
                </button>
                <button
                    type="button"
                    className="xp-gmail-btn"
                    onClick={onSync}
                    disabled={syncing || syncRequesting || !status.modelReady}
                >
                    Sync now
                </button>
            </div>
            {!status.modelReady && (
                <p className="xp-gmail-note xp-gmail-muted">
                    Linked. Drafts will start appearing once the alert-reading model is installed on the server.
                </p>
            )}
            {open && (
                <div id="xp-gmail-details" className="xp-gmail-details">
                    <p className="xp-gmail-note">{GMAIL_EXPLAINER}</p>
                    <p className="xp-gmail-note">
                        To delink, go to <Link to="/profile">Profile</Link> → Connected Gmail.
                    </p>
                </div>
            )}
        </Card>
    );
};

export default GmailConnect;
