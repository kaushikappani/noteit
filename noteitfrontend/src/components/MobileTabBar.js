import React, { useEffect, useState, useLayoutEffect } from "react";
import { Link, useLocation } from "react-router-dom";
import useMediaQuery from "@mui/material/useMediaQuery";
import { HouseDoor, HouseDoorFill, PiggyBank, PiggyBankFill, Stars, Sticky, StickyFill, Wallet, WalletFill } from "react-bootstrap-icons";
import useKeyboardOpen from "../utils/useKeyboardOpen";
import { ensureUserInfo } from "../utils/session";
import "./MobileTabBar.css";

// Phones: the same breakpoint as Notes v2's compact layout (MUI's md, 900px).
export const PHONE_QUERY = "(max-width: 899.98px)";
// The bar's height; keep in step with .nit-tabbar in MobileTabBar.css.
const TABBAR_H = "calc(60px + env(safe-area-inset-bottom, 0px))";
// Notes v2 shows an open note full-screen on phones under this hash (NOTE_HASH in pages/NotesV2.js).
const NOTE_HASH = "#note";

// Five tabs fit a phone; Profile moved off the bar when Home came in — it is the avatar on Home
// (and in the navbar on wider screens). /profile itself still shows the bar, with no tab lit.
const TABS = [
    { to: "/home", label: "Home", icon: HouseDoor, activeIcon: HouseDoorFill, paths: ["/home", "/discover", "/agents", "/apps"] },
    { to: "/notesv2", label: "Notes", icon: Sticky, activeIcon: StickyFill, paths: ["/notesv2", "/notes", "/archived", "/createnote"] },
    { to: "/expensetracker", label: "Expenses", icon: Wallet, activeIcon: WalletFill, paths: ["/expensetracker"] },
    { to: "/genai", label: "Ask AI", icon: Stars, activeIcon: Stars, paths: ["/genai"] },
    { to: "/stock/portfolio", label: "Portfolio", icon: PiggyBank, activeIcon: PiggyBankFill, paths: ["/stock/portfolio", "/tradebook", "/stock/screener"] },
];

// Signed-out and stand-alone screens get no app navigation; every other route does, so a new
// in-app page has the bar without being listed here.
const NO_TABBAR = [/^\/$/, /^\/register\/?$/, /^\/forgotpassword\/?$/, /^\/passwordreset\//, /^\/confirm\//, /^\/mcp-login\/?$/, /^\/marketdesk/];

const hasUserInfo = () => {
    try {
        return !!localStorage.getItem("userInfo");
    } catch (e) {
        return false;
    }
};

/**
 * Signed in = the login's localStorage entry, or (when that's missing but the cookie session
 * isn't, e.g. storage was cleared) the server says so — and then the entry is restored.
 */
function useSignedIn(pathname, wanted) {
    const local = hasUserInfo(); // read on every render: sign-in and sign-out change it without telling us
    const [confirmed, setConfirmed] = useState(false);

    useEffect(() => {
        if (pathname === "/") setConfirmed(false); // the sign-in page: whoever comes next proves it again
    }, [pathname]);

    useEffect(() => {
        if (local || confirmed || !wanted) return undefined;
        let live = true;
        ensureUserInfo().then((info) => live && info && setConfirmed(true));
        return () => {
            live = false;
        };
    }, [local, confirmed, wanted]);

    return local || confirmed;
}

const isActive = (tab, pathname) => tab.paths.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/**
 * App-style bottom navigation on phones. Mounted once in App.js; renders nothing on wider
 * screens. While it shows, <body> has `nit-has-tabbar` and :root's --nit-tabbar-h is its
 * height (0px otherwise) — pages and MobileTabBar.css use those to keep clear of it.
 */
const MobileTabBar = () => {
    const { pathname, hash } = useLocation();
    const isPhone = useMediaQuery(PHONE_QUERY, { noSsr: true });
    const appRoute = !NO_TABBAR.some((re) => re.test(pathname));
    const signedIn = useSignedIn(pathname, isPhone && appRoute);
    const wanted = isPhone && appRoute && signedIn;
    const keyboardOpen = useKeyboardOpen(wanted);
    const noteOpen = pathname === "/notesv2" && hash === NOTE_HASH; // the note has the whole screen
    const visible = wanted && !keyboardOpen && !noteOpen;

    // Layout effects: the classes must be on <body> before the first paint, or the header shows for a
    // frame and pages that measure the navbar (Notes v2, Ask AI) read its old height.
    useLayoutEffect(() => {
        document.body.classList.toggle("nit-has-tabbar", visible);
        document.documentElement.style.setProperty("--nit-tabbar-h", visible ? TABBAR_H : "0px");
    }, [visible]);

    // The bar belongs on this screen, even while the keyboard or an open note hides it: the header
    // drops the links the bar repeats without them popping back in mid-typing.
    useLayoutEffect(() => {
        document.body.classList.toggle("nit-tabbar-route", wanted);
    }, [wanted]);

    useEffect(
        () => () => {
            document.body.classList.remove("nit-has-tabbar", "nit-tabbar-route");
            document.documentElement.style.setProperty("--nit-tabbar-h", "0px");
        },
        []
    );

    // Stays mounted on phones while hidden, so showing and hiding can slide.
    if (!isPhone) return null;

    return (
        <nav className={`nit-tabbar ${visible ? "" : "is-hidden"}`} aria-label="Main" aria-hidden={visible ? undefined : true}>
            <ul className="nit-tabbar-list">
                {TABS.map((tab) => {
                    const active = isActive(tab, pathname);
                    const Icon = active ? tab.activeIcon : tab.icon;
                    return (
                        <li key={tab.to}>
                            <Link
                                to={tab.to}
                                className={`nit-tab ${active ? "active" : ""}`}
                                aria-current={active ? "page" : undefined}
                                tabIndex={visible ? undefined : -1}
                                onClick={() => {
                                    // Tapping the tab you're on goes back to the top, as in native apps.
                                    if (pathname === tab.to) window.scrollTo({ top: 0, behavior: "smooth" });
                                }}
                            >
                                <span className="nit-tab-icon" aria-hidden="true">
                                    <Icon />
                                </span>
                                <span className="nit-tab-label">{tab.label}</span>
                            </Link>
                        </li>
                    );
                })}
            </ul>
        </nav>
    );
};

export default MobileTabBar;
