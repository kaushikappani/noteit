// The Ask NoteIt conversation panel, shared by the /genai page and the Notes v2 popup.
// State comes from useAskChat() in the parent (see there for why).
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowsAngleExpand, ArrowUp, Bell, CurrencyRupee, PencilSquare, PiggyBank, Search, Stars, XLg } from 'react-bootstrap-icons';
import Notification from '../Notification';
import ChatMessage from './ChatMessage';
import { isTouchDevice, MAX_QUESTION_CHARS } from './chatApi';
import './chat.css';

const SUGGESTIONS = [
    { Icon: CurrencyRupee, text: 'How much did I spend on food this month?' },
    { Icon: Bell, text: 'What reminders do I have this week?' },
    // Needs the user's own words, so it fills the box instead of sending.
    { Icon: Search, text: 'Find my note about…', fill: 'Find my note about ' },
    { Icon: PiggyBank, text: 'Summarise my portfolio' },
];

const TypingIndicator = () => {
    const [slow, setSlow] = useState(false);
    useEffect(() => {
        const t = setTimeout(() => setSlow(true), 4000);
        return () => clearTimeout(t);
    }, []);
    return (
        <div className="nit-ask-msg nit-ask-msg--ai nit-ask-typing" aria-label="Ask NoteIt is answering">
            <div className="nit-ask-avatar" aria-hidden="true"><Stars /></div>
            <div className="nit-ask-typing-body">
                <span className="nit-ask-dots" aria-hidden="true"><i /><i /><i /></span>
                <span>{slow ? 'Looking through your data…' : 'Thinking…'}</span>
            </div>
        </div>
    );
};

const EmptyState = ({ compact, onPick }) => (
    <div className="nit-ask-empty">
        <div className="nit-ask-empty-logo" aria-hidden="true"><Stars /></div>
        <h2 className="nit-ask-empty-title">Ask NoteIt</h2>
        <p className="nit-ask-empty-text">
            {compact
                ? 'Answers from your notes, reminders, expenses and portfolio.'
                : 'Ask about your notes, reminders, spending and portfolio. Answers come from your own NoteIt data, and anything useful can be saved as a note.'}
        </p>
        <div className="nit-ask-suggestions">
            {SUGGESTIONS.map((s) => (
                <button key={s.text} type="button" className="nit-ask-suggestion" onClick={() => onPick(s)}>
                    <s.Icon aria-hidden="true" />
                    <span>{s.text}</span>
                </button>
            ))}
        </div>
    </div>
);

const HistorySkeleton = () => (
    <div className="nit-ask-skeleton" aria-hidden="true">
        <span className="is-user" />
        <span />
        <span className="is-short" />
    </div>
);

/**
 * @param {object} props
 * @param {ReturnType<import('./useAskChat').default>} props.chat
 * @param {'page'|'popup'} props.variant
 * @param {boolean} [props.active]      the panel is on screen (popup open) — scroll/focus then
 * @param {() => void} [props.onClose]  popup only
 * @param {() => void} [props.onNavigate] a link inside the chat was followed
 * @param {(note) => void} [props.onNoteSaved]
 */
const AskChat = ({ chat, variant = 'page', active = true, onClose, onNavigate, onNoteSaved }) => {
    const { messages, input, setInput, sending, clearing, history, loadHistory, send, clear } = chat;
    const [alert, setAlert] = useState({ open: false, type: 'success', message: '' });
    const scrollRef = useRef(null);
    const inputRef = useRef(null);
    const touch = useMemo(isTouchDevice, []);
    const popup = variant === 'popup';
    // The popup sits on another page that has its own h1.
    const Title = popup ? 'h2' : 'h1';
    const lastCount = useRef(0);

    const notify = useCallback((type, message) => setAlert({ open: true, type, message }), []);

    // Keep the newest message in view. A fresh answer taller than the view is shown from its
    // start, so a long reply doesn't open scrolled to its last line.
    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (!el || !active) return;
        const last = messages[messages.length - 1];
        const grew = messages.length > lastCount.current;
        lastCount.current = messages.length;
        if (grew && last && last.fresh) {
            const node = el.querySelector(`[data-msg-id="${last.id}"]`);
            if (node && node.offsetHeight > el.clientHeight * 0.6) {
                el.scrollTop = Math.max(0, node.offsetTop - 12);
                return;
            }
        }
        el.scrollTop = el.scrollHeight;
    }, [messages, sending, active]);

    // Auto-grow the textarea up to its CSS max-height.
    useLayoutEffect(() => {
        const ta = inputRef.current;
        if (!ta) return;
        ta.style.height = 'auto';
        ta.style.height = `${ta.scrollHeight}px`;
    }, [input, active]);

    // Focus on open / page load — not on touch devices, where it would throw up the keyboard.
    useEffect(() => {
        if (active && !touch && inputRef.current) inputRef.current.focus();
    }, [active, touch]);

    const focusInput = (caretToEnd) => {
        const ta = inputRef.current;
        if (!ta) return;
        ta.focus();
        if (caretToEnd) {
            const end = ta.value.length;
            ta.setSelectionRange(end, end);
        }
    };

    const submit = (e) => {
        if (e) e.preventDefault();
        const text = input.trim();
        if (!text || sending) return;
        // A failed question stays in the thread with a Retry button, so the box is cleared either way.
        setInput('');
        send(text);
    };

    const onKeyDown = (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (touch) return; // phones: Enter is a newline, the button sends
        e.preventDefault();
        submit();
    };

    const pickSuggestion = (s) => {
        if (s.fill) {
            setInput(s.fill);
            // after the value lands, so the caret goes to the end
            setTimeout(() => focusInput(true), 0);
            return;
        }
        send(s.text);
    };

    const retry = useCallback((failed) => send(failed.question, failed), [send]);

    const newChat = async () => {
        try {
            await clear();
            setInput('');
            if (!touch) focusInput();
        } catch (e) {
            notify('warning', e.message);
        }
    };

    const loading = history.status === 'loading' && !history.loadedOnce;
    const empty = messages.length === 0;

    // The question each answer replied to, for "Save as note" titles.
    let lastQuestion = '';
    const rows = messages.map((m) => {
        if (m.role === 'user') lastQuestion = m.content;
        return (
            <ChatMessage
                key={m.id}
                message={m}
                question={m.role === 'ai' ? lastQuestion : undefined}
                onRetry={retry}
                onNoteSaved={onNoteSaved}
                onNavigate={onNavigate}
                notify={notify}
            />
        );
    });

    return (
        <section className={`nit-ask nit-ask--${variant}`} aria-label="Ask NoteIt">
            <Notification alert={alert} setAlert={setAlert} />

            <header className="nit-ask-head">
                <div className="nit-ask-head-title">
                    <span className="nit-ask-logo" aria-hidden="true"><Stars /></span>
                    <div className="nit-ask-head-text">
                        <Title className="nit-ask-title">Ask NoteIt</Title>
                        <p className="nit-ask-subtitle">Notes · reminders · spending · portfolio</p>
                    </div>
                </div>
                <div className="nit-ask-head-actions">
                    <button
                        type="button"
                        className={`nit-ask-btn ${popup ? 'nit-ask-icon-btn' : ''}`}
                        onClick={newChat}
                        disabled={sending || clearing || empty}
                        aria-label="New chat"
                        title="New chat"
                    >
                        <PencilSquare aria-hidden="true" />
                        {!popup && <span className="nit-ask-btn-label">New chat</span>}
                    </button>
                    {popup && (
                        <Link to="/genai" className="nit-ask-btn nit-ask-icon-btn" onClick={onNavigate} aria-label="Open full page" title="Open full page">
                            <ArrowsAngleExpand aria-hidden="true" />
                        </Link>
                    )}
                    {onClose && (
                        <button type="button" className="nit-ask-btn nit-ask-icon-btn" onClick={onClose} aria-label="Close chat" title="Close">
                            <XLg aria-hidden="true" />
                        </button>
                    )}
                </div>
            </header>

            <div className="nit-ask-scroll" ref={scrollRef} role="log" aria-live="polite" aria-busy={sending || loading}>
                <div className="nit-ask-thread">
                    {history.status === 'error' && (
                        <div className="nit-ask-banner" role="status">
                            <span>{history.error}</span>
                            <button type="button" className="nit-ask-action" onClick={loadHistory}>Retry</button>
                        </div>
                    )}
                    {loading && empty && <HistorySkeleton />}
                    {!loading && empty && !sending && <EmptyState compact={popup} onPick={pickSuggestion} />}
                    {rows}
                    {sending && <TypingIndicator />}
                </div>
            </div>

            <form className="nit-ask-composer" onSubmit={submit}>
                <div className="nit-ask-input-wrap">
                    <textarea
                        ref={inputRef}
                        className="nit-ask-input"
                        rows={1}
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={onKeyDown}
                        placeholder={touch ? 'Ask about notes, spending…' : popup ? 'Ask about your notes, spending…' : 'Ask about your notes, reminders, spending…'}
                        aria-label="Message Ask NoteIt"
                        maxLength={MAX_QUESTION_CHARS}
                        enterKeyHint={touch ? 'enter' : 'send'}
                    />
                    <button type="submit" className="nit-ask-send" disabled={!input.trim() || sending} aria-label="Send" title="Send">
                        <ArrowUp aria-hidden="true" />
                    </button>
                </div>
                {!popup && (
                    <p className="nit-ask-hint">
                        {!touch && <span className="nit-ask-hint-keys">Enter to send · Shift+Enter for a new line · </span>}
                        AI can make mistakes, so check important numbers.
                    </p>
                )}
            </form>
        </section>
    );
};

export default AskChat;
