import { useEffect, useState } from "react";

// Less than this is browser chrome (URL bar) moving, not a keyboard.
const KEYBOARD_MIN = 120;
// Inputs that open a picker, or nothing, rather than the keyboard.
const NO_KEYBOARD = /^(button|checkbox|color|date|datetime-local|file|hidden|image|month|radio|range|reset|submit|time|week)$/i;

const typingTarget = () => {
    const el = document.activeElement;
    if (!el) return false;
    if (el.isContentEditable || el.tagName === "TEXTAREA") return true;
    return el.tagName === "INPUT" && !NO_KEYBOARD.test(el.type || "text");
};

/**
 * True while the on-screen keyboard is (probably) open. Mobile browsers no longer resize the
 * layout viewport for the keyboard, so the visual viewport tells: it shrinks by the keyboard's
 * height (scaled, so a pinch-zoom doesn't count). Browsers that do resize the page instead are
 * caught by comparing with the height before typing started. Focusing a text field on a touch
 * screen hides things straight away, rather than after the keyboard has slid up.
 */
export default function useKeyboardOpen(enabled) {
    const [open, setOpen] = useState(false);

    useEffect(() => {
        if (!enabled) {
            setOpen(false);
            return undefined;
        }
        const vv = window.visualViewport;
        const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
        let baseline = window.innerHeight;
        let width = window.innerWidth;
        let settle = null;

        const measure = () => {
            if (window.innerWidth !== width || !typingTarget()) {
                width = window.innerWidth;
                baseline = window.innerHeight;
            }
            const covered = vv ? window.innerHeight - vv.height * vv.scale : 0;
            return covered > KEYBOARD_MIN || (typingTarget() && baseline - window.innerHeight > KEYBOARD_MIN);
        };
        const update = () => setOpen(measure());
        const onFocusIn = () => {
            if (!coarse || !typingTarget()) return;
            setOpen(true);
            // If no keyboard showed up after all (hardware keyboard), measuring puts things back.
            clearTimeout(settle);
            settle = setTimeout(update, 700);
        };
        const onFocusOut = () => {
            clearTimeout(settle);
            settle = setTimeout(update, 100); // focus may just be moving to the next field
        };

        update();
        if (vv) vv.addEventListener("resize", update);
        window.addEventListener("resize", update);
        document.addEventListener("focusin", onFocusIn);
        document.addEventListener("focusout", onFocusOut);
        return () => {
            clearTimeout(settle);
            if (vv) vv.removeEventListener("resize", update);
            window.removeEventListener("resize", update);
            document.removeEventListener("focusin", onFocusIn);
            document.removeEventListener("focusout", onFocusOut);
        };
    }, [enabled]);

    return open;
}
