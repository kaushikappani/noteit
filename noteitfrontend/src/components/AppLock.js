import React, { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { useHistory, useLocation } from "react-router-dom";
import { Fingerprint, LockFill } from "react-bootstrap-icons";
import { currentEmail, getEpoch, isLocked, subscribe, unlockApp, watchAppLock, watchSignIns } from "../utils/appLock";
import { logout } from "../utils/logout";
import "./AppLock.css";

// Screens that work signed out, or stand alone (the MCP sign-in an AI app opens): never locked.
const NO_LOCK = [/^\/$/, /^\/register\/?$/, /^\/forgotpassword\/?$/, /^\/passwordreset\//, /^\/confirm\//, /^\/mcp-login\/?$/];

// Browsers say little on purpose (a cancel, a timeout and a missing key all read NotAllowedError).
const failureText = (e) =>
    e && e.name === "SecurityError"
        ? "This address can't use the device lock. Use your password instead."
        : "That didn't work. Try again, or use your password.";

/** Resolves true once the page has focus (WebAuthn refuses an unfocused page), false after `ms`. */
const whenFocused = (ms) =>
    new Promise((resolve) => {
        if (document.hasFocus()) {
            resolve(true);
            return;
        }
        let timer = null;
        const done = (value) => {
            window.removeEventListener("focus", onFocus);
            clearTimeout(timer);
            resolve(value);
        };
        const onFocus = () => done(true);
        window.addEventListener("focus", onFocus);
        timer = setTimeout(() => done(false), ms);
    });

/**
 * The app lock screen (see utils/appLock.js for what it is and isn't). Mounted once in App.js;
 * renders nothing unless the lock is on for the signed-in account and this tab is locked. It
 * covers the app rather than replacing it, so the page underneath keeps its URL and state: a
 * notification's /notesv2?note=… is open once you unlock.
 */
const AppLock = () => {
    const { pathname } = useLocation();
    const history = useHistory();
    const [, rerender] = useReducer((n) => n + 1, 0);
    const [error, setError] = useState(null);
    const [prompting, setPrompting] = useState(false); // a tapped "Unlock" is waiting on the device
    const [leaving, setLeaving] = useState(false);
    const pending = useRef(null); // { auto, controller, done } of the prompt in flight
    const autoEpoch = useRef(-1);
    const rootRef = useRef(null);

    // Synchronous, so the lock screen is in the DOM before the privacy cover comes off on return.
    useEffect(() => subscribe(() => flushSync(() => rerender())), []);
    useEffect(() => watchAppLock(), []);
    useEffect(() => watchSignIns(), []);

    const email = currentEmail();
    const showing = !NO_LOCK.some((re) => re.test(pathname)) && isLocked(email);
    const epoch = getEpoch();

    useEffect(() => {
        if (!showing) {
            setError(null);
            setLeaving(false);
        }
    }, [showing]);

    // The app underneath is out of reach while locked: no tabbing or screen reader into it, and
    // an open MUI dialog's focus trap can't pull focus back from the lock screen.
    useLayoutEffect(() => {
        if (!showing) return undefined;
        const made = [];
        Array.from(document.body.children).forEach((el) => {
            if (el === rootRef.current || el.tagName === "SCRIPT" || el.hasAttribute("inert")) return;
            el.setAttribute("inert", "");
            made.push(el);
        });
        return () => made.forEach((el) => el.removeAttribute("inert"));
    }, [showing]);

    // Focus moves into the lock screen. On a mouse/keyboard computer straight to "Unlock", so
    // Enter works; on touch screens the dialog itself, so no focus ring greets you on opening.
    useEffect(() => {
        const root = rootRef.current;
        if (!showing || !root) return;
        const fine = window.matchMedia && window.matchMedia("(pointer: fine)").matches;
        const target = (fine && root.querySelector(".nit-lock-btn")) || root;
        target.focus({ preventScroll: true });
    }, [showing]);

    const attempt = async (auto) => {
        const current = pending.current;
        if (current) {
            if (auto || !current.auto) return; // one prompt at a time
            // A tap replaces an automatic try (which may be stuck waiting for a gesture).
            current.controller.abort();
            await current.done;
        }
        const controller = new AbortController();
        const run = unlockApp(email, { signal: controller.signal });
        const entry = { auto, controller, done: run.catch(() => {}) };
        pending.current = entry;
        if (!auto) {
            setPrompting(true);
            setError(null);
        }
        try {
            await run;
        } catch (e) {
            // An automatic try fails quietly: browsers that want a tap first (iOS) refuse it.
            if (!auto && e.name !== "AbortError") setError(failureText(e));
        } finally {
            if (pending.current === entry) pending.current = null;
            if (!auto) setPrompting(false);
        }
    };
    const attemptRef = useRef(attempt);
    attemptRef.current = attempt;

    // Offer the fingerprint once each time the lock appears, if the browser allows it without a tap.
    useEffect(() => {
        if (!showing || autoEpoch.current === epoch) return undefined;
        autoEpoch.current = epoch;
        let live = true;
        whenFocused(1500).then((focused) => {
            if (live && focused && document.visibilityState === "visible") attemptRef.current(true);
        });
        return () => {
            live = false;
        };
    }, [showing, epoch]);

    const usePassword = async () => {
        if (pending.current) pending.current.controller.abort();
        setLeaving(true);
        // logout() asks first if offline note edits are still queued, then goes to the sign-in page
        // (no lock there). Signing in with the password unlocks: watchSignIns in utils/appLock.
        const left = await logout(history);
        if (!left) setLeaving(false);
    };

    if (!showing) return null;

    const offline = navigator.onLine === false;
    return createPortal(
        <div
            ref={rootRef}
            className="nit-lock"
            role="dialog"
            aria-modal="true"
            aria-labelledby="nit-lock-title"
            aria-describedby="nit-lock-sub"
            tabIndex={-1}
        >
            <div className="nit-lock-inner">
                <div className="nit-lock-brand">
                    <img className="nit-lock-icon" src={`${process.env.PUBLIC_URL}/icon512_rounded.png`} alt="" width="76" height="76" />
                    <h1 id="nit-lock-title" className="nit-lock-name">NoteIt</h1>
                    <p id="nit-lock-sub" className="nit-lock-sub">
                        <LockFill aria-hidden="true" /> Locked
                    </p>
                    {email && <p className="nit-lock-who">{email}</p>}
                </div>

                <div className="nit-lock-actions">
                    {error && (
                        <p className="nit-lock-error" role="alert">
                            {error}
                        </p>
                    )}
                    <button
                        type="button"
                        className="nit-lock-btn"
                        onClick={() => attempt(false)}
                        disabled={prompting || leaving}
                    >
                        <Fingerprint aria-hidden="true" /> {prompting ? "Waiting for your device…" : "Unlock"}
                    </button>
                    <button type="button" className="nit-lock-alt" onClick={usePassword} disabled={leaving}>
                        {leaving ? "Signing out…" : "Use password instead"}
                    </button>
                    <p className="nit-lock-hint">
                        {offline
                            ? "You're offline: signing back in with your password needs a connection."
                            : "Signs you out here, so you can sign back in with your password."}
                    </p>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default AppLock;
