// Ask NoteIt API calls and the small helpers the chat UI shares.
import React from 'react';
import axios from 'axios';
import ChatMarkdown from './ChatMarkdown';

const config = { withCredentials: true };

export const MAX_QUESTION_CHARS = 4000;

export async function fetchHistory() {
    const { data } = await axios.get('/gpt/ai/history', config);
    return (data.messages || []).map((m) => ({ ...m, sources: m.sources || [] }));
}

export async function askQuestion(message) {
    const { data } = await axios.post('/gpt/ai/ask', { message }, config);
    return { reply: data.reply || '', sources: data.sources || [] };
}

export const clearHistory = () => axios.delete('/gpt/ai/history', config);

export function errorText(e, fallback = 'Something went wrong. Please try again.') {
    if (!e || !e.response) return "Couldn't reach NoteIt. Check your connection and try again.";
    if (e.response.status === 401) return 'Your session has expired. Please sign in again.';
    return (e.response.data && e.response.data.message) || fallback;
}

/** The question an answer replied to, trimmed into a note title. */
export function noteTitleFrom(question) {
    const q = String(question || '').replace(/\s+/g, ' ').trim();
    if (!q) return 'From Ask NoteIt';
    return q.length > 70 ? `${q.slice(0, 67).trimEnd()}…` : q;
}

/**
 * Notes are HTML (SunEditor), so the answer is stored as the same HTML the chat shows:
 * rendered by the same Markdown component, which never passes raw HTML through.
 * react-dom/server is loaded only when someone actually saves.
 */
async function markdownToNoteHtml(markdown) {
    const { renderToStaticMarkup } = await import('react-dom/server');
    return renderToStaticMarkup(<ChatMarkdown plain>{markdown}</ChatMarkdown>);
}

export async function saveAnswerAsNote({ question, markdown }) {
    const content = await markdownToNoteHtml(markdown);
    const { data } = await axios.post(
        '/api/notes/create',
        { title: noteTitleFrom(question), content },
        { headers: { 'Content-Type': 'application/json' }, withCredentials: true }
    );
    return data;
}

export async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return;
    }
    // Plain-http dev servers and older browsers have no async clipboard API.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    if (!ok) throw new Error('copy failed');
}

/** Touch-first devices: Enter inserts a newline and the send button sends. */
export const isTouchDevice = () =>
    typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches;
