import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useHistory } from "react-router-dom";
import useMediaQuery from "@mui/material/useMediaQuery";
import { ArrowClockwise, CloudArrowUp, CloudCheck, CloudSlash, ExclamationCircle, XLg } from "react-bootstrap-icons";
import { dismissSyncError, dismissUpdate, getSyncState, subscribeSync } from "../utils/serviceWorker";
import { PHONE_QUERY } from "./MobileTabBar";

const SYNCED_FOR = 2500;

/**
 * Connection and sync status, plus "updated — reload". One notice at a time: offline, a refused
 * sync, syncing, "Synced" (briefly), then the update offer. Phones: a strip docked on top of the
 * tab bar (or the bottom edge when the bar is hidden); wider screens: a pill at the bottom.
 * Styles in App.css.
 */
const OfflineBanner = () => {
    const history = useHistory();
    const isPhone = useMediaQuery(PHONE_QUERY, { noSsr: true });
    const stripRef = useRef(null);
    const [online, setOnline] = useState(() => navigator.onLine !== false);
    const [sync, setSync] = useState(getSyncState);
    const [justSynced, setJustSynced] = useState(false);

    useEffect(() => subscribeSync(setSync), []);

    useEffect(() => {
        const up = () => setOnline(true);
        const down = () => setOnline(false);
        window.addEventListener("online", up);
        window.addEventListener("offline", down);
        return () => {
            window.removeEventListener("online", up);
            window.removeEventListener("offline", down);
        };
    }, []);

    useEffect(() => {
        if (!sync.syncedAt) return undefined;
        setJustSynced(true);
        const t = setTimeout(() => setJustSynced(false), SYNCED_FOR);
        return () => clearTimeout(t);
    }, [sync.syncedAt]);

    let notice = null;
    if (!online || sync.networkDown) {
        notice = { kind: "offline", icon: CloudSlash, text: "You're offline — changes will sync when you're back" };
    } else if (sync.syncError) {
        notice =
            sync.syncError.reason === "auth"
                ? {
                      kind: "error",
                      icon: ExclamationCircle,
                      text: "Sign in again to sync your offline changes",
                      action: { label: "Sign in", run: () => history.push("/") },
                      onDismiss: dismissSyncError,
                  }
                : {
                      kind: "error",
                      icon: ExclamationCircle,
                      text: `An offline edit couldn't be saved${sync.syncError.message ? `: ${sync.syncError.message}` : ""}`,
                      onDismiss: dismissSyncError,
                  };
    } else if (sync.pending > 0) {
        notice = { kind: "syncing", icon: CloudArrowUp, text: "Syncing your changes…" };
    } else if (justSynced) {
        notice = { kind: "synced", icon: CloudCheck, text: "Synced" };
    } else if (sync.updateReady) {
        notice = {
            kind: "update",
            icon: ArrowClockwise,
            text: "NoteIt was updated",
            // Only on request: a reload in the middle of typing would be worse than an old version.
            action: { label: "Reload", run: () => window.location.reload() },
            onDismiss: dismissUpdate,
        };
    }

    // On phones the strip's height (it wraps on narrow screens) is published as --nit-notice-h, so
    // the tab bar's lifted buttons and the page's bottom padding make room (MobileTabBar.css,
    // index.css). Wider screens float a pill over the content instead: 0px.
    const hasNotice = !!notice;
    useLayoutEffect(() => {
        const root = document.documentElement.style;
        const el = stripRef.current;
        if (!el || !isPhone) {
            root.setProperty("--nit-notice-h", "0px");
            return undefined;
        }
        const publish = () => root.setProperty("--nit-notice-h", `${el.offsetHeight}px`);
        publish();
        if (!window.ResizeObserver) return undefined;
        const observer = new ResizeObserver(publish);
        observer.observe(el);
        return () => observer.disconnect();
    }, [isPhone, hasNotice]);

    const Icon = notice && notice.icon;
    // The live region stays mounted so screen readers announce each change.
    return (
        <div role="status" aria-live="polite">
            {notice && (
                <div ref={stripRef} className={`nit-notice nit-notice--${notice.kind}`}>
                    <Icon className="nit-notice-icon" aria-hidden="true" />
                    <span className="nit-notice-text">{notice.text}</span>
                    {notice.action && (
                        <button type="button" className="nit-notice-btn" onClick={notice.action.run}>
                            {notice.action.label}
                        </button>
                    )}
                    {notice.onDismiss && (
                        <button type="button" className="nit-notice-x" onClick={notice.onDismiss} aria-label="Dismiss">
                            <XLg aria-hidden="true" />
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};

export default OfflineBanner;
