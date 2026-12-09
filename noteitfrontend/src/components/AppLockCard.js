import React, { useEffect, useReducer, useState } from 'react';
import { CheckCircleFill, ExclamationCircleFill, Fingerprint, InfoCircle } from 'react-bootstrap-icons';
import {
    DEFAULT_DELAY,
    LOCK_DELAYS,
    disableLock,
    enableLock,
    lockSupport,
    readLock,
    setLockDelay,
    signedInWithPasswordRecently,
    subscribe,
    verifyLock,
} from '../utils/appLock';
import { ensureUserInfo } from '../utils/session';

// Why the switch is greyed out (see lockSupport).
const UNAVAILABLE = {
    insecure: 'Needs a secure (https) connection.',
    unsupported: "This browser can't use a fingerprint or screen lock for websites.",
    'no-authenticator': 'Set up a fingerprint, face or screen lock on this device first.',
};

const Status = ({ status }) => {
    if (!status) return null;
    const Icon = status.type === 'ok' ? CheckCircleFill : ExclamationCircleFill;
    return (
        <p className={`pf-status ${status.type}`} role={status.type === 'ok' ? 'status' : 'alert'}>
            <Icon aria-hidden="true" /> {status.text}
        </p>
    );
};

/**
 * Profile → Security → "App lock": asks for the fingerprint, face or screen lock when NoteIt opens
 * on this device (utils/appLock.js; the lock screen is components/AppLock.js). Styles: pf-lock-*
 * in pages/profile.css.
 */
const AppLockCard = ({ user }) => {
    const email = user && user.email;
    const [, rerender] = useReducer((n) => n + 1, 0);
    const [support, setSupport] = useState(null); // null while checking, then lockSupport()'s answer
    const [busy, setBusy] = useState(null); // 'on' | 'off'
    const [status, setStatus] = useState(null);

    useEffect(() => subscribe(() => rerender()), []);

    useEffect(() => {
        let live = true;
        lockSupport().then((s) => live && setSupport(s));
        return () => {
            live = false;
        };
    }, []);

    const lock = readLock(email);
    const unavailable = !lock && support && support !== 'ok';

    const turnOn = async () => {
        setBusy('on');
        setStatus(null);
        try {
            await ensureUserInfo(); // the lock goes with the "userInfo" entry's account
            await enableLock({ email, name: user.name, delay: DEFAULT_DELAY });
            setStatus({ type: 'ok', text: 'App lock is on for this device.' });
        } catch (e) {
            setStatus({
                type: 'error',
                text:
                    e && e.name === 'NotAllowedError'
                        ? "The lock wasn't turned on (cancelled or timed out)."
                        : `Couldn't turn on the lock${e && e.message ? `: ${e.message}` : ''}`,
            });
        } finally {
            setBusy(null);
        }
    };

    // Turning it off takes one successful unlock first, or a password sign-in just now: the
    // fingerprint may be the very thing that stopped working.
    const turnOff = async () => {
        setBusy('off');
        setStatus(null);
        try {
            if (!signedInWithPasswordRecently(email)) await verifyLock(email);
            disableLock(email);
            setStatus({ type: 'ok', text: 'App lock is off.' });
        } catch (e) {
            setStatus({
                type: 'error',
                text: "Couldn't confirm it's you, so the lock is still on. If this keeps failing, log out and sign back in with your password, then turn it off here.",
            });
        } finally {
            setBusy(null);
        }
    };

    return (
        <section className={`pf-card pf-lock${unavailable ? ' is-unavailable' : ''}`} aria-labelledby="pf-lock-title">
            <div className="pf-lock-head">
                <span className={`pf-lock-icon${lock ? ' on' : ''}`} aria-hidden="true">
                    <Fingerprint />
                </span>
                <div>
                    <h3 id="pf-lock-title" className="pf-title">
                        App lock {lock && <span className="pf-lock-on">On</span>}
                    </h3>
                    <p className="pf-sub">
                        {lock
                            ? 'NoteIt asks for your fingerprint, face or screen lock when it opens on this device.'
                            : 'Ask for your fingerprint, face or screen lock when NoteIt opens on this device.'}
                    </p>
                </div>
            </div>

            {unavailable && (
                <p className="pf-lock-note">
                    <InfoCircle aria-hidden="true" /> {UNAVAILABLE[support] || UNAVAILABLE.unsupported}
                </p>
            )}

            {lock && (
                <fieldset className="pf-lock-delay" disabled={!!busy}>
                    <legend className="pf-label">Lock after leaving NoteIt</legend>
                    <div className="pf-seg">
                        {LOCK_DELAYS.map((d) => (
                            <label key={d.ms} className="pf-seg-opt">
                                <input
                                    type="radio"
                                    name="pf-lock-delay"
                                    value={d.ms}
                                    checked={lock.delay === d.ms}
                                    onChange={() => {
                                        setLockDelay(email, d.ms);
                                        setStatus(null);
                                    }}
                                />
                                <span>{d.label}</span>
                            </label>
                        ))}
                    </div>
                </fieldset>
            )}

            <div className="pf-actions">
                {lock ? (
                    <button type="button" className="pf-btn" onClick={turnOff} disabled={!!busy}>
                        {busy === 'off' ? 'Confirm it’s you…' : 'Turn off'}
                    </button>
                ) : (
                    <button type="button" className="pf-btn primary" onClick={turnOn} disabled={!!busy || support !== 'ok'}>
                        {busy === 'on' ? 'Waiting…' : 'Turn on'}
                    </button>
                )}
            </div>

            {!unavailable && <p className="pf-hint">This device only. If it ever fails, you can sign in with your password instead.</p>}
            <Status status={status} />
        </section>
    );
};

export default AppLockCard;
