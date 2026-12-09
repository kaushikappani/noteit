/**
 * Budgets, recurring payments and export for the Expenses page. Cookie auth (same origin),
 * like the rest of the app.
 */

import axios from 'axios';

const api = axios.create({ withCredentials: true });

export const errorMessage = (e) =>
    (e && e.response && e.response.data && e.response.data.message) || (e && e.message) || 'Something went wrong';

// ─── Budgets ───
// { Needs: 15000, Food: 8000, ... } — the server only keeps budgetable categories.
export const getBudgets = () =>
    api.get('/api/expenses/budgets').then((r) => (r.data && r.data.limits) || {});
export const putBudgets = (limits) =>
    api.put('/api/expenses/budgets', { limits }).then((r) => (r.data && r.data.limits) || {});

// ─── Recurring payments ───
export const getRecurring = (tz) => api.get('/api/expenses/recurring', { params: { tz } }).then((r) => r.data);

// ─── Export ───
export const EXPORT_FORMATS = {
    xlsx: { label: 'Excel', ext: 'xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    csv: { label: 'CSV', ext: 'csv', type: 'text/csv' },
};

export const exportFileName = (format, year) => `noteit-expenses-${year || 'all'}.${EXPORT_FORMATS[format].ext}`;

// An error answer to a blob request arrives as a Blob too: read the JSON message out of it.
const blobErrorMessage = async (e) => {
    const data = e && e.response && e.response.data;
    if (data && typeof data.text === 'function') {
        try {
            const parsed = JSON.parse(await data.text());
            if (parsed && parsed.message) return parsed.message;
        } catch (_) {
            // not JSON
        }
    }
    return e && e.response ? `Export failed (${e.response.status})` : errorMessage(e);
};

/**
 * Fetch the export as a Blob. Going through axios (not a plain link) keeps the cookie auth and the
 * error message, and works the same in the browser, on phones and in the installed app.
 * Resolves to a File.
 */
export const fetchExport = async ({ format, year, tz }) => {
    const params = { format, tz };
    if (year) params.year = year;
    try {
        const r = await api.get('/api/expenses/export', { params, responseType: 'blob' });
        const blob = r.data instanceof Blob ? r.data : new Blob([r.data], { type: EXPORT_FORMATS[format].type });
        return new File([blob], exportFileName(format, year), { type: blob.type || EXPORT_FORMATS[format].type });
    } catch (e) {
        throw new Error(await blobErrorMessage(e));
    }
};

const isIOSHomeScreenApp = () => typeof window !== 'undefined' && window.navigator.standalone === true;

/**
 * Hand the file to the user. Resolves to 'saved' | 'shared' | 'cancelled', or 'needs-tap' when the
 * browser wants a fresh tap first: call again from that tap's click handler with { fromTap: true }.
 *
 * A temporary object URL on an <a download> works in desktop browsers, Android Chrome (also the
 * installed app) and iOS Safari. An iOS home-screen app can't follow a download link, so there the
 * share sheet ("Save to Files") is used instead. Sharing needs a recent tap, which the network wait
 * may have used up; then the caller shows a Save button.
 */
export const saveFile = async (file, { fromTap = false } = {}) => {
    if (isIOSHomeScreenApp() && navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
            await navigator.share({ files: [file], title: file.name });
            return 'shared';
        } catch (e) {
            if (e && e.name === 'AbortError') return 'cancelled';
            if (e && e.name === 'NotAllowedError' && !fromTap) return 'needs-tap';
            // anything else: fall back to the download link
        }
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Revoking straight away can cancel the download (Safari, Firefox): give it time to start.
    setTimeout(() => URL.revokeObjectURL(url), 60 * 1000);
    return 'saved';
};
