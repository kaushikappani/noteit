import { useLayoutEffect, useState } from "react";

// Less than this is the browser's own bars moving, not a keyboard.
const KEYBOARD_MIN = 120;
// After the focus moves the keyboard slides for a moment; keep measuring until it settles.
const SETTLE_MS = 900;
// Room kept between the caret and the edges of the scrolling text.
const CARET_ROOM = 20;

const IDLE = { field: null, keyboard: false };

/** Where the caret is on screen: the line in the note, or the whole title / label field. */
function caretBox() {
    const el = document.activeElement;
    if (!el) return null;
    if (!el.isContentEditable) return el.getBoundingClientRect();
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed || !el.contains(sel.anchorNode)) return null;
    const range = sel.getRangeAt(0);
    const rect = range.getClientRects()[0];
    if (rect) return rect;
    // An empty line has no text to measure: use the line itself.
    let node = range.startContainer;
    if (node.nodeType === 1 && node.childNodes[range.startOffset]) node = node.childNodes[range.startOffset];
    if (node.nodeType !== 1) node = node.parentElement;
    return node && node !== el ? node.getBoundingClientRect() : null;
}

/**
 * The open note on a phone, as a screen of its own: it fills exactly the part of the page that is
 * visible, so its app bar stays at the top and its formatting bar sits on the keyboard, and only
 * the text between them scrolls. (iPhones don't shrink the page for the keyboard: they slide the
 * page under it, which carries `fixed` bars away. The visual viewport says what is left.)
 *
 * Writes --note-top / --note-h on the root element, keeps the caret in view when the room for the
 * text changes, and returns what is being typed in:
 *   { field: null | "text" | "field", keyboard: boolean }
 * `field` goes back to null when the keyboard is put away, even if the browser leaves the focus.
 */
export default function useNoteScreen(rootRef, scrollRef, enabled) {
    const [typing, setTyping] = useState(IDLE);

    useLayoutEffect(() => {
        const root = rootRef.current;
        const scroller = scrollRef.current;
        if (!enabled || !root || !scroller) {
            setTyping((t) => (t.field || t.keyboard ? IDLE : t));
            return undefined;
        }
        const vv = window.visualViewport;
        const page = document.documentElement;
        let width = 0;
        let tallest = 0; // the visible height without a keyboard
        let field = null;
        let keyboard = false;
        let seen = false; // a keyboard came up for this field
        let raf = 0;
        let until = 0;
        let blurTimer = null;

        const publish = () => {
            const shown = field && (keyboard || !seen) ? field : null; // !seen: a hardware keyboard
            setTyping((t) => (t.field === shown && t.keyboard === keyboard ? t : { field: shown, keyboard }));
        };
        const kindOf = (el) => {
            if (!el || !root.contains(el) || el.closest(".se-dialog")) return null;
            if (el.isContentEditable) return "text";
            return /^(INPUT|TEXTAREA)$/.test(el.tagName) && !el.readOnly ? "field" : null;
        };
        const setField = (next) => {
            if (next !== field && !(next && field)) seen = next ? keyboard : false;
            field = next;
            publish();
        };
        const place = () => {
            // Pinch-zoomed (possible in a browser tab): keep the full size rather than shrink with the zoom.
            const scale = vv ? vv.scale : 1;
            const height = Math.round(vv ? vv.height * scale : window.innerHeight);
            const top = vv && scale < 1.01 ? Math.max(0, Math.round(vv.offsetTop)) : 0;
            root.style.setProperty("--note-top", `${top}px`);
            root.style.setProperty("--note-h", `${height}px`);
            if (page.clientWidth !== width) {
                width = page.clientWidth; // turned: measure afresh
                tallest = 0;
            }
            tallest = Math.max(tallest, height);
            const up = tallest - height > KEYBOARD_MIN;
            if (up !== keyboard) {
                keyboard = up;
                if (up && field) seen = true;
                publish();
            }
        };
        const tick = () => {
            place();
            if (Date.now() < until) raf = requestAnimationFrame(tick);
        };
        const settle = () => {
            until = Date.now() + SETTLE_MS;
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(tick);
        };
        const reveal = () => {
            if (!field) return;
            const box = caretBox();
            if (!box) return;
            const view = scroller.getBoundingClientRect();
            const below = box.bottom + CARET_ROOM - view.bottom;
            const above = view.top + 8 - box.top;
            if (below > 0) scroller.scrollTop += below;
            else if (above > 0) scroller.scrollTop -= above;
        };
        const onFocusIn = (e) => {
            clearTimeout(blurTimer);
            setField(kindOf(e.target));
            settle();
        };
        const onFocusOut = () => {
            clearTimeout(blurTimer);
            blurTimer = setTimeout(() => setField(kindOf(document.activeElement)), 80); // may just be moving to the next field
            settle();
        };
        const onInput = () => requestAnimationFrame(reveal);

        place();
        setField(kindOf(document.activeElement)); // a new note's title is focused as it opens
        if (field) settle();
        const observer = typeof ResizeObserver === "function" ? new ResizeObserver(reveal) : null;
        if (observer) observer.observe(scroller);
        if (vv) {
            vv.addEventListener("resize", settle);
            vv.addEventListener("scroll", place);
        }
        window.addEventListener("resize", settle);
        document.addEventListener("focusin", onFocusIn);
        document.addEventListener("focusout", onFocusOut);
        root.addEventListener("input", onInput);
        return () => {
            cancelAnimationFrame(raf);
            clearTimeout(blurTimer);
            if (observer) observer.disconnect();
            if (vv) {
                vv.removeEventListener("resize", settle);
                vv.removeEventListener("scroll", place);
            }
            window.removeEventListener("resize", settle);
            document.removeEventListener("focusin", onFocusIn);
            document.removeEventListener("focusout", onFocusOut);
            root.removeEventListener("input", onInput);
        };
    }, [rootRef, scrollRef, enabled]);

    return typing;
}
