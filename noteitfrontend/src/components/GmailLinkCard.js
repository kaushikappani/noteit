import React, { useEffect, useState } from 'react';
import { useHistory, useLocation } from 'react-router';
import {
    disconnectGmail, errorMessage, getGmailStatus, gmailResultMessage, readGmailResult, startGmailConnect, stripGmailQuery, timeAgo,
} from './expenses/gmailApi';
import './css/sessions.css';

/**
 * Profile → "Connected Gmail": the linked mailbox with a one-click Delink (no confirm — it is
 * easy to link again), or a Connect button. Hidden when the server has the feature off.
 */
const GmailLinkCard = () => {
    const history = useHistory();
    const location = useLocation();
    const [status, setStatus] = useState(null);
    const [busy, setBusy] = useState(null);
    const [error, setError] = useState(null);
    const [notice, setNotice] = useState(null);

    useEffect(() => {
        let alive = true;
        const result = readGmailResult(location.search);
        if (result) stripGmailQuery(history, location);
        getGmailStatus()
            .then((s) => {
                if (!alive) return;
                setStatus(s);
                if (result) setNotice(gmailResultMessage(result, s && s.mailbox));
            })
            .catch(() => {
                // No status (old server, network): leave the card hidden.
            });
        return () => {
            alive = false;
        };
        // Once per visit; stripping the query changes `location`, which must not re-run this.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    if (!status || !status.enabled) return null;

    const connect = async () => {
        setBusy('connect');
        setError(null);
        setNotice(null);
        try {
            await startGmailConnect('/profile');
            // The browser is leaving for Google; stay busy until it does.
        } catch (e) {
            setError(errorMessage(e));
            setBusy(null);
        }
    };

    const delink = async () => {
        setBusy('delink');
        setError(null);
        setNotice(null);
        try {
            await disconnectGmail();
            setStatus((s) => ({ ...s, connected: false, mailbox: null, status: null, lastSyncAt: null, syncing: false, pendingCount: 0 }));
            setNotice({ type: 'success', message: 'Gmail delinked. Access revoked and Gmail drafts deleted.' });
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setBusy(null);
        }
    };

    const removed = status.status === 'revoked' || status.status === 'error';
    const ago = timeAgo(status.lastSyncAt);

    return (
        <section className="ss-card" aria-labelledby="gl-title">
            <h3 id="gl-title" className="ss-title">Connected Gmail</h3>

            {notice && (
                <p className={`ss-notice ${notice.type === 'error' ? 'bad' : notice.type === 'success' ? 'good' : ''}`} role="status">
                    {notice.message}
                </p>
            )}
            {error && <p className="ss-error" role="alert">{error}</p>}

            {status.connected ? (
                <>
                    <p className="ss-sub">
                        Bank, card &amp; UPI alerts from this inbox become drafts: debits as expenses, credits (salary, interest,
                        refunds) as income. Read-only.
                    </p>
                    <ul className="ss-list">
                        <li className="ss-row">
                            <span className="ss-icon" aria-hidden="true">📧</span>
                            <div className="ss-info">
                                <div className="ss-name">
                                    <span className="ss-ellipsis">{status.mailbox || 'Gmail'}</span>
                                    <span className={`ss-tag ${removed ? 'warn' : 'ok'}`}>{removed ? 'Access removed' : 'Active'}</span>
                                </div>
                                <div className="ss-meta">
                                    {removed ? 'Reconnect to keep getting drafts' : ago ? `Synced ${ago}` : 'Not synced yet'}
                                </div>
                            </div>
                            <button
                                type="button"
                                className="ss-btn danger"
                                onClick={delink}
                                disabled={!!busy}
                                aria-label={`Delink ${status.mailbox || 'Gmail'}`}
                            >
                                {busy === 'delink' ? 'Delinking…' : 'Delink'}
                            </button>
                        </li>
                    </ul>
                    {removed && (
                        <button type="button" className="ss-btn primary" onClick={connect} disabled={!!busy}>
                            {busy === 'connect' ? 'Opening Google…' : 'Reconnect Gmail'}
                        </button>
                    )}
                </>
            ) : (
                <>
                    <p className="ss-sub">
                        Turn bank, card &amp; UPI alerts into drafts you approve: debits become expenses, credits (salary,
                        interest, refunds) become income. Read-only; delink anytime.
                    </p>
                    <button type="button" className="ss-btn primary" onClick={connect} disabled={!!busy}>
                        {busy === 'connect' ? 'Opening Google…' : 'Connect Gmail'}
                    </button>
                </>
            )}
        </section>
    );
};

export default GmailLinkCard;
