import React from "react";
import { CalendarEvent, Hr, Quote, SlashCircle, Table, TextCenter, TextLeft, TextRight } from "react-bootstrap-icons";

/* The formatting bar's second level on phones: colours, alignment and things to insert. */

const TEXT_COLORS = [["Red", "#ff7b72"], ["Orange", "#ffa657"], ["Yellow", "#f2cc60"], ["Green", "#74cc6d"], ["Blue", "#6cb6ff"], ["Purple", "#c297ff"]];
const HIGHLIGHTS = [["Red", "rgba(248, 81, 73, 0.4)"], ["Orange", "rgba(255, 153, 0, 0.4)"], ["Yellow", "rgba(242, 204, 96, 0.4)"], ["Green", "rgba(63, 185, 80, 0.4)"], ["Blue", "rgba(56, 139, 253, 0.4)"], ["Purple", "rgba(163, 113, 247, 0.4)"]];
const TABLE_SIZE = [2, 3]; // columns, rows: what fits a phone without scrolling sideways

/** `press` makes a button act without taking the caret; `run` performs a command on the note. */
const FormatMorePanel = ({ core, editor, press, run, disabled }) => {
    const plugin = (name, fn) => () => run(() => core.callPlugin(name, fn, null));
    const color = (name, value) =>
        plugin(name, () => (value ? core.plugins[name].applyColor.call(core, value) : core.plugins[name].remove.call(core)));
    const align = (value) =>
        plugin("align", () => {
            const list = core.context.align._alignList || [];
            const target = Array.prototype.find.call(list, (b) => b.getAttribute("data-value") === value);
            if (target) core.plugins.align.pickup.call(core, { target, preventDefault() {}, stopPropagation() {} });
        });
    /** A line to write on after `el`, when it is the last thing there: a phone has no other way past it. */
    const lineAfter = (el) => {
        if (!el || !el.parentNode || el.nextElementSibling) return null;
        const line = core.util.createElement("P");
        line.innerHTML = "<br>";
        el.parentNode.insertBefore(line, null);
        core.history.push(false);
        return line;
    };
    const table = plugin("table", () => {
        core.context.table._tableXY = [...TABLE_SIZE];
        core.plugins.table.appendTable.call(core);
        lineAfter(core.util.getParentElement(core.getSelectionNode(), "TABLE")); // the caret stays in the first cell
    });
    const divider = plugin("horizontalRule", () => {
        const hr = document.createElement("hr");
        hr.className = "__se__solid";
        const added = core.plugins.horizontalRule.appendHr.call(core, hr);
        // Splitting a line returns its second half, with the caret already there.
        if (!added || added.nodeName !== "HR") return;
        const next = lineAfter(added) || added.nextElementSibling;
        core.setRange(next, 0, next, 0);
    });
    const quote = plugin("blockquote", () => {
        const { startContainer, startOffset, endContainer, endOffset } = core.getRange();
        core.plugins.blockquote.action.call(core);
        // SunEditor leaves the caret at the start of the line; the text itself is only moved, so go back.
        const root = core.context.element.wysiwyg;
        if (root.contains(startContainer) && root.contains(endContainer)) core.setRange(startContainer, startOffset, endContainer, endOffset);
    });
    const today = () => run(() => editor.insertHTML(new Date().toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }), true, true));

    const button = (label, icon, fn) => (
        <button key={label} type="button" className="nv2-fmt-tile" disabled={disabled} {...press(fn)}>
            {icon}
            <span>{label}</span>
        </button>
    );
    const swatches = (title, name, colors) => (
        <div className="nv2-fmt-row" role="group" aria-label={title}>
            <span className="nv2-fmt-row-label" aria-hidden="true">{title}</span>
            <button type="button" className="nv2-fmt-swatch" aria-label={`${title}: none`} disabled={disabled} {...press(color(name, null))}><SlashCircle aria-hidden="true" /></button>
            {colors.map(([label, value]) => (
                <button key={label} type="button" className="nv2-fmt-swatch" aria-label={`${title}: ${label}`} disabled={disabled} {...press(color(name, value))}>
                    <span style={{ background: value }} aria-hidden="true" />
                </button>
            ))}
        </div>
    );

    return (
        <div className="nv2-fmt-more">
            {swatches("Text", "fontColor", TEXT_COLORS)}
            {swatches("Highlight", "hiliteColor", HIGHLIGHTS)}
            <div className="nv2-fmt-tiles">
                {button("Left", <TextLeft aria-hidden="true" />, align("left"))}
                {button("Centre", <TextCenter aria-hidden="true" />, align("center"))}
                {button("Right", <TextRight aria-hidden="true" />, align("right"))}
                {button("Quote", <Quote aria-hidden="true" />, quote)}
                {button("Table", <Table aria-hidden="true" />, table)}
                {button("Divider", <Hr aria-hidden="true" />, divider)}
                {button("Date", <CalendarEvent aria-hidden="true" />, today)}
            </div>
        </div>
    );
};

export default FormatMorePanel;
