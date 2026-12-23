import React, { useEffect, useState } from "react";
import Sheet from "../notesv2/Sheet";
import { addEntry, editEntry } from "../agents/agentsApi";
import { useBusy } from "../agents/hubUi";
import { errorMessage } from "../notesv2/noteUtils";
import { localToday } from "./appUtils";

/** One field's control. Keyboards match the value: a number pad for numbers, the phone's date picker for dates. */
export const FieldInput = ({ field, value, onChange, disabled = false }) => {
    const id = `hub-f-${field.key}`;
    const label = <label htmlFor={id}>{field.label}{field.required ? " *" : ""}</label>;
    const common = { id, disabled, className: "hub-input", value: value === undefined || value === null ? "" : value, onChange: (e) => onChange(e.target.value) };
    if (field.type === "checkbox" || field.type === "rating") {
        const choices = field.type === "rating" ? [1, 2, 3, 4, 5].map((n) => [n, `${n}`]) : [[true, "Yes"], [false, "No"]];
        return (
            <div className="hub-field">
                <p className="hub-label" id={id}>{field.label}{field.required ? " *" : ""}</p>
                <div className={`hub-chips ${field.type}`} role="group" aria-labelledby={id}>
                    {choices.map(([v, text]) => (
                        <button key={text} type="button" disabled={disabled} className="hub-chip" aria-pressed={value === v} onClick={() => onChange(value === v ? "" : v)}>
                            {field.type === "rating" ? `${text} ★` : text}
                        </button>
                    ))}
                </div>
            </div>
        );
    }
    let control;
    if (field.type === "number") {
        control = (
            <div className="hub-unit">
                <input {...common} type="text" inputMode="decimal" autoComplete="off" />
                {field.unit && <span aria-hidden="true">{field.unit}</span>}
            </div>
        );
    } else if (field.type === "date") control = <input {...common} type="date" />;
    else if (field.type === "longtext") control = <textarea {...common} rows={3} maxLength={4000} />;
    else if (field.type === "select") {
        const options = value && !field.options.includes(value) ? [value, ...field.options] : field.options;
        if (options.length <= 5) {
            return (
                <div className="hub-field">
                    <p className="hub-label" id={id}>{field.label}{field.required ? " *" : ""}</p>
                    <div className="hub-chips" role="group" aria-labelledby={id}>
                        {options.map((o) => <button key={o} type="button" disabled={disabled} className="hub-chip" aria-pressed={value === o} onClick={() => onChange(value === o ? "" : o)}>{o}</button>)}
                    </div>
                </div>
            );
        }
        control = <select {...common}><option value="">Choose…</option>{options.map((o) => <option key={o} value={o}>{o}</option>)}</select>;
    } else control = <input {...common} type="text" maxLength={300} autoComplete="off" />;
    return <div className="hub-field">{label}{control}</div>;
};

/** Add an entry with `form`, or edit `entry`. */
const EntrySheet = ({ open, appId, form, entry = null, onClose, onSaved, onDelete }) => {
    const [values, setValues] = useState({});
    const [date, setDate] = useState(localToday());
    const [error, setError] = useState(null);
    const [busy, run] = useBusy();

    useEffect(() => {
        if (!open) return;
        setValues(entry ? { ...entry.values } : {});
        setDate(entry ? entry.date : localToday());
        setError(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    if (!form) return null;

    const save = (e) => {
        e.preventDefault();
        const out = {};
        for (const f of form.fields) {
            const v = values[f.key];
            if (v === undefined || v === "" || v === null) {
                if (f.required) return setError(`${f.label} is needed.`);
                if (entry) out[f.key] = null; // cleared
            } else if (f.type === "number") {
                // "1,200" from an Indian or English keyboard is twelve hundred
                const n = Number(String(v).replace(/,/g, ""));
                if (!Number.isFinite(n)) return setError(`${f.label} must be a number.`);
                out[f.key] = n;
            } else out[f.key] = v;
        }
        if (!Object.values(out).some((v) => v !== null)) return setError("Fill in at least one field.");
        return run(async () => {
            try {
                if (entry) await editEntry(appId, entry._id, { values: out, date });
                else await addEntry(appId, { form: form.key, values: out, date });
                onSaved();
            } catch (err) {
                setError(errorMessage(err, "Couldn't save this."));
            }
        });
    };

    return (
        <Sheet
            open={open}
            onClose={onClose}
            busy={busy}
            title={entry ? `Edit ${form.label.toLowerCase()}` : form.label}
            subtitle={entry && entry.agent ? `Added by ${entry.agent}` : undefined}
            footer={
                <>
                    {entry ? (
                        <button type="button" className="nv2-sheet-btn danger" onClick={() => onDelete(entry)} disabled={busy}>Delete</button>
                    ) : (
                        <button type="button" className="nv2-sheet-btn" onClick={onClose} disabled={busy}>Cancel</button>
                    )}
                    <button type="submit" form="hub-entry" className="nv2-sheet-btn primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
                </>
            }
        >
            <form id="hub-entry" className="hub-in-sheet" onSubmit={save} noValidate>
                {form.fields.map((f) => <FieldInput key={f.key} field={f} value={values[f.key]} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />)}
                <div className="hub-field">
                    <label htmlFor="hub-entry-date">Day</label>
                    <input id="hub-entry-date" type="date" className="hub-input" value={date} required onChange={(e) => setDate(e.target.value || localToday())} />
                </div>
                {error && <p className="hub-field-error" role="alert">{error}</p>}
            </form>
        </Sheet>
    );
};

export default EntrySheet;
