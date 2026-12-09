import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PlusLg, Tag, XLg } from "react-bootstrap-icons";
import { MAX_LABELS, MAX_LABEL_LENGTH, cleanLabel, sameLabel } from "./noteUtils";

let instances = 0;

/**
 * The open note's labels: chips with a remove button, and "Add label", which opens a text field
 * with suggestions from the labels already in use (a combobox: arrows move through them, Enter
 * or a comma adds, Escape closes; tapping a suggestion adds it). Typed text that matches an
 * existing label in another case takes that label's spelling, so "work" and "Work" stay one.
 * Every change goes straight to onChange(labels) — the page saves it.
 */
const LabelEditor = ({ labels = [], suggestions = [], onChange, readOnly = false, disabled = false }) => {
    const [editing, setEditing] = useState(false);
    const [text, setText] = useState("");
    const [active, setActive] = useState(-1);
    const rootRef = useRef(null);
    const inputRef = useRef(null);
    const addRef = useRef(null);
    const refocusAdd = useRef(false);
    const idRef = useRef(null);
    if (!idRef.current) idRef.current = `nv2-labels-${++instances}`;
    const listId = `${idRef.current}-options`;

    const full = labels.length >= MAX_LABELS;
    const typed = cleanLabel(text);

    const options = useMemo(() => {
        const q = typed.toLowerCase();
        const unused = suggestions.filter((s) => !labels.some((l) => sameLabel(l, s)));
        const hits = q
            ? unused
                  .filter((s) => s.toLowerCase().includes(q))
                  .sort((a, b) => Number(!a.toLowerCase().startsWith(q)) - Number(!b.toLowerCase().startsWith(q)))
                  .slice(0, 6)
            : unused.slice(0, 8);
        const list = hits.map((label) => ({ label, isNew: false }));
        if (typed && !suggestions.some((s) => sameLabel(s, typed)) && !labels.some((l) => sameLabel(l, typed))) {
            list.push({ label: typed, isNew: true });
        }
        return list;
    }, [typed, suggestions, labels]);

    useEffect(() => {
        setActive((a) => (a >= options.length ? options.length - 1 : a));
    }, [options.length]);

    // A layout effect so the field is focused inside the tap that opened it (iOS only raises the
    // keyboard for a focus that happens during the user's gesture).
    useLayoutEffect(() => {
        if (editing && inputRef.current) inputRef.current.focus();
        if (!editing && refocusAdd.current && addRef.current) addRef.current.focus();
        refocusAdd.current = false;
    }, [editing]);

    /** Add several typed labels at once (a pasted "a, b, c"), in one change. */
    const addLabels = (raws) => {
        const next = [...labels];
        raws.map(cleanLabel).forEach((label) => {
            if (!label || next.length >= MAX_LABELS || next.some((l) => sameLabel(l, label))) return;
            next.push(suggestions.find((s) => sameLabel(s, label)) || label);
        });
        if (next.length !== labels.length) onChange(next);
        setText("");
        setActive(-1);
        if (next.length >= MAX_LABELS) {
            refocusAdd.current = false;
            setEditing(false);
        }
    };

    const close = (focusAdd) => {
        refocusAdd.current = focusAdd;
        setEditing(false);
        setText("");
        setActive(-1);
    };

    const remove = (label, index) => {
        onChange(labels.filter((l) => l !== label));
        // Keep the keyboard focus nearby: the next chip's remove button, or "Add label".
        requestAnimationFrame(() => {
            const root = rootRef.current;
            if (!root) return;
            const buttons = root.querySelectorAll(".nv2-label-x");
            const next = buttons[Math.min(index, buttons.length - 1)] || addRef.current;
            if (next) next.focus();
        });
    };

    const onKeyDown = (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            if (active >= 0 && options[active]) addLabels([options[active].label]);
            else if (typed) addLabels([typed]);
            else close(true);
        } else if (e.key === ",") {
            e.preventDefault();
            if (typed) addLabels([typed]);
        } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation(); // a sheet or the page shouldn't also react
            close(true);
        } else if (e.key === "ArrowDown" && options.length) {
            e.preventDefault();
            setActive((a) => (a + 1) % options.length);
        } else if (e.key === "ArrowUp" && options.length) {
            e.preventDefault();
            setActive((a) => (a <= 0 ? options.length - 1 : a - 1));
        }
    };

    const onTextChange = (e) => {
        const value = e.target.value;
        // Phone keyboards don't always report the comma key: split on it here too.
        if (value.includes(",")) {
            const parts = value.split(",");
            const rest = parts.pop();
            addLabels(parts);
            setText(rest);
            return;
        }
        setText(value);
        setActive(-1);
    };

    if (readOnly && !labels.length) return null;

    return (
        <div className="nv2-labels" ref={rootRef}>
            <ul className="nv2-label-chips" aria-label="Labels">
                {labels.map((label, i) => (
                    <li key={label.toLowerCase()} className={`nv2-label-chip ${readOnly ? "static" : ""}`}>
                        <Tag aria-hidden="true" className="nv2-label-chip-icon" />
                        <span className="nv2-label-text" title={label}>
                            {label}
                        </span>
                        {!readOnly && (
                            <button
                                type="button"
                                className="nv2-label-x"
                                aria-label={`Remove label ${label}`}
                                title="Remove label"
                                disabled={disabled}
                                onClick={() => remove(label, i)}
                            >
                                <XLg aria-hidden="true" />
                            </button>
                        )}
                    </li>
                ))}
                {!readOnly && !editing && !full && (
                    <li>
                        <button
                            ref={addRef}
                            type="button"
                            className="nv2-label-add"
                            disabled={disabled}
                            onClick={() => setEditing(true)}
                            aria-label="Add label"
                        >
                            <PlusLg aria-hidden="true" />
                            {labels.length ? "Label" : "Add label"}
                        </button>
                    </li>
                )}
                {!readOnly && full && <li className="nv2-label-full">{MAX_LABELS} labels max</li>}
            </ul>

            {editing && (
                <div className="nv2-label-entry">
                    <input
                        ref={inputRef}
                        type="text"
                        className="nv2-label-input"
                        role="combobox"
                        aria-label="New label"
                        aria-autocomplete="list"
                        aria-expanded={options.length > 0}
                        aria-controls={listId}
                        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
                        placeholder="Label name"
                        maxLength={MAX_LABEL_LENGTH}
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
                        enterKeyHint="done"
                        value={text}
                        onChange={onTextChange}
                        onKeyDown={onKeyDown}
                        onBlur={() => {
                            if (typed) addLabels([typed]); // what's typed counts, as in a mail "To" field
                            close(false);
                        }}
                    />
                    {options.length > 0 && (
                        <ul id={listId} role="listbox" className="nv2-label-options" aria-label="Label suggestions">
                            {options.map((o, i) => (
                                <li
                                    key={`${o.isNew ? "new:" : ""}${o.label.toLowerCase()}`}
                                    id={`${listId}-${i}`}
                                    role="option"
                                    aria-selected={i === active}
                                    className={`nv2-label-option ${i === active ? "active" : ""} ${o.isNew ? "new" : ""}`}
                                    // keep the focus (and the phone keyboard) in the field
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => addLabels([o.label])}
                                >
                                    {o.isNew ? <PlusLg aria-hidden="true" /> : <Tag aria-hidden="true" />}
                                    <span className="nv2-label-text">{o.isNew ? `Create “${o.label}”` : o.label}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </div>
    );
};

export default LabelEditor;
