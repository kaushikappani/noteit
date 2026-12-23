import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
    ArrowClockwise,
    ArrowCounterclockwise,
    Fonts,
    Link45deg,
    ListCheck,
    ListOl,
    ListUl,
    PlusLg,
    TextIndentLeft,
    TextIndentRight,
    TypeBold,
    TypeItalic,
    TypeStrikethrough,
    TypeUnderline,
} from "react-bootstrap-icons";
import FormatMorePanel from "./FormatMorePanel";

/*
 * The phone formatting bar for the Notes v2 editor: one scrolling row of thumb-sized buttons at
 * the bottom of the note's screen, which ends at the keyboard (hooks/useNoteScreen.js). It shows
 * only while the note's text is being typed in; undo and redo go to the app bar at the top.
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
 *    editor has lost focus anyway (the link dialog, say) the last caret position the bar saw is
 *    restored before the command runs — SunEditor's own fallback is the start of the note, which
 *    is where the caret was jumping to;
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

/** `visible`: the text is being typed in. `historySlot`: where in the app bar undo and redo go. */
const MobileFormatBar = ({ editor, disabled = false, visible = true, historySlot = null }) => {
    const [state, setState] = useState({});
    const [panel, setPanel] = useState(null); // the row above the bar: null | "style" | "more"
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

    useEffect(() => {
        if (!visible) setPanel(null);
    }, [visible]);

    if (!core || !visible) return null;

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
    const link = () =>
        core.callPlugin(
            "link",
            () => {
                core.plugins.link.open.call(core);
                // The keyboard for web addresses, and no capital first letter.
                core.context.element.topArea.querySelectorAll(".se-dialog .se-input-url").forEach((el) => {
                    el.setAttribute("inputmode", "url");
                    el.setAttribute("autocapitalize", "off");
                    el.setAttribute("autocorrect", "off");
                });
            },
            null
        );
    const format = (value) => {
        const buttons = (core.context.formatBlock && core.context.formatBlock._formatList) || [];
        const btn = Array.prototype.find.call(buttons, (b) => String(b.getAttribute("data-value") || "").toLowerCase() === value);
        if (btn) run(() => core.plugins.formatBlock.pickUp.call(core, noEvent(btn)));
    };
    const toggle = (name) => setPanel((p) => (p === name ? null : name));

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

    const panelButton = (name, label, icon, on) => (
        <button
            type="button"
            className={`nv2-fmt-btn ${on || panel === name ? "on" : ""}`}
            aria-label={label}
            title={label}
            aria-expanded={panel === name}
            disabled={disabled}
            {...press(() => toggle(name))}
        >
            {icon}
        </button>
    );

    return (
        <div className="nv2-fmt" onTouchStart={onTouchStart} onTouchMove={onTouchMove}>
            {historySlot &&
                createPortal(
                    <>
                        {button("Undo", <ArrowCounterclockwise aria-hidden="true" />, history("undo"))}
                        {button("Redo", <ArrowClockwise aria-hidden="true" />, history("redo"))}
                    </>,
                    historySlot
                )}
            {panel === "more" && <FormatMorePanel core={core} editor={editor} press={press} run={run} disabled={disabled} />}
            {panel === "style" && (
                <div className="nv2-fmt-styles" role="group" aria-label="Text style">
                    {FORMATS.map((f) => (
                        <button
                            key={f.value}
                            type="button"
                            className={`nv2-fmt-style nv2-fmt-${f.value} ${f.value === current.value ? "on" : ""}`}
                            aria-pressed={f.value === current.value}
                            disabled={disabled}
                            {...press(() => format(f.value))}
                        >
                            {f.label}
                        </button>
                    ))}
                </div>
            )}
            <div className="nv2-fmt-bar" role="toolbar" aria-label="Formatting">
                {panelButton("more", "More formatting", <PlusLg aria-hidden="true" />)}
                <div className="nv2-fmt-scroll">
                    {panelButton("style", `Text style: ${current.label}`, <Fonts aria-hidden="true" />, current.value !== "p")}
                    {button("Checklist", <ListCheck aria-hidden="true" />, checklist, { on: state.checklist })}
                    {button("Bulleted list", <ListUl aria-hidden="true" />, list("UL"), { on: state.list === "UL" && !state.checklist })}
                    <span className="nv2-fmt-sep" aria-hidden="true" />
                    {button("Bold", <TypeBold aria-hidden="true" />, text("bold", "STRONG"), { on: state.bold })}
                    {button("Italic", <TypeItalic aria-hidden="true" />, text("italic", "EM"), { on: state.italic })}
                    {button("Underline", <TypeUnderline aria-hidden="true" />, text("underline", "U"), { on: state.underline })}
                    {button("Strikethrough", <TypeStrikethrough aria-hidden="true" />, text("strike", "DEL"), { on: state.strike })}
                    <span className="nv2-fmt-sep" aria-hidden="true" />
                    {button("Numbered list", <ListOl aria-hidden="true" />, list("OL"), { on: state.list === "OL" })}
                    {button("Indent", <TextIndentLeft aria-hidden="true" />, indent("indent"))}
                    {button("Outdent", <TextIndentRight aria-hidden="true" />, indent("outdent"), { off: !state.outdent })}
                    {button("Link", <Link45deg aria-hidden="true" />, link)}
                    <span className="nv2-fmt-end" aria-hidden="true" />
                </div>
            </div>
        </div>
    );
};

export default MobileFormatBar;
