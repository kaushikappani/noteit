import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { useHistory } from 'react-router';
import './css/sessions.css';
import { ACCESS_LEVELS } from './agents/AccessPicker';

const config = { withCredentials: true };

const formatDate = (ms) =>
    ms ? new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

const timeAgo = (ms) => {
    if (!ms) return 'never';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 90) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    if (s < 86400 * 30) return `${Math.round(s / 86400)} days ago`;
    return formatDate(ms);
};

const DEVICE_ICONS = { web: '🖥️', mobile: '📱' };

/**
 * Profile → "Where you're signed in": the web browser, the mobile app, and every
 * AI app (ChatGPT, Claude, …) connected over MCP, each with a way to sign it out.
 */
const SessionsCard = () => {
    const history = useHistory();
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(null);

    const load = useCallback(async () => {
        try {
            const { data: d } = await axios.get('/api/users/sessions', config);
            setData(d);
            setError(null);
        } catch (e) {
            setError((e.response && e.response.data && e.response.data.message) || e.message);
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    const disconnect = async (id, question) => {
        if (!window.confirm(question)) return;
        setBusy(id);
        try {
            const { data: d } = await axios.delete(`/api/users/sessions/${encodeURIComponent(id)}`, config);
            if (d.signedOut) {
                history.push('/');
                return;
            }
            await load();
        } catch (e) {
            setError((e.response && e.response.data && e.response.data.message) || e.message);
            await load();
        } finally {
            setBusy(null);
        }
    };

    const changeAccess = async (id, access) => {
        setBusy(id);
        try {
            await axios.put(`/api/users/sessions/${encodeURIComponent(id)}/access`, { access }, { ...config, headers: { 'Content-Type': 'application/json' } });
            setError(null);
            await load();
        } catch (e) {
            await load();
            setError((e.response && e.response.data && e.response.data.message) || e.message);
        } finally {
            setBusy(null);
        }
    };

    return (
        <section className="ss-card" aria-labelledby="ss-title">
            <h3 id="ss-title" className="ss-title">Where you're signed in</h3>
            <p className="ss-sub">Sign out a device or disconnect an AI app you no longer use. Choose what each AI app may do. Changes reach it within a minute.</p>

            {error && <p className="ss-error" role="alert">{error}</p>}
            {!data && !error && <p className="ss-empty">Loading…</p>}

            {data && (
                <>
                    <h4 className="ss-heading">Devices</h4>
                    {data.devices.length === 0 ? (
                        <p className="ss-empty">Not signed in on any device.</p>
                    ) : (
                        <ul className="ss-list">
                            {data.devices.map((d) => (
                                <li key={d.id} className="ss-row">
                                    <span className="ss-icon" aria-hidden="true">{DEVICE_ICONS[d.kind] || '🔑'}</span>
                                    <div className="ss-info">
                                        <div className="ss-name">
                                            {d.name}
                                            {d.current && <span className="ss-badge">This device</span>}
                                        </div>
                                        <div className="ss-meta">Signed in {formatDate(d.signedInAt)}</div>
                                    </div>
                                    <button
                                        type="button"
                                        className="ss-btn"
                                        disabled={busy === d.id}
                                        onClick={() =>
                                            disconnect(
                                                d.id,
                                                d.current
                                                    ? `Sign out of this ${d.kind === 'web' ? 'browser' : 'device'}? You'll need to log in again.`
                                                    : `Sign out of the ${d.name.toLowerCase()}?`
                                            )
                                        }
                                    >
                                        {busy === d.id ? 'Signing out…' : 'Sign out'}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}

                    <h4 className="ss-heading">AI apps (MCP)</h4>
                    {data.apps.length === 0 ? (
                        <p className="ss-empty">
                            No AI apps connected. Add <code>{window.location.origin}/mcp</code> as a connector in ChatGPT, Claude or any MCP client.
                        </p>
                    ) : (
                        <ul className="ss-list">
                            {data.apps.map((a) => (
                                <li key={a.id} className="ss-row ss-app">
                                    <span className="ss-icon" aria-hidden="true">🤖</span>
                                    <div className="ss-info">
                                        <div className="ss-name">
                                            {a.name}
                                            <span className="ss-tag">{a.kind === 'oauth' ? 'OAuth' : 'Browser sign-in'}</span>
                                        </div>
                                        <div className="ss-meta">
                                            {a.site ? `${a.site} · ` : ''}Connected {formatDate(a.connectedAt)} · Last used {timeAgo(a.lastUsedAt)}
                                        </div>
                                        <select
                                            className="hub-input ss-access"
                                            aria-label={`What ${a.name} may do`}
                                            value={a.access}
                                            disabled={busy === a.id}
                                            onChange={(e) => changeAccess(a.id, e.target.value)}
                                        >
                                            {ACCESS_LEVELS.map(([level, name]) => (
                                                <option key={level} value={level}>{level === 'full' ? 'Everything (delete, share)' : name}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <button
                                        type="button"
                                        className="ss-btn danger"
                                        disabled={busy === a.id}
                                        onClick={() => disconnect(a.id, `Disconnect ${a.name}? It will lose access to your notes, reminders and expenses.`)}
                                    >
                                        {busy === a.id ? 'Disconnecting…' : 'Disconnect'}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {data.apps.length > 1 && (
                        <button
                            type="button"
                            className="ss-link"
                            disabled={busy === 'apps'}
                            onClick={() => disconnect('apps', 'Disconnect every AI app from NoteIt?')}
                        >
                            Disconnect all AI apps
                        </button>
                    )}
                </>
            )}
        </section>
    );
};

export default SessionsCard;
