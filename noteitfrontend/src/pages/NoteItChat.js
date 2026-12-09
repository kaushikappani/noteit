// Ask NoteIt as a floating popup (Notes v2 on desktop). On phones the launcher is hidden
// (.nit-chat-launcher) in favour of the Ask AI tab, which opens the same chat at /genai.
//
// Props (unchanged contract for NotesV2):
//   reload        called after an answer is saved as a note, so the note list refreshes
//   hideLauncher  hide the button and popup without losing the conversation, e.g. while a
//                 note is open full-screen on a phone
import React, { useCallback, useEffect, useState } from 'react';
import { Stars, XLg } from 'react-bootstrap-icons';
import AskChat from '../components/chat/AskChat';
import useAskChat from '../components/chat/useAskChat';
import '../components/chat/chat.css';

const ChatPage = (props) => {
    const { reload, hideLauncher } = props;
    const [isChatOpen, setIsChatOpen] = useState(false);
    const chat = useAskChat();
    const { history, loadHistory } = chat;

    // The conversation is fetched on first open, not on every Notes visit.
    useEffect(() => {
        if (isChatOpen && history.status === 'idle') loadHistory();
    }, [isChatOpen, history.status, loadHistory]);

    useEffect(() => {
        if (!isChatOpen || hideLauncher) return undefined;
        const onKey = (e) => {
            if (e.key === 'Escape') setIsChatOpen(false);
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [isChatOpen, hideLauncher]);

    const close = useCallback(() => setIsChatOpen(false), []);
    const onNoteSaved = useCallback(() => {
        if (reload) reload();
    }, [reload]);

    if (hideLauncher) return null;

    return (
        <>
            {isChatOpen && (
                <div className="nit-ask-popup" role="dialog" aria-label="Ask NoteIt">
                    <AskChat
                        chat={chat}
                        variant="popup"
                        active={isChatOpen}
                        onClose={close}
                        onNavigate={close}
                        onNoteSaved={onNoteSaved}
                    />
                </div>
            )}

            <button
                type="button"
                className={`nit-chat-launcher ${isChatOpen ? 'is-open' : ''}`}
                onClick={() => setIsChatOpen((open) => !open)}
                aria-label={isChatOpen ? 'Close Ask NoteIt' : 'Ask NoteIt'}
                aria-expanded={isChatOpen}
                title="Ask NoteIt"
            >
                {isChatOpen ? <XLg aria-hidden="true" /> : <Stars aria-hidden="true" />}
            </button>
        </>
    );
};

export default ChatPage;
