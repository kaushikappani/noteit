// Conversation state for Ask NoteIt. Lives in the surface (popup or page) rather than in
// the chat panel, so closing the popup keeps the draft, the thread and any answer in flight.
import { useCallback, useEffect, useRef, useState } from 'react';
import { askQuestion, clearHistory, errorText, fetchHistory } from './chatApi';

let seq = 0;
const localId = () => `local-${Date.now()}-${++seq}`;

export default function useAskChat() {
    const [messages, setMessages] = useState([]);
    const [input, setInput] = useState('');
    const [sending, setSending] = useState(false);
    const [clearing, setClearing] = useState(false);
    // idle → loading → loaded | error
    const [history, setHistory] = useState({ status: 'idle', error: null });
    const mounted = useRef(true);
    const busy = useRef(false);

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    const loadHistory = useCallback(async () => {
        setHistory((h) => ({ status: 'loading', error: null, loadedOnce: h.loadedOnce }));
        try {
            const list = await fetchHistory();
            if (!mounted.current) return;
            // A question still waiting for its answer (or one that failed) isn't stored yet.
            setMessages((prev) => [...list, ...prev.filter((m) => m.pending || m.error)]);
            setHistory({ status: 'loaded', error: null, loadedOnce: true });
        } catch (e) {
            if (!mounted.current) return;
            setHistory((h) => ({ status: 'error', error: errorText(e, "Couldn't load your conversation."), loadedOnce: h.loadedOnce }));
        }
    }, []);

    /** Send a question; `retry` is a failed answer to replace (its question is re-sent as-is). */
    const send = useCallback(async (raw, retry) => {
        const text = String(raw || '').trim();
        if (!text || busy.current) return false;
        busy.current = true;
        setSending(true);

        const userId = retry ? retry.userId : localId();
        setMessages((prev) => {
            if (retry) {
                return prev.filter((m) => m.id !== retry.id).map((m) => (m.id === userId ? { ...m, pending: true } : m));
            }
            return [...prev, { id: userId, role: 'user', content: text, pending: true, ts: Date.now() }];
        });

        let reply = null;
        let failure = null;
        try {
            reply = await askQuestion(text);
        } catch (e) {
            failure = errorText(e, "Couldn't get an answer right now. Please try again.");
        }

        busy.current = false;
        if (!mounted.current) return !failure;
        setMessages((prev) => [
            ...prev.map((m) => (m.id === userId ? { ...m, pending: false } : m)),
            failure
                ? { id: localId(), role: 'ai', error: true, content: failure, question: text, userId }
                : { id: localId(), role: 'ai', content: reply.reply, sources: reply.sources, ts: Date.now(), fresh: true },
        ]);
        setSending(false);
        return !failure;
    }, []);

    /** "New chat": forget the conversation on the server too. Throws so the caller can show why. */
    const clear = useCallback(async () => {
        if (busy.current) return;
        setClearing(true);
        try {
            await clearHistory();
            if (!mounted.current) return;
            setMessages([]);
            setHistory({ status: 'loaded', error: null, loadedOnce: true });
        } catch (e) {
            throw new Error(errorText(e, "Couldn't start a new chat. Please try again."));
        } finally {
            if (mounted.current) setClearing(false);
        }
    }, []);

    return { messages, input, setInput, sending, clearing, history, loadHistory, send, clear };
}
