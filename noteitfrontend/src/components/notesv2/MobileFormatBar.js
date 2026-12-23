import React, { useEffect, useRef, useState } from "react";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import {
    ArrowClockwise,
    ArrowCounterclockwise,
    KeyboardFill,
    Link45deg,
    ListCheck,
    ListOl,
    ListUl,
    PlusLg,
    TextIndentLeft,
    TextIndentRight,
    TypeBold,
    TypeH1,
    TypeItalic,
    TypeStrikethrough,
    TypeUnderline,
} from "react-bootstrap-icons";
import FormatMorePanel from "./FormatMorePanel";

/*
 * The phone formatting bar for the Notes v2 editor: one scrolling row of thumb-sized buttons
 * docked at the bottom of what is visible — above the on-screen keyboard when it is up.
 * SunEditor's own toolbar (two rows of small buttons under the title) is hidden on phones
 * (NotesV2.css).
 *
 * It drives the editor through the SunEditor instance it is handed (`editor.core`): text styles
 * and undo/redo through commandHandler, lists and block formats through the plugins' own pick
 * handlers (with their hidden toolbar buttons as the target, so the plugins run exactly as if
 * tapped), the checklist through its plugin, links through the link dialog. The active state
 * mirrors what SunEditor keeps on its hidden toolbar buttons.
 *
 * Two things phones need that a desktop toolbar doesn't:
 *  - the caret must stay put. A tap on the bar is swallowed (no focus change), and when the
 *    editor has lost focus anyway (the title, the keyboard was hidden, the text-style menu) the
 *    last caret position the bar saw is restored before the command runs — SunEditor's own
 *    fallback is the start of the note, which is where the caret was jumping to;
 *  - a swipe across the bar scrolls it and must not press the button under the finger.
 */

const FORMATS = [
    { value: "p", label: "Body" },
    { value: "h1", label: "Title" },
    { value: "h2", label: "Heading" },
    { value: "h3", label: "Subheading" },
];
const SWIPE_PX = 10;
// A mouse event this soon after a touch is the browser repeating the tap.
const TOUCH_ECHO_MS = 700;
// After focus changes the keyboard animates for a moment; keep measuring until it settles.
const SETTLE_MS = 900;

const noEvent = (target) => ({ target, preventDefault() {}, stopPropagation() {} });
const hasClass = (el, cls) => !!el && el.classList.contains(cls);

/** What the current selection is: bold, italic…, which list, the block format. */
function readState(core) {
    const map = core.commandMap || {};
    const listBtn = core.context.list && core.context.list.targetButton;
    const checkBtn = core.context.checklist && core.context.checklist.targetButton;
    const formatText = core.context.formatBlock && core.context.formatBlock.targetText;
    return {
        bold: hasClass(map.STRONG, "active"),
        italic: hasClass(map.EM, "active"),
        underline: hasClass(map.U, "active"),
        strike: hasClass(map.DEL, "active"),
        checklist: hasClass(checkBtn, "active"),
        list: hasClass(listBtn, "active") ? listBtn.getAttribute("data-focus") : null, // "UL" | "OL"
        format: formatText ? String(formatText.getAttribute("data-value") || "p").toLowerCase() : "p",
        outdent: !!(map.OUTDENT && !map.OUTDENT.disabled),
    };
}

/**
 * The bottom edge of the visible part of the page, in layout-viewport pixels: where the bar
 * belongs. Mobile browsers don't shrink the page for the keyboard; the visual viewport says how
 * much is covered and how far it is panned. Re-measured on every viewport, scroll and focus
 * change, and for a moment after each while the keyboard animates.
 */
function useVisibleBottom() {
    const [bottom, setBottom] = useState(() => window.innerHeight);
    useEffect(() => {
        const vv = window.visualViewport;
        let raf = 0;
        let until = 0;
        const measure = () => setBottom(Math.round(vv ? vv.offsetTop + vv.height : window.innerHeight));
        const tick = () => {
            measure();
            if (Date.now() < until) raf = requestAnimationFrame(tick);
        };
        const settle = () => {
            until = Date.now() + SETTLE_MS;
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(tick);
        };
        measure();
        if (vv) {
            vv.addEventListener("resize", settle);
            vv.addEventListener("scroll", measure);
        }
        window.addEventListener("resize", settle);
        window.addEventListener("scroll", measure, { passive: true });
        document.addEventListener("focusin", settle);
        document.addEventListener("focusout", settle);
        return () => {
            cancelAnimationFrame(raf);
            if (vv) {
                vv.removeEventListener("resize", settle);
                vv.removeEventListener("scroll", measure);
            }
            window.removeEventListener("resize", settle);
            window.removeEventListener("scroll", measure);
            document.removeEventListener("focusin", settle);
            document.removeEventListener("focusout", settle);
        };
    }, []);
    return bottom;
}

const MobileFormatBar = ({ editor, disabled = false }) => {
    const [state, setState] = useState({});
    const [formatEl, setFormatEl] = useState(null);
    const [more, setMore] = useState(false);
    const bottom = useVisibleBottom();
    const raf = useRef(0);
    const lastRange = useRef(null); // { sc, so, ec, eo }: the caret as last seen inside the note
    const touch = useRef(null); // the touch in progress over the bar: { x, y, moved }
    const lastTouchAt = useRef(0);

    const core = editor && editor.core;

    // Follow the caret: SunEditor updates its (hidden) buttons on every selection change; the
    // caret position is kept here too, for commands that come after the editor lost focus.
    useEffect(() => {
        if (!core) return undefined;
        const root = core.context.element.wysiwyg;
        const remember = () => {
            const sel = document.getSelection();
            if (!sel || !sel.rangeCount || !root.contains(sel.anchorNode)) return;
            const r = sel.getRangeAt(0);
            lastRange.current = { sc: r.startContainer, so: r.startOffset, ec: r.endContainer, eo: r.endOffset };
        };
        const update = () => {
            remember();
            cancelAnimationFrame(raf.current);
            raf.current = requestAnimationFrame(() => {
                try {
                    setState(readState(core));
                } catch (e) {
                    // editor torn down
                }
            });
        };
        update();
        document.addEventListener("selectionchange", update);
        root.addEventListener("keyup", update);
        root.addEventListener("mouseup", update);
        root.addEventListener("touchend", update);
        return () => {
            cancelAnimationFrame(raf.current);
            document.removeEventListener("selectionchange", update);
            root.removeEventListener("keyup", update);
            root.removeEventListener("mouseup", update);
            root.removeEventListener("touchend", update);
        };
    }, [core]);

    if (!core) return null;

    /** Focus the note without moving the caret: where it last was, else the end of the text. */
    const ensureFocus = () => {
        if (core.hasFocus) return;
        const root = core.context.element.wysiwyg;
        const saved = lastRange.current;
        if (saved && root.contains(saved.sc) && root.contains(saved.ec)) {
            try {
                root.focus({ preventScroll: true });
            } catch (e) {
                root.focus();
            }
            const clamp = (node, offset) => Math.min(offset, node.nodeType === 3 ? node.length : node.childNodes.length);
            core.setRange(saved.sc, clamp(saved.sc, saved.so), saved.ec, clamp(saved.ec, saved.eo));
            return;
        }
        core.focusEdge(null);
    };

    const run = (fn) => {
        if (disabled) return;
        try {
            ensureFocus();
            fn();
            setState(readState(core));
        } catch (err) {
            // a command on a selection it can't take (an image, say) — nothing to do
        }
    };

    const text = (command, key) => () => core.commandHandler(core.commandMap[key] || null, command);
    const history = (command) => () => core.commandHandler(null, command);
    const list = (kind) => () => {
        const buttons = (core.context.list && core.context.list._list) || [];
        const btn = Array.prototype.find.call(buttons, (b) => b.getAttribute("data-command") === kind);
        if (btn) core.plugins.list.pickup.call(core, noEvent(btn));
    };
    const checklist = () => core.plugins.checklist && core.plugins.checklist.action.call(core);
    const indent = (command) => () => core.commandHandler(core.commandMap[command.toUpperCase()] || null, command);
    const link = () => core.callPlugin("link", () => core.plugins.link.open.call(core), null);
    const format = (value) => {
        setFormatEl(null);
        const buttons = (core.context.formatBlock && core.context.formatBlock._formatList) || [];
        const btn = Array.prototype.find.call(buttons, (b) => String(b.getAttribute("data-value") || "").toLowerCase() === value);
        if (btn) run(() => core.plugins.formatBlock.pickUp.call(core, noEvent(btn)));
    };
    const hideKeyboard = () => {
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    };

    // Buttons act on touchend (a tap) or mousedown (a mouse) and swallow the event, so the
    // editor keeps its focus and selection. A swipe over the bar only scrolls it.
    const onTouchStart = (e) => {
        const t = e.touches[0];
        touch.current = t ? { x: t.clientX, y: t.clientY, moved: false } : null;
    };
    const onTouchMove = (e) => {
        const t = e.touches[0];
        if (touch.current && t && (Math.abs(t.clientX - touch.current.x) > SWIPE_PX || Math.abs(t.clientY - touch.current.y) > SWIPE_PX)) {
            touch.current.moved = true;
        }
    };
    const press = (fn) => ({
        onTouchEnd: (e) => {
            lastTouchAt.current = Date.now();
            const moved = !touch.current || touch.current.moved;
            touch.current = null;
            e.preventDefault(); // no synthesised click or focus change
            if (!moved) fn();
        },
        onMouseDown: (e) => {
            e.preventDefault(); // the editor keeps its focus
            if (Date.now() - lastTouchAt.current < TOUCH_ECHO_MS) return;
            fn();
        },
    });

    const button = (label, icon, fn, { on = false, off = false, className = "" } = {}) => (
        <button
            type="button"
            className={`nv2-fmt-btn ${on ? "on" : ""} ${className}`}
            aria-label={label}
            title={label}
            aria-pressed={on || undefined}
            disabled={disabled || off}
            {...press(() => run(fn))}
        >
            {icon}
        </button>
    );

    const current = FORMATS.find((f) => f.value === state.format) || FORMATS[0];

    return (
        <div
            className="nv2-fmt-bar"
            style={{ top: `${bottom}px` }}
            role="toolbar"
            aria-label="Formatting"
            onTouchStart={onTouchStart}
            onTouchMove={onTouchMove}
        >
            {more && <FormatMorePanel core={core} editor={editor} press={press} run={run} disabled={disabled} />}
            <button
                type="button"
                className={`nv2-fmt-btn ${more ? "on" : ""}`}
                aria-label="More formatting"
                title="More formatting"
                aria-expanded={more}
                disabled={disabled}
                {...press(() => setMore((m) => !m))}
            >
                <PlusLg aria-hidden="true" />
            </button>
            <div className="nv2-fmt-scroll">
                {button("Undo", <ArrowCounterclockwise aria-hidden="true" />, history("undo"))}
                {button("Redo", <ArrowClockwise aria-hidden="true" />, history("redo"))}
                <span className="nv2-fmt-sep" aria-hidden="true" />
                {button("Bold", <TypeBold aria-hidden="true" />, text("bold", "STRONG"), { on: state.bold })}
                {button("Italic", <TypeItalic aria-hidden="true" />, text("italic", "EM"), { on: state.italic })}
                {button("Underline", <TypeUnderline aria-hidden="true" />, text("underline", "U"), { on: state.underline })}
                {button("Strikethrough", <TypeStrikethrough aria-hidden="true" />, text("strike", "DEL"), { on: state.strike })}
                <span className="nv2-fmt-sep" aria-hidden="true" />
                <button
                    type="button"
                    className={`nv2-fmt-btn wide ${state.format && state.format !== "p" ? "on" : ""}`}
                    aria-label={`Text style: ${current.label}`}
                    title="Text style"
                    aria-haspopup="menu"
                    disabled={disabled}
                    {...press(function open() {
                        // the menu takes focus; the caret comes back with the pick (ensureFocus)
                        setFormatEl(document.querySelector(".nv2-fmt-btn.wide"));
                    })}
                >
                    <TypeH1 aria-hidden="true" />
                    <span className="nv2-fmt-label">{current.label}</span>
                </button>
                <span className="nv2-fmt-sep" aria-hidden="true" />
                {button("Checklist", <ListCheck aria-hidden="true" />, checklist, { on: state.checklist })}
                {button("Bulleted list", <ListUl aria-hidden="true" />, list("UL"), { on: state.list === "UL" && !state.checklist })}
                {button("Numbered list", <ListOl aria-hidden="true" />, list("OL"), { on: state.list === "OL" })}
                {button("Indent", <TextIndentLeft aria-hidden="true" />, indent("indent"))}
                {button("Outdent", <TextIndentRight aria-hidden="true" />, indent("outdent"), { off: !state.outdent })}
                <span className="nv2-fmt-sep" aria-hidden="true" />
                {button("Link", <Link45deg aria-hidden="true" />, link)}
                <span className="nv2-fmt-end" aria-hidden="true" />
            </div>
            <button
                type="button"
                className="nv2-fmt-btn nv2-fmt-kb"
                aria-label="Hide keyboard"
                title="Hide keyboard"
                {...press(hideKeyboard)}
            >
                <KeyboardFill aria-hidden="true" />
            </button>

            <Menu
                anchorEl={formatEl}
                open={!!formatEl}
                onClose={() => setFormatEl(null)}
                PaperProps={{ className: "nv2-menu" }}
                anchorOrigin={{ vertical: "top", horizontal: "left" }}
                transformOrigin={{ vertical: "bottom", horizontal: "left" }}
            >
                {FORMATS.map((f) => (
                    <MenuItem key={f.value} selected={f.value === current.value} className={`nv2-fmt-item nv2-fmt-${f.value}`} onClick={() => format(f.value)}>
                        {f.label}
                    </MenuItem>
                ))}
            </Menu>
        </div>
    );
};

export default MobileFormatBar;
