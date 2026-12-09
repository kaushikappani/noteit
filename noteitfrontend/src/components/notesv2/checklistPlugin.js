/*
 * Checklists for the Notes v2 editor: a SunEditor "command" plugin (a toolbar button that runs
 * action()) plus the editing behaviour a checklist needs.
 *
 * Markup — a plain bullet list with a class and a state attribute, so it still reads as a list
 * wherever it isn't styled (the old /notes page, MCP get_note, e-mails):
 *     <ul class="nv2-checklist"><li data-checked="false">Milk</li><li data-checked="true">Eggs</li></ul>
 * The checkbox is drawn by CSS (li::before, NotesV2.css) inside the item's left padding.
 *
 *   - the button turns the selected lines into a checklist (a plain list it touches becomes a
 *     checklist as a whole), and turns checklist items back into ordinary lines;
 *   - clicking / tapping the checkbox area toggles an item — as an edit (undo stack + onChange),
 *     so it autosaves exactly like typing;
 *   - Enter splits an item into a new, unchecked one; Enter on an empty item leaves the list.
 *
 * No imports on purpose: it only uses the SunEditor core it is handed.
 */

export const CHECKLIST_CLASS = "nv2-checklist";
const ATTR = "data-checked";

/**
 * SunEditor cleans HTML when it loads content, on paste and on every getContents (what onChange
 * reports and the page saves): unknown classes and data-* attributes are dropped. Merge these into
 * the editor options so checklists survive a save and reload.
 *  - allowedClassNames is tested against an element's whole class string, so no anchors here.
 *  - attributesWhitelist.li replaces SunEditor's default attribute list for <li>, so it repeats
 *    that list (lib/core.js: defaultAttr + dataAttr, v2.45) and adds data-checked; every other
 *    tag keeps the defaults.
 */
const SE_DEFAULT_ATTRS =
    "contenteditable|colspan|rowspan|target|href|download|rel|src|alt|class|type|controls|origin-size|" +
    "data-format|data-size|data-file-size|data-file-name|data-origin|data-align|data-image-link|data-rotate|data-proportion|data-percentage|data-exp|data-font-size";
export const checklistEditorOptions = {
    allowedClassNames: CHECKLIST_CLASS,
    attributesWhitelist: { li: `${SE_DEFAULT_ATTRS}|${ATTR}` },
};

const ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M7 2.5a.5.5 0 0 1 .5-.5h7a.5.5 0 0 1 .5.5v1a.5.5 0 0 1-.5.5h-7a.5.5 0 0 1-.5-.5v-1zM2 1a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2V3a2 2 0 0 0-2-2H2zm0 8a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-2a2 2 0 0 0-2-2H2zm.854-3.646a.5.5 0 0 1-.708 0l-1-1a.5.5 0 1 1 .708-.708l.646.647 1.646-1.647a.5.5 0 1 1 .708.708l-2 2zm0 8a.5.5 0 0 1-.708 0l-1-1a.5.5 0 0 1 .708-.708l.646.647 1.646-1.647a.5.5 0 0 1 .708.708l-2 2zM7 10.5a.5.5 0 0 1 .5-.5h7a.5.5 0 0 1 .5.5v1a.5.5 0 0 1-.5.5h-7a.5.5 0 0 1-.5-.5v-1zm0-5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 0 1h-5a.5.5 0 0 1-.5-.5zm0 8a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 0 1h-5a.5.5 0 0 1-.5-.5z"/></svg>';

const isChecklist = (el) => !!el && el.nodeType === 1 && el.nodeName === "UL" && el.classList.contains(CHECKLIST_CLASS);
const isItem = (el) => !!el && el.nodeType === 1 && el.nodeName === "LI" && isChecklist(el.parentNode);

/** The checklist item a node sits in (the nearest list item, if it belongs to a checklist). */
const itemOf = (node, root) => {
    for (let n = node; n && n !== root; n = n.parentNode) {
        if (n.nodeName === "LI") return isItem(n) ? n : null;
    }
    return null;
};

/** An item with no text and nothing like an image in it (a nested list doesn't count). */
const isBlankItem = (li) => {
    const copy = li.cloneNode(true);
    copy.querySelectorAll("ul, ol").forEach((l) => l.remove());
    return !copy.textContent.replace(/[\s​﻿]/g, "") && !copy.querySelector("img, video, audio, iframe, hr, table");
};

const createItem = (doc) => {
    const li = doc.createElement("LI");
    li.setAttribute(ATTR, "false");
    return li;
};

const createList = (doc) => {
    const ul = doc.createElement("UL");
    ul.className = CHECKLIST_CLASS;
    return ul;
};

/**
 * Keep the markup consistent after an edit: every item has a state, the state attribute and the
 * class live only where they mean something (SunEditor copies a line's attributes when it turns
 * an item back into a paragraph), no empty checklist is left behind, and checklists that end up
 * side by side (e.g. a converted list right under one) become one.
 */
const normalize = (root) => {
    root.querySelectorAll(`[${ATTR}]`).forEach((el) => {
        if (!isItem(el)) el.removeAttribute(ATTR);
    });
    root.querySelectorAll(`.${CHECKLIST_CLASS}`).forEach((el) => {
        if (el.nodeName !== "UL") {
            el.classList.remove(CHECKLIST_CLASS);
            if (!el.className) el.removeAttribute("class");
        } else if (!el.children.length) {
            el.remove();
        }
    });
    root.querySelectorAll(`ul.${CHECKLIST_CLASS}`).forEach((el) => {
        const prev = el.previousElementSibling;
        if (el.parentNode && isChecklist(prev)) {
            while (el.firstChild) prev.appendChild(el.firstChild);
            el.parentNode.removeChild(el);
        }
    });
    root.querySelectorAll(`ul.${CHECKLIST_CLASS} > li`).forEach((li) => {
        if (li.getAttribute(ATTR) !== "true") li.setAttribute(ATTR, "false");
    });
};

const clampOffset = (node, offset) => Math.min(offset, node.nodeType === 3 ? node.length : node.childNodes.length);

const restoreRange = (core, saved, fallback) => {
    const root = core.context.element.wysiwyg;
    if (saved.sc && saved.ec && root.contains(saved.sc) && root.contains(saved.ec)) {
        core.setRange(saved.sc, clampOffset(saved.sc, saved.so), saved.ec, clampOffset(saved.ec, saved.eo));
    } else if (fallback && root.contains(fallback)) {
        core.setRange(fallback, 0, fallback, 0);
    }
};

/** Selected lines → checklist items. */
const convertToChecklist = (core, lines, saved) => {
    const root = core.context.element.wysiwyg;
    const doc = root.ownerDocument;
    const touched = new Set(); // plain lists already converted
    let first = null;

    lines.forEach((line) => {
        if (!line.parentNode || isItem(line)) return;
        if (line.nodeName === "LI") {
            // An item of an ordinary list: the whole list becomes a checklist (an <ol> turns into a <ul>).
            const list = line.parentNode;
            if (!core.util.isList(list) || touched.has(list)) return;
            let ul = list;
            if (list.nodeName !== "UL") {
                ul = createList(doc);
                while (list.firstChild) ul.appendChild(list.firstChild);
                list.parentNode.replaceChild(ul, list);
            }
            ul.classList.add(CHECKLIST_CLASS);
            touched.add(ul);
            first = first || ul.firstElementChild;
            return;
        }
        // Table cells and <details> hold other lines; only plain lines (p, div, h1–h6, pre) convert.
        if (/^(TD|TH|DETAILS)$/i.test(line.nodeName)) return;

        // Joining a checklist right above also chains consecutive lines into one list, since the
        // previous line has just become one.
        const prev = line.previousElementSibling;
        let list = prev;
        if (!isChecklist(prev)) {
            list = createList(doc);
            line.parentNode.insertBefore(list, line);
        }
        const li = createItem(doc);
        while (line.firstChild) li.appendChild(line.firstChild);
        if (!li.firstChild) li.innerHTML = "<br>";
        list.appendChild(li);
        if (saved.sc === line) saved.sc = li;
        if (saved.ec === line) saved.ec = li;
        line.parentNode.removeChild(line);
        first = first || li;
    });
    return first; // a checklist right below joins in normalize()
};

/** Checklist items → ordinary lines, using SunEditor's own list detaching (splits a list as needed). */
const convertToLines = (core, items) => {
    const byList = new Map();
    items.forEach((li) => {
        const list = li.parentNode;
        if (!byList.has(list)) byList.set(list, []);
        byList.get(list).push(li);
    });
    let first = null;
    byList.forEach((lis, list) => {
        const edge = core.detachRangeFormatElement(list, lis, null, false, true);
        first = first || (edge && edge.sc) || null;
    });
    return first;
};

/** Enter inside a checklist item: a new unchecked item after it, or out of the list when it's empty. */
const handleEnter = (core, li) => {
    const root = core.context.element.wysiwyg;
    const doc = root.ownerDocument;
    const list = li.parentNode;
    const range = core.getRange();
    if (!range.collapsed) range.deleteContents();
    const sub = Array.prototype.find.call(li.childNodes, (n) => n.nodeName === "UL" || n.nodeName === "OL");

    // (An empty item that holds sub-items stays: leaving the list would take them with it.)
    if (isBlankItem(li) && !sub) {
        const rest = [];
        for (let n = li.nextSibling; n; n = n.nextSibling) rest.push(n);
        const nested = list.parentNode && list.parentNode.nodeName === "LI" ? list.parentNode : null;
        // A nested checklist: out one level, as an item of the outer list. Otherwise a paragraph.
        const line = nested
            ? isChecklist(nested.parentNode)
                ? createItem(doc)
                : doc.createElement("LI")
            : doc.createElement(core.options.defaultTag || "P");
        line.innerHTML = "<br>";
        const anchor = nested || list;
        anchor.parentNode.insertBefore(line, anchor.nextSibling);
        if (rest.length) {
            const tail = list.cloneNode(false);
            rest.forEach((n) => tail.appendChild(n));
            if (nested) line.appendChild(tail);
            else line.parentNode.insertBefore(tail, line.nextSibling);
        }
        li.parentNode.removeChild(li);
        if (!list.children.length) list.parentNode.removeChild(list);
        core.setRange(line, 0, line, 0);
        return;
    }

    // At the very start of an item: a new empty item above it; the item keeps its text and state.
    const head = doc.createRange();
    head.setStart(li, 0);
    head.setEnd(range.startContainer, range.startOffset);
    const before = createItem(doc);
    before.appendChild(head.cloneContents());
    if (isBlankItem(before)) {
        before.innerHTML = "<br>";
        list.insertBefore(before, li);
        core.setRange(range.startContainer, range.startOffset, range.startContainer, range.startOffset);
        return;
    }

    // Split at the caret; a nested list stays with the item it belongs to.
    const tail = doc.createRange();
    tail.setStart(range.startContainer, range.startOffset);
    if (sub) tail.setEndBefore(sub);
    else tail.setEnd(li, li.childNodes.length);
    const moved = tail.collapsed ? null : tail.extractContents();

    const next = createItem(doc);
    if (moved) next.appendChild(moved);
    if (isBlankItem(next)) next.innerHTML = "<br>";
    if (isBlankItem(li)) li.insertBefore(doc.createElement("BR"), sub || null);
    list.insertBefore(next, li.nextSibling);
    core.setRange(next, 0, next, 0);
};

const toggleItem = (core, li) => {
    li.setAttribute(ATTR, li.getAttribute(ATTR) === "true" ? "false" : "true");
    core.history.push(false); // an edit like any other: undo-able, and onChange → autosave
};

/**
 * The checklist item whose checkbox is at (x, y): the item's left padding (right, in RTL) on its
 * first line, a few pixels more around it so a finger doesn't have to be exact.
 */
const checkboxAt = (core, target, x, y) => {
    if (core.isReadOnly || core.isDisabled || !target || target.nodeType !== 1) return null;
    const li = target.closest("li");
    if (!isItem(li) || !core.context.element.wysiwyg.contains(li)) return null;
    const win = li.ownerDocument.defaultView;
    const style = win.getComputedStyle(li);
    const rect = li.getBoundingClientRect();
    const rtl = style.direction === "rtl";
    const pad = parseFloat(rtl ? style.paddingRight : style.paddingLeft) || 0;
    const line = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 16) * 1.6;
    const inX = rtl ? x >= rect.right - pad - 4 && x <= rect.right + 8 : x >= rect.left - 8 && x <= rect.left + pad + 4;
    const inY = y >= rect.top - 6 && y <= rect.top + Math.max(line, 32) + 6;
    return inX && inY ? li : null;
};

/**
 * Listeners on the editable area. Registered from add(), which SunEditor runs before it binds its
 * own handlers to the same element, so these run first and can stop SunEditor from also handling
 * the event (stopImmediatePropagation).
 */
const bindEvents = (core) => {
    const root = core.context.element.wysiwyg;
    if (root.__nv2Checklist) return; // add() again after a setOptions() reload
    root.__nv2Checklist = true;
    let touch = null;

    // Mouse: keep the caret where it is when a checkbox is clicked; toggle on click.
    root.addEventListener("mousedown", (e) => {
        if (e.button === 0 && checkboxAt(core, e.target, e.clientX, e.clientY)) e.preventDefault();
    });
    root.addEventListener("click", (e) => {
        const li = checkboxAt(core, e.target, e.clientX, e.clientY);
        if (!li) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleItem(core, li);
    });

    // Touch: toggle on the tap itself and cancel the click that would follow, so ticking an item
    // doesn't move the caret or pop up the keyboard. A drag (scrolling the note) doesn't count.
    root.addEventListener(
        "touchstart",
        (e) => {
            const t = e.touches[0];
            const li = e.touches.length === 1 ? checkboxAt(core, e.target, t.clientX, t.clientY) : null;
            touch = li ? { li, x: t.clientX, y: t.clientY } : null;
        },
        { passive: true }
    );
    root.addEventListener(
        "touchmove",
        (e) => {
            const t = e.touches[0];
            if (touch && (Math.abs(t.clientX - touch.x) > 10 || Math.abs(t.clientY - touch.y) > 10)) touch = null;
        },
        { passive: true }
    );
    root.addEventListener("touchcancel", () => {
        touch = null;
    });
    root.addEventListener("touchend", (e) => {
        if (!touch) return;
        const { li } = touch;
        touch = null;
        if (!root.contains(li) || core.isReadOnly) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleItem(core, li);
    });

    const enterIn = () => {
        const range = core.getRange();
        const li = itemOf(range.startContainer, root);
        return li && li === itemOf(range.endContainer, root) ? li : null;
    };
    root.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || core.isReadOnly) return;
        const li = enterIn();
        if (!li) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        handleEnter(core, li);
        normalize(root);
        core.history.push(false);
    });
    // Phone keyboards may skip a usable keydown for Enter (keyCode 229 while composing): the
    // browser's own new line would copy the item's checked state, so take that over too.
    root.addEventListener("beforeinput", (e) => {
        if (e.inputType !== "insertParagraph" || core.isReadOnly) return;
        const li = enterIn();
        if (!li) return;
        e.preventDefault();
        handleEnter(core, li);
        normalize(root);
        core.history.push(false);
    });
};

const checklistPlugin = {
    name: "checklist",
    display: "command",
    title: "Checklist",
    buttonClass: "",
    innerHTML: ICON,

    add(core, targetElement) {
        core.context.checklist = { targetButton: targetElement };
        bindEvents(core);
    },

    /** Highlights the button while the caret is in a checklist (called by SunEditor, this = core). */
    active(element) {
        const button = this.context.checklist.targetButton;
        if (!element) {
            this.util.removeClass(button, "active");
        } else if (isChecklist(element)) {
            this.util.addClass(button, "active");
            return true;
        }
        return false;
    },

    /** The toolbar button (this = core). */
    action() {
        const core = this;
        const root = core.context.element.wysiwyg;
        let range = core.getRange();
        let lines = core.getSelectedElements();
        if (!lines.length) {
            range = core.getRange_addLine(range, null);
            lines = core.getSelectedElements();
            if (!lines.length) return;
        }
        const saved = { sc: range.startContainer, so: range.startOffset, ec: range.endContainer, eo: range.endOffset };
        const first = lines.every(isItem) ? convertToLines(core, lines) : convertToChecklist(core, lines, saved);
        normalize(root);
        restoreRange(core, saved, first);
        core.history.push(false);
    },
};

export default checklistPlugin;
