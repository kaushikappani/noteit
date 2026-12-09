/**
 * Client-side admin gate.
 *
 * Convenience only — it keeps a non-admin from staring at a broken page. The
 * real boundary is adminProtect on the server, which 403s regardless of what the
 * browser believes.
 */

import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ensureUserInfo, readUserInfo } from "../utils/session";
import "./marketdesk.css";

const ADMIN_EMAILS = ["kaushikappani@gmail.com"];

export function currentUser() {
    return readUserInfo();
}

export const isAdmin = (user = currentUser()) =>
    !!user?.email && ADMIN_EMAILS.includes(String(user.email).toLowerCase());

export default function AdminGate({ children }) {
    // The userInfo entry can be missing while the cookie session is fine (opened with a live
    // cookie, the installed app's own storage, cleared storage): ask the server before saying
    // "Sign in required".
    const [user, setUser] = useState(currentUser);
    const [checking, setChecking] = useState(() => !currentUser());

    useEffect(() => {
        if (!checking) return undefined;
        let live = true;
        ensureUserInfo().then((info) => {
            if (!live) return;
            setUser(info);
            setChecking(false);
        });
        return () => {
            live = false;
        };
    }, [checking]);

    if (checking) {
        return (
            <div className="md-scope" style={{ padding: 40, textAlign: "center", color: "#9aa4b2" }} aria-busy="true">
                Checking your session…
            </div>
        );
    }

    if (!user) {
        return (
            <div className="md-scope" style={{ padding: 40, textAlign: "center", color: "#9aa4b2" }}>
                <h4 style={{ color: "#e8ecf1" }}>Sign in required</h4>
                <p>MarketDesk needs an authenticated session.</p>
                <Link to="/">Go to sign in</Link>
            </div>
        );
    }

    if (!isAdmin(user)) {
        return (
            <div className="md-scope" style={{ padding: 40, textAlign: "center", color: "#9aa4b2" }}>
                <h4 style={{ color: "#e8ecf1" }}>Not available</h4>
                <p>MarketDesk is restricted to the account owner.</p>
                <Link to="/notes">Back to notes</Link>
            </div>
        );
    }

    // Every MarketDesk page renders through this gate, which makes it the one
    // place to scope the dark form styling. Bootstrap's light input styles would
    // otherwise leave white boxes inside dark panels.
    return <div className="md-scope">{children}</div>;
}
