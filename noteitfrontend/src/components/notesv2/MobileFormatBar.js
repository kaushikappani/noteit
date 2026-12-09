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
    TextIndentLeft,
    TextIndentRight,
    TypeBold,
    TypeH1,
    TypeItalic,
    TypeStrikethrough,
    TypeUnderline,
} from "react-bootstrap-icons";
import useKeyboardInset from "../../hooks/useKeyboardInset";

/*
 * The phone formatting bar for the Notes v2 editor: one scrolling row of thumb-sized buttons
 * docked at the bottom of the screen, above the on-screen keyboard. SunEditor's own toolbar
 * (two rows of small buttons under the title) is hidden on phones (NotesV2.css).
 *
 * It drives the editor through the SunEditor instance it is handed (`editor.core`): text styles
 * and undo/redo through commandHandler, lists and block formats through the plugins' own pick
 * handlers (with their hidden toolbar buttons as the target, so the plugins run exactly as if
 * tapped), the checklist through its plugin, links through the link dialog. The active state
 * mirrors what SunEditor keeps on its hidden toolbar buttons.
 */

const FORMATS = [
    { value: "p", label: "Body" },
    { value: "h1", label: "Title" },
    { value: "h2", label: "Heading" },
    { value: "h3", label: "Subheading" },
];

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

const MobileFormatBar = ({ editor, disabled = false }) => {
    const [state, setState] = useState({});
    const [formatEl, setFormatEl] = useState(null);
    const vars = useKeyboardInset(true);
    const raf = useRef(0);

    const core = editor && editor.core;

    // Follow the caret: SunEditor updates its (hidden) buttons on every selection change.
    useEffect(() => {
        if (!core) return undefined;
        const update = () => {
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
        const root = core.context.element.wysiwyg;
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

    // Buttons are pressed with the editor keeping focus (onMouseDown preventDefault), so the
    // selection the command applies to is the user's, not the button.
    const run = (fn) => (e) => {
        e.preventDefault();
        if (disabled) return;
        try {
            core.focus();
            fn();
            setState(readState(core));
        } catch (err) {
            // a command on a selection it can't take (an image, say) — nothing to do
        }
    };

    const text = (command, key) => run(() => core.commandHandler(core.commandMap[key] || null, command));
    const history = (command) => run(() => core.commandHandler(null, command));
    const list = (kind) =>
        run(() => {
            const buttons = (core.context.list && core.context.list._list) || [];
            const btn = Array.prototype.find.call(buttons, (b) => b.getAttribute("data-command") === kind);
            if (btn) core.plugins.list.pickup.call(core, noEvent(btn));
        });
    const checklist = run(() => core.plugins.checklist && core.plugins.checklist.action.call(core));
    const indent = (command) => run(() => core.commandHandler(core.commandMap[command.toUpperCase()] || null, command));
    const link = run(() => core.callPlugin("link", () => core.plugins.link.open.call(core), null));
    const format = (value) => {
        setFormatEl(null);
        const buttons = (core.context.formatBlock && core.context.formatBlock._formatList) || [];
        const btn = Array.prototype.find.call(buttons, (b) => String(b.getAttribute("data-value") || "").toLowerCase() === value);
        if (!btn) return;
        try {
            core.focus();
            core.plugins.formatBlock.pickUp.call(core, noEvent(btn));
            setState(readState(core));
        } catch (err) {
            // nothing selected that can change format
        }
    };
    const hideKeyboard = (e) => {
        e.preventDefault();
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    };

    const button = (label, icon, onDown, { on = false, off = false } = {}) => (
        <button
            type="button"
            className={`nv2-fmt-btn ${on ? "on" : ""}`}
            aria-label={label}
            title={label}
            aria-pressed={on || undefined}
            disabled={disabled || off}
            onMouseDown={onDown}
            onTouchEnd={(e) => {
                // Touch: act on the tap itself; the click that follows would move the caret.
                onDown(e);
            }}
        >
            {icon}
        </button>
    );

    const current = FORMATS.find((f) => f.value === state.format) || FORMATS[0];

    return (
        <div className="nv2-fmt-bar" style={vars} role="toolbar" aria-label="Formatting">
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
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => setFormatEl(e.currentTarget)}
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
            </div>
            <button type="button" className="nv2-fmt-btn nv2-fmt-kb" aria-label="Hide keyboard" title="Hide keyboard" onMouseDown={hideKeyboard} onTouchEnd={hideKeyboard}>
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
