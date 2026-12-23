import React, { useState } from 'react';
import { BoxArrowUp, Phone, PlusSquare, XLg } from 'react-bootstrap-icons';
import { isInstalled, isIOS, useInstallPrompt } from '../utils/install';

const DISMISSED_KEY = 'noteit.install.dismissed';
const isTouch = () => !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
const wasDismissed = () => {
    try {
        return !!localStorage.getItem(DISMISSED_KEY);
    } catch (e) {
        return false;
    }
};

/**
 * Home, on a phone, while NoteIt runs in a browser tab: how to install it, so it opens full screen
 * without the browser's bars. Android gets the browser's own prompt from a button; an iPhone has
 * no such prompt, so the card shows the two steps. Closing it is remembered. Styles: hm-install in
 * pages/home.css.
 */
const InstallCard = () => {
    const install = useInstallPrompt();
    const [closed, setClosed] = useState(() => wasDismissed() || isInstalled() || !isTouch());
    const ios = isIOS();
    if (closed || !(install || ios)) return null;

    const close = () => {
        setClosed(true);
        try {
            localStorage.setItem(DISMISSED_KEY, '1');
        } catch (e) {
            // private mode: it comes back next time
        }
    };

    return (
        <section className="hm-card hm-install" aria-label="Install NoteIt">
            <Phone className="hm-install-icon" aria-hidden="true" />
            <div className="hm-install-text">
                <strong>Install NoteIt</strong>
                {ios ? (
                    <span>
                        Tap <BoxArrowUp aria-hidden="true" /> Share, then <PlusSquare aria-hidden="true" /> Add to Home Screen. It
                        opens full screen, without the browser's bars.
                    </span>
                ) : (
                    <span>It opens full screen, without the browser's bars.</span>
                )}
            </div>
            {!ios && (
                <button type="button" className="hm-install-btn" onClick={install}>
                    Install
                </button>
            )}
            <button type="button" className="hm-install-x" onClick={close} aria-label="Don't show this again">
                <XLg aria-hidden="true" />
            </button>
        </section>
    );
};

export default InstallCard;
