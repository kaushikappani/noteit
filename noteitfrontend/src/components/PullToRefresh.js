import React, { useEffect, useRef, useState } from "react";
import { ArrowDown } from "react-bootstrap-icons";
import "./PullToRefresh.css";

const THRESHOLD = 72; // px of (damped) pull that triggers a refresh
const MAX_PULL = 110;
const MIN_SPIN_MS = 600; // a refresh that answers instantly still reads as one
const PHONE_TOUCH = "(max-width: 899.98px) and (pointer: coarse)";

// A touch that starts in one of these isn't a page pull: typing, an open sheet or dialog, or
// something that scrolls on its own.
const IGNORE = 'input, textarea, select, [contenteditable="true"], .sun-editor, [role="dialog"], .MuiModal-root, .modal';
const overlayOpen = () => !!document.querySelector('[role="dialog"], .MuiModal-root, .modal.show');

const scrollsItself = (el) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
        if (n.scrollTop > 0) return true;
        const oy = window.getComputedStyle(n).overflowY;
        if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight + 1 && n.scrollTop > 0) return true;
    }
    return false;
};

/**
 * Pull down at the top of the page to refresh — on phones, where the header's refresh button is
 * hidden. Drop it into a page: <PullToRefresh onRefresh={() => load()} />. onRefresh may return a
 * promise; the spinner stays until it settles. Listens on window, so it works on pages whose
 * document is the scroller (Notes v2 compact, Expenses).
 */
const PullToRefresh = ({ onRefresh, disabled = false }) => {
    const [pull, setPull] = useState(0);
    const [refreshing, setRefreshing] = useState(false);
    const latest = useRef(onRefresh);
    latest.current = onRefresh;
    const state = useRef({ active: false, startX: 0, startY: 0, dir: null, pull: 0, busy: false });

    useEffect(() => {
        if (disabled || !window.matchMedia || !window.matchMedia(PHONE_TOUCH).matches) return undefined;
        // Chrome's own pull-to-refresh (in a browser tab) would reload the whole app instead.
        document.documentElement.classList.add("nit-ptr-on");
        const s = state.current;

        const onStart = (e) => {
            if (s.busy || e.touches.length !== 1 || window.scrollY > 0 || overlayOpen()) return;
            const t = e.target;
            if (t.closest && t.closest(IGNORE)) return;
            if (scrollsItself(t)) return;
            s.active = true;
            s.dir = null;
            s.startX = e.touches[0].clientX;
            s.startY = e.touches[0].clientY;
            s.pull = 0;
        };
        const onMove = (e) => {
            if (!s.active) return;
            const dx = e.touches[0].clientX - s.startX;
            const dy = e.touches[0].clientY - s.startY;
            if (!s.dir) {
                if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
                s.dir = Math.abs(dy) > Math.abs(dx) && dy > 0 ? "down" : "other"; // a sideways swipe or an upward scroll
            }
            if (s.dir !== "down" || window.scrollY > 0) {
                s.active = false;
                if (s.pull) setPull((s.pull = 0));
                return;
            }
            const next = Math.min(MAX_PULL, dy * 0.5); // damped, like the native gesture
            if (Math.abs(next - s.pull) >= 1) setPull((s.pull = next));
        };
        const onEnd = async () => {
            if (!s.active) return;
            s.active = false;
            if (s.pull < THRESHOLD) {
                setPull((s.pull = 0));
                return;
            }
            s.busy = true;
            setRefreshing(true);
            setPull(THRESHOLD);
            try {
                await Promise.all([
                    Promise.resolve().then(() => latest.current && latest.current()),
                    new Promise((r) => setTimeout(r, MIN_SPIN_MS)),
                ]);
            } catch (err) {
                // The page shows its own load errors.
            } finally {
                s.busy = false;
                s.pull = 0;
                setRefreshing(false);
                setPull(0);
            }
        };

        window.addEventListener("touchstart", onStart, { passive: true });
        window.addEventListener("touchmove", onMove, { passive: true });
        window.addEventListener("touchend", onEnd);
        window.addEventListener("touchcancel", onEnd);
        return () => {
            document.documentElement.classList.remove("nit-ptr-on");
            window.removeEventListener("touchstart", onStart);
            window.removeEventListener("touchmove", onMove);
            window.removeEventListener("touchend", onEnd);
            window.removeEventListener("touchcancel", onEnd);
        };
    }, [disabled]);

    const progress = Math.min(1, pull / THRESHOLD);
    const shown = pull > 0 || refreshing;
    return (
        <div
            className={`nit-ptr${shown ? " is-shown" : ""}${refreshing ? " is-refreshing" : ""}${state.current.active ? " is-dragging" : ""}`}
            style={{ transform: `translate(-50%, ${pull - 56}px)`, opacity: shown ? Math.max(0.35, progress) : 0 }}
            aria-hidden={!refreshing}
        >
            {refreshing ? (
                <span className="nit-ptr-spinner" />
            ) : (
                <ArrowDown className="nit-ptr-arrow" style={{ transform: `rotate(${progress >= 1 ? 180 : 0}deg)` }} />
            )}
            <span className="nit-visually-hidden" aria-live="polite">{refreshing ? "Refreshing" : ""}</span>
        </div>
    );
};

export default PullToRefresh;
