import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import './css/sessions.css';
import './css/telegramLink.css';

/**
 * Profile → "Telegram": link a Telegram chat for quick capture (expenses, reminders, notes)
 * and to get reminders and budget alerts there.
 *
 * Linking: the server hands out a one-time code (10 minutes); the user opens the bot's deep
 * link, or sends "/start <code>" by hand. The bot links the chat, so this card polls the
 * status until it flips — and checks again the moment the user comes back to the tab.
 *
 * Cookie auth like the rest of the app. POSTs send JSON (even {}): the server rejects others.
 */
const api = axios.create({ withCredentials: true, headers: { 'Content-Type': 'application/json' } });
const BASE = '/api/integrations/telegram';

const errorMessage = (e) =>
    (e && e.response && e.response.data && e.response.data.message) || (e && e.message) || 'Something went wrong';

const formatDate = (d) =>
    d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

const countdown = (ms) => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// Fast at first (the user is usually back within seconds), then gentler until the code expires.
const pollDelay = (startedAt) => (Date.now() - startedAt < 2 * 60 * 1000 ? 3000 : 10000);

const EXAMPLES = [
    'spent 450 lunch',
    '₹1,200 groceries yesterday',
    'remind me tomorrow 9am call bank',
    'remind me every monday 8am gym',
    'note: ideas for the trip',
    '/today',
];

const TelegramLogo = () => (
    <svg viewBox="0 0 24 24" width="32" height="32" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="12" fill="#2AABEE" />
        <path
            fill="#fff"
            d="M5.4 11.8l10.9-4.2c.5-.2.95.12.79.9l-1.86 8.75c-.13.62-.5.77-1.02.48l-2.83-2.09-1.37 1.32c-.15.15-.28.28-.57.28l.2-2.88 5.25-4.74c.23-.2-.05-.32-.35-.12l-6.49 4.09-2.8-.87c-.6-.19-.62-.6.15-.92z"
        />
    </svg>
);

const TelegramLinkCard = () => {
    const [status, setStatus] = useState(null);
    const [pending, setPending] = useState(null); // { code, deepLink, botUsername, expiresAt, instructions }
    const [now, setNow] = useState(Date.now());
    const [busy, setBusy] = useState(null);
    const [error, setError] = useState(null);
    const [notice, setNotice] = useState(null);
    const [copied, setCopied] = useState(false);
    const pollStart = useRef(0);

    useEffect(() => {
        let alive = true;
        api.get(`${BASE}/status`)
            .then(({ data }) => alive && setStatus(data))
            .catch(() => {
                // No status (old server, network): leave the card hidden.
            });
        return () => {
            alive = false;
        };
    }, []);

    const expiresAt = pending ? new Date(pending.expiresAt).getTime() : 0;
    const expired = !!pending && now >= expiresAt;

    const checkStatus = useCallback(async () => {
        try {
            const { data } = await api.get(`${BASE}/status`);
            if (data && data.linked) {
                setStatus(data);
                setPending(null);
                setNotice({ type: 'success', message: 'Telegram linked. Try sending the bot "spent 450 lunch".' });
            }
        } catch (_) {
            // A missed poll is fine; the next one tries again.
        }
    }, []);

    // While a code is out: tick the countdown and poll until linked or expired.
    useEffect(() => {
        if (!pending || expired) return undefined;
        let timer;
        let alive = true;
        const tick = setInterval(() => setNow(Date.now()), 1000);
        const poll = async () => {
            if (!alive) return;
            if (document.visibilityState === 'visible') await checkStatus();
            if (alive) timer = setTimeout(poll, pollDelay(pollStart.current));
        };
        timer = setTimeout(poll, 3000);
        // Coming back from the Telegram app: check straight away rather than at the next poll.
        const onVisible = () => {
            if (document.visibilityState === 'visible') checkStatus();
        };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', onVisible);
        return () => {
            alive = false;
            clearTimeout(timer);
            clearInterval(tick);
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('focus', onVisible);
        };
    }, [pending, expired, checkStatus]);

    if (!status) return null;

    const connect = async () => {
        setBusy('connect');
        setError(null);
        setNotice(null);
        setCopied(false);
        try {
            const { data } = await api.post(`${BASE}/link-code`, {});
            pollStart.current = Date.now();
            setNow(Date.now());
            setPending(data);
            // Still within the tap's user activation in most browsers; if it's blocked the
            // "Open Telegram" button below does the same.
            if (data.deepLink) window.open(data.deepLink, '_blank', 'noopener,noreferrer');
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setBusy(null);
        }
    };

    const disconnect = async () => {
        if (!window.confirm('Disconnect Telegram? Reminders and alerts will stop arriving there.')) return;
        setBusy('disconnect');
        setError(null);
        setNotice(null);
        try {
            await api.delete(BASE);
            setStatus({ linked: false, username: null, linkedAt: null });
            setNotice({ type: 'success', message: 'Telegram disconnected.' });
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setBusy(null);
        }
    };

    const startCommand = pending ? `/start ${pending.code}` : '';
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(startCommand);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch (_) {
            // Clipboard blocked: the command is selectable (user-select: all).
        }
    };

    return (
        <section className="ss-card tg-card" aria-labelledby="tg-title">
            <h3 id="tg-title" className="ss-title">Telegram</h3>

            {notice && (
                <p className={`ss-notice ${notice.type === 'success' ? 'good' : ''}`} role="status">
                    {notice.message}
                </p>
            )}
            {error && <p className="ss-error" role="alert">{error}</p>}

            {status.linked ? (
                <>
                    <p className="ss-sub">
                        Message the bot to log expenses, set reminders and save notes. Reminders and budget alerts arrive there too.
                    </p>
                    <ul className="ss-list">
                        <li className="ss-row">
                            <span className="ss-icon tg-logo"><TelegramLogo /></span>
                            <div className="ss-info">
                                <div className="ss-name">
                                    <span className="ss-ellipsis">{status.username ? `@${status.username}` : 'Telegram chat'}</span>
                                    <span className="ss-tag ok">Linked</span>
                                </div>
                                <div className="ss-meta">Linked since {formatDate(status.linkedAt)}</div>
                            </div>
                            <button
                                type="button"
                                className="ss-btn danger"
                                onClick={disconnect}
                                disabled={!!busy}
                            >
                                {busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}
                            </button>
                        </li>
                    </ul>
                    <h4 className="ss-heading">Try sending</h4>
                    <ul className="tg-examples">
                        {EXAMPLES.map((x) => (
                            <li key={x} className="tg-chip">{x}</li>
                        ))}
                    </ul>
                </>
            ) : pending && !expired ? (
                <div className="tg-pending">
                    <p className="tg-waiting" role="status">
                        <span className="tg-dot" aria-hidden="true" />
                        {pending.deepLink ? 'Tap Start in Telegram to finish linking…' : 'Waiting for your message to the bot…'}
                    </p>
                    {pending.deepLink && (
                        <a className="ss-btn primary tg-open" href={pending.deepLink} target="_blank" rel="noopener noreferrer">
                            Open Telegram
                        </a>
                    )}
                    <div className="tg-code-box">
                        <span className="tg-code-label">
                            {pending.deepLink ? 'Or send this to ' : 'Send this to '}
                            {pending.botUsername ? `@${pending.botUsername}` : 'the noteit bot'}
                        </span>
                        <div className="tg-code-row">
                            <code className="tg-code">{startCommand}</code>
                            <button type="button" className="tg-copy" onClick={copy} aria-label="Copy the start command">
                                {copied ? 'Copied' : 'Copy'}
                            </button>
                        </div>
                    </div>
                    <div className="tg-foot">
                        <span className="tg-expiry">Code expires in {countdown(expiresAt - now)}</span>
                        <button type="button" className="tg-cancel" onClick={() => setPending(null)}>
                            Cancel
                        </button>
                    </div>
                </div>
            ) : (
                <>
                    <p className="ss-sub">
                        Log expenses, set reminders and save notes by messaging a bot, like “spent 450 lunch”. Reminders and budget
                        alerts arrive in Telegram too.
                    </p>
                    {expired && <p className="ss-notice" role="status">That code expired. Get a new one to link.</p>}
                    <button type="button" className="ss-btn primary tg-connect" onClick={connect} disabled={!!busy}>
                        {busy === 'connect' ? 'Getting a code…' : expired ? 'Get a new code' : 'Connect Telegram'}
                    </button>
                </>
            )}
        </section>
    );
};

export default TelegramLinkCard;
