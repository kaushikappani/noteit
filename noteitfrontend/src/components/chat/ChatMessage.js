import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    ArrowClockwise, Bell, BoxArrowUpRight, Check2, Clipboard, CurrencyRupee, ExclamationCircle, Globe2,
    JournalPlus, JournalText, PiggyBank, Stars,
} from 'react-bootstrap-icons';
import ChatMarkdown from './ChatMarkdown';
import { copyText, errorText, saveAnswerAsNote } from './chatApi';

// Where each kind of source opens. Notes v2 handles ?note=<id> and ?view=reminders deep links.
const SOURCE_KINDS = {
    note: { Icon: JournalText, to: (s) => `/notesv2?note=${encodeURIComponent(s.id)}`, text: (s) => s.title || 'Note' },
    expenses: { Icon: CurrencyRupee, to: () => '/expensetracker', text: (s) => s.label || 'Expenses' },
    reminder: { Icon: Bell, to: () => '/notesv2?view=reminders', text: (s) => s.label || 'Reminders' },
    portfolio: { Icon: PiggyBank, to: () => '/stock/portfolio', text: (s) => s.label || 'Portfolio' },
    web: { Icon: Globe2, href: (s) => s.url, text: (s) => s.label || 'Web' },
};

const SourceChip = ({ source, onNavigate }) => {
    const kind = SOURCE_KINDS[source.type];
    if (!kind) return null;
    const { Icon } = kind;
    const label = kind.text(source);
    if (kind.href) {
        const href = kind.href(source);
        if (!/^https:\/\//i.test(href || '')) return null;
        return (
            <a className="nit-ask-source" href={href} target="_blank" rel="noopener noreferrer" title={label}>
                <Icon aria-hidden="true" />
                <span>{label}</span>
                <BoxArrowUpRight aria-hidden="true" className="nit-ask-source-ext" />
            </a>
        );
    }
    if (source.type === 'note' && !source.id) return null;
    return (
        <Link className="nit-ask-source" to={kind.to(source)} onClick={onNavigate} title={label}>
            <Icon aria-hidden="true" />
            <span>{label}</span>
        </Link>
    );
};

const AiActions = ({ message, question, onNoteSaved, onNavigate, notify }) => {
    const [copied, setCopied] = useState(false);
    const [saving, setSaving] = useState(false);
    const [savedId, setSavedId] = useState(null);
    const timer = useRef(null);
    const mounted = useRef(true);

    useEffect(() => () => {
        mounted.current = false;
        clearTimeout(timer.current);
    }, []);

    const copy = async () => {
        try {
            await copyText(message.content);
            setCopied(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => mounted.current && setCopied(false), 1600);
        } catch (_) {
            notify('warning', "Couldn't copy. Select the text and copy it instead.");
        }
    };

    const save = async () => {
        if (saving) return;
        setSaving(true);
        try {
            const note = await saveAnswerAsNote({ question, markdown: message.content });
            if (!mounted.current) return;
            // The button turns into "Saved · Open"; a toast would only cover the composer.
            setSavedId((note && note._id) || 'saved');
            if (onNoteSaved) onNoteSaved(note);
        } catch (e) {
            notify('warning', errorText(e, "Couldn't save the note."));
        } finally {
            if (mounted.current) setSaving(false);
        }
    };

    return (
        <div className="nit-ask-actions">
            <button type="button" className="nit-ask-action" onClick={copy} aria-label={copied ? 'Copied' : 'Copy answer'}>
                {copied ? <Check2 aria-hidden="true" /> : <Clipboard aria-hidden="true" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
            {savedId && savedId !== 'saved' ? (
                <Link className="nit-ask-action is-done" to={`/notesv2?note=${encodeURIComponent(savedId)}`} onClick={onNavigate}>
                    <Check2 aria-hidden="true" />
                    <span>Saved · Open</span>
                </Link>
            ) : (
                <button type="button" className="nit-ask-action" onClick={save} disabled={saving || !!savedId}>
                    {savedId ? <Check2 aria-hidden="true" /> : <JournalPlus aria-hidden="true" />}
                    <span>{saving ? 'Saving…' : savedId ? 'Saved' : 'Save as note'}</span>
                </button>
            )}
        </div>
    );
};

const ChatMessage = ({ message, question, onRetry, onNoteSaved, onNavigate, notify }) => {
    if (message.role === 'user') {
        return (
            <div className="nit-ask-msg nit-ask-msg--user" data-msg-id={message.id}>
                <div className="nit-ask-bubble">{message.content}</div>
            </div>
        );
    }

    if (message.error) {
        return (
            <div className="nit-ask-msg nit-ask-msg--ai" data-msg-id={message.id}>
                <div className="nit-ask-avatar is-error" aria-hidden="true"><ExclamationCircle /></div>
                <div className="nit-ask-error" role="alert">
                    <span>{message.content}</span>
                    {onRetry && (
                        <button type="button" className="nit-ask-action" onClick={() => onRetry(message)}>
                            <ArrowClockwise aria-hidden="true" />
                            <span>Retry</span>
                        </button>
                    )}
                </div>
            </div>
        );
    }

    const sources = (message.sources || []).filter((s) => s && SOURCE_KINDS[s.type]);
    return (
        <div className="nit-ask-msg nit-ask-msg--ai" data-msg-id={message.id}>
            <div className="nit-ask-avatar" aria-hidden="true"><Stars /></div>
            <div className="nit-ask-ai-body">
                <ChatMarkdown>{message.content}</ChatMarkdown>
                {sources.length > 0 && (
                    <div className="nit-ask-sources" aria-label="Sources">
                        {sources.map((s, i) => (
                            <SourceChip key={`${s.type}-${s.id || s.url || s.label}-${i}`} source={s} onNavigate={onNavigate} />
                        ))}
                    </div>
                )}
                <AiActions message={message} question={question} onNoteSaved={onNoteSaved} onNavigate={onNavigate} notify={notify} />
            </div>
        </div>
    );
};

export default React.memo(ChatMessage);
