// /genai — full-page Ask NoteIt (the "Ask AI" tab on phones).
import React, { useEffect, useRef, useState } from 'react';
import { useHistory } from 'react-router-dom';
import axios from 'axios';
import Header from '../components/Header';
import AskChat from '../components/chat/AskChat';
import useAskChat from '../components/chat/useAskChat';
import useKeyboardInset from '../components/chat/useKeyboardInset';
import '../components/chat/chat.css';

const AskAI = () => {
    const history = useHistory();
    const [user, setUser] = useState();
    const [navHeight, setNavHeight] = useState(0);
    const shellRef = useRef(null);
    const chat = useAskChat();
    const { loadHistory } = chat;

    useKeyboardInset(shellRef);

    useEffect(() => {
        let cancelled = false;
        axios.get('/api/users/info', { withCredentials: true })
            .then(({ data }) => { if (!cancelled) setUser(data); })
            .catch((e) => {
                // Signed out: back to sign in, as the notes page does.
                if (!cancelled && e.response && e.response.status === 401) {
                    localStorage.removeItem('userInfo');
                    history.push('/');
                }
            });
        loadHistory();
        return () => { cancelled = true; };
    }, [history, loadHistory]);

    // The chat is pinned below the fixed navbar. Its height changes with the viewport and
    // once the user loads (the avatar menu can wrap to a second line), so watch the element.
    useEffect(() => {
        const nav = document.querySelector('.navbar.fixed-top');
        const measure = () => setNavHeight(nav ? nav.offsetHeight : 0);
        measure();
        if (nav && window.ResizeObserver) {
            const observer = new ResizeObserver(measure);
            observer.observe(nav);
            return () => observer.disconnect();
        }
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
    }, []);

    return (
        <div className="nit-ask-page">
            <Header page="ai" user={user} fetchNotes={loadHistory} loading={chat.history.status === 'loading'} />
            <div
                className="nit-ask-shell"
                ref={shellRef}
                style={navHeight ? { '--nit-ask-nav-h': `${navHeight}px` } : undefined}
            >
                <AskChat chat={chat} variant="page" />
            </div>
        </div>
    );
};

export default AskAI;
