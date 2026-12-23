import React, { useCallback, useEffect, useRef, useState } from "react";
import { useHistory } from "react-router-dom";
import Snackbar from "@mui/material/Snackbar";
import Sheet from "../notesv2/Sheet";
import Header from "../Header";
import PullToRefresh from "../PullToRefresh";
import { ensureUserInfo } from "../../utils/session";
import "../../pages/NotesV2.css"; // the sheet and toast styles
import "../../pages/hub.css";

/* Pieces shared by the Agents and My apps pages. */

/** Page frame: header, pull to refresh, sign-in check. */
export const HubPage = ({ onRefresh, children }) => {
    const history = useHistory();
    const [user, setUser] = useState(null);
    useEffect(() => {
        let live = true;
        ensureUserInfo().then((info) => {
            if (!live) return;
            if (info) setUser(info);
            else history.push("/");
        });
        return () => {
            live = false;
        };
    }, [history]);
    return (
        <div className="hub-page">
            <Header user={user} page="agents" fetchNotes={onRefresh} />
            <PullToRefresh onRefresh={onRefresh} />
            <main className="hub-main">{children}</main>
        </div>
    );
};

/** [node to render, show(message, isError)] */
export const useToast = () => {
    const [toast, setToast] = useState(null);
    const show = useCallback((message, error = false) => setToast({ id: Date.now(), message, error }), []);
    const node = (
        <Snackbar
            key={toast && toast.id}
            open={!!toast}
            autoHideDuration={toast && toast.error ? 5000 : 2200}
            onClose={(e, reason) => reason !== "clickaway" && setToast(null)}
            anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
            ContentProps={{ className: `nv2-toast ${toast && toast.error ? "error" : ""}` }}
            message={toast && toast.message}
        />
    );
    return [node, show];
};

/** Runs one action at a time: a double tap can't send it twice. */
export const useBusy = () => {
    const [busy, setBusy] = useState(false);
    const running = useRef(false);
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const run = useCallback(async (fn) => {
        if (running.current) return undefined;
        running.current = true;
        setBusy(true);
        try {
            return await fn();
        } finally {
            running.current = false;
            if (mounted.current) setBusy(false);
        }
    }, []);
    return [busy, run];
};

export const ConfirmSheet = ({ open, title, text, action = "Delete", onClose, onConfirm, busy }) => (
    <Sheet
        open={open}
        onClose={onClose}
        busy={busy}
        title={title}
        footer={
            <>
                <button type="button" className="nv2-sheet-btn" onClick={onClose} disabled={busy}>Cancel</button>
                <button type="button" className="nv2-sheet-btn danger" onClick={onConfirm} disabled={busy}>{busy ? "Working…" : action}</button>
            </>
        }
    >
        <p className="nv2-confirm-text">{text}</p>
    </Sheet>
);

export const Skeletons = ({ n = 3 }) => (
    <div aria-busy="true" aria-label="Loading">
        {Array.from({ length: n }, (_, i) => <div key={i} className="hub-skel" />)}
    </div>
);

export const Switch = ({ on, onChange, label }) => (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className="hub-switch" onClick={() => onChange(!on)} />
);
