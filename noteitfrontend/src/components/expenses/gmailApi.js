/**
 * Gmail expense drafts: link a Gmail (read-only), let the server turn bank / card / UPI debit
 * alerts into draft expenses, and accept or decline those drafts.
 *
 * Cookie auth, like the rest of the app (see marketdesk/api.js). Every POST sends JSON, even
 * an empty {} — the server rejects non-JSON POSTs with 415.
 */

import axios from 'axios';

const api = axios.create({
    withCredentials: true,
    headers: { 'Content-Type': 'application/json' },
});

export const errorMessage = (e) =>
    (e && e.response && e.response.data && e.response.data.message) || (e && e.message) || 'Something went wrong';

// ─── Link / unlink ───
export const getGmailStatus = () => api.get('/api/integrations/gmail/status').then((r) => r.data);
export const requestGmailConnect = () => api.post('/api/integrations/gmail/connect', {}).then((r) => r.data);
// Normally called by public/gmail-callback.html (plain fetch); here for completeness.
export const completeGmailCallback = ({ code, state }) =>
    api.post('/api/integrations/gmail/callback', { code, state }).then((r) => r.data);
export const syncGmail = () => api.post('/api/integrations/gmail/sync', {}).then((r) => r.data);
export const disconnectGmail = () => api.delete('/api/integrations/gmail').then((r) => r.data);

// ─── Drafts ───
export const getDrafts = () =>
    api.get('/api/expenses/drafts').then((r) => (Array.isArray(r.data) ? r.data : []));
export const acceptDraft = (id, fields = {}) =>
    api.post(`/api/expenses/drafts/${encodeURIComponent(id)}/accept`, fields).then((r) => r.data);
export const declineDraft = (id, { ignoreSender = false } = {}) =>
    api
        .delete(`/api/expenses/drafts/${encodeURIComponent(id)}`, { params: ignoreSender ? { ignoreSender: 1 } : undefined })
        .then((r) => r.data);

// ─── Connect flow ───
// Where the static callback page sends the browser back to; it only honours these two values.
export const RETURN_TO_KEY = 'noteit.gmailReturnTo';
const GOOGLE_CONSENT = 'https://accounts.google.com/';

/**
 * Ask the server for Google's consent URL and go there. Navigates with window.location
 * (never to /api/... directly: CRA's dev proxy doesn't forward page navigations).
 * Throws with a readable message when it can't start.
 */
export const startGmailConnect = async (returnTo) => {
    const { url } = await requestGmailConnect();
    if (typeof url !== 'string' || !url.startsWith(GOOGLE_CONSENT)) {
        throw new Error("Couldn't start Gmail linking. Please try again.");
    }
    try {
        window.sessionStorage.setItem(RETURN_TO_KEY, returnTo === '/profile' ? '/profile' : '/expensetracker');
    } catch (_) {
        // storage blocked — the callback page falls back to the expense page
    }
    window.location.assign(url);
};

// Callback outcomes (?gmail=…&reason=…). Only these fixed texts are ever shown; the URL value
// just picks one.
const REASONS = {
    invalid_state: 'the link expired, try again',
    scope_denied: 'read access to Gmail was not granted',
    no_refresh_token: "Google didn't grant lasting access, try again",
    mailbox_in_use: 'that Gmail is linked to another account',
    exchange_failed: 'Google sign-in failed',
    disabled: 'Gmail linking is turned off',
    error: 'something went wrong',
};

/** Reads ?gmail=connected|denied|error[&reason=…]; null when the query has no outcome. */
export const readGmailResult = (search) => {
    const params = new URLSearchParams(search || '');
    const result = params.get('gmail');
    if (!['connected', 'denied', 'error'].includes(result)) return null;
    const reason = params.get('reason');
    return { result, reason: Object.prototype.hasOwnProperty.call(REASONS, reason) ? reason : 'error' };
};

export const gmailResultMessage = ({ result, reason }, mailbox) => {
    if (result === 'connected') return { type: 'success', message: mailbox ? `Gmail linked: ${mailbox}` : 'Gmail linked' };
    if (result === 'denied') return { type: 'info', message: 'Gmail linking was cancelled' };
    return { type: 'error', message: `Couldn't link Gmail (${REASONS[reason] || REASONS.error})` };
};

/** Drops ?gmail / &reason from the address bar so a reload doesn't repeat the message. */
export const stripGmailQuery = (history, location) => {
    const params = new URLSearchParams(location.search);
    params.delete('gmail');
    params.delete('reason');
    const search = params.toString();
    history.replace({ pathname: location.pathname, search: search ? `?${search}` : '', hash: location.hash });
};

/** "just now", "5m ago", "3h ago", "2d ago"; null for a missing/invalid time. */
export const timeAgo = (iso) => {
    const t = iso ? new Date(iso).getTime() : NaN;
    if (!Number.isFinite(t)) return null;
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
};
