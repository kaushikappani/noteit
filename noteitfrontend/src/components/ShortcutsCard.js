import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckLg, Clipboard, Lightning } from 'react-bootstrap-icons';

/**
 * Profile → "Shortcuts": the quick ways into NoteIt from the phone's home screen, with the
 * links an iPhone Shortcut needs. Android gets app shortcuts and share-to-NoteIt from the web
 * app manifest; iOS has neither (WebKit doesn't support them), so there the Shortcuts app
 * opens these links instead. Styles: pf-sc-* in pages/profile.css.
 */

const LINKS = [
    { id: 'note', label: 'New note', path: '/notesv2?new=1', hint: 'Opens Notes with a fresh note.' },
    { id: 'expense', label: 'Add expense', path: '/expensetracker?add=1', hint: 'Opens Expenses with the add sheet.' },
    { id: 'reminder', label: 'New reminder', path: '/notesv2?view=reminders&new=1', hint: 'Opens the reminder sheet.' },
    {
        id: 'message',
        label: 'Expense from a message',
        path: '/expensetracker?text=',
        hint: 'Put the message text after "text=" (URL-encoded). In the Shortcuts app: Get Clipboard → URL Encode → Open URL.',
    },
];

const isIOS = () => typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent);
const isStandalone = () =>
    typeof window !== 'undefined' && (window.navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches));

const ShortcutsCard = () => {
    const [copied, setCopied] = useState(null);
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const ios = isIOS();

    useEffect(() => {
        if (!copied) return undefined;
        const t = setTimeout(() => setCopied(null), 2000);
        return () => clearTimeout(t);
    }, [copied]);

    const copy = async (link) => {
        const url = `${origin}${link.path}`;
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(url);
            else window.prompt('Copy this link', url);
            setCopied(link.id);
        } catch (e) {
            window.prompt('Copy this link', url);
        }
    };

    return (
        <section className="pf-card pf-sc">
            <div className="pf-row-head">
                <div>
                    <h2 className="pf-title">
                        <Lightning aria-hidden="true" /> Shortcuts
                    </h2>
                    <p className="pf-sub">Get to a new note, an expense or a reminder from the home screen.</p>
                </div>
            </div>

            {ios ? (
                <>
                    <p className="pf-sc-text">
                        On iPhone, add these links to the <strong>Shortcuts</strong> app: open it, tap +, add the action
                        <strong> Open URL</strong>, paste a link, then add the shortcut to your Home Screen or a widget.
                        {!isStandalone() && ' Add NoteIt to your Home Screen first (Share → Add to Home Screen) for notifications.'}
                    </p>
                    <p className="pf-sc-text">
                        Bank or UPI SMS: copy the message, then run the <strong>Expense from a message</strong> shortcut (or
                        paste it in Add expense → From a bank / UPI message).
                    </p>
                </>
            ) : (
                <>
                    <p className="pf-sc-text">
                        On Android, with NoteIt installed, <strong>long-press the NoteIt icon</strong> for New note, Add expense,
                        New reminder and Ask AI. To record a bank or UPI SMS, open it in Messages, <strong>share</strong> it and
                        pick NoteIt.
                    </p>
                    <p className="pf-sc-text">The links below do the same from a launcher widget, a browser bookmark or another app.</p>
                </>
            )}

            <ul className="pf-sc-list">
                {LINKS.map((link) => (
                    <li key={link.id} className="pf-sc-row">
                        <div className="pf-sc-main">
                            <span className="pf-sc-label">{link.label}</span>
                            <code className="pf-sc-url">{origin}{link.path}</code>
                            <span className="pf-sc-hint">{link.hint}</span>
                        </div>
                        <button type="button" className="pf-btn pf-sc-copy" onClick={() => copy(link)} aria-label={`Copy the ${link.label} link`}>
                            {copied === link.id ? <CheckLg aria-hidden="true" /> : <Clipboard aria-hidden="true" />} {copied === link.id ? 'Copied' : 'Copy'}
                        </button>
                    </li>
                ))}
            </ul>
            <p className="pf-sc-text pf-sc-foot">
                Reminders at a place ring while NoteIt is open near them — see <Link to="/notesv2?view=reminders">Reminders</Link>.
            </p>
        </section>
    );
};

export default ShortcutsCard;
