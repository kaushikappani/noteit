import React, { useEffect, useState } from "react";
import { ArrowUp, Plus, Trash } from "react-bootstrap-icons";
import Sheet from "../notesv2/Sheet";
import { createApp, updateApp } from "../agents/agentsApi";
import { Switch, useBusy } from "../agents/hubUi";
import { errorMessage } from "../notesv2/noteUtils";
import { FIELD_TYPES, OPS, PERIODS, isNumeric, newKey } from "./appUtils";

const ICONS = ["🧩", "🚗", "🏋️", "🩺", "📚", "💧", "🌱", "🐶", "✈️", "🎬", "💊", "🏠", "💡", "🎯", "🧾", "🍳"];
const copy = (v) => JSON.parse(JSON.stringify(v));
const Select = ({ label, value, onChange, children }) => (
    <div className="hub-field">
        <label>{label}<select className="hub-input" style={{ marginTop: 6 }} value={value || ""} onChange={(e) => onChange(e.target.value)}>{children}</select></label>
    </div>
);

/** Which form, what to work out, and on which field: the same three choices for a total and the chart. */
const Measure = ({ spec, value, onChange, ops }) => {
    const form = spec.forms.find((f) => f.key === value.form) || spec.forms[0];
    const fields = value.op === "latest" && ops.includes("ratio") ? form.fields : form.fields.filter(isNumeric);
    const usable = ops.filter((op) => op === "count" || (op === "latest" && ops.includes("ratio")) || form.fields.some(isNumeric));
    // Keep the choices valid as others change: a field that no longer fits falls back to the first that does.
    const update = (patch) => {
        const next = { ...value, ...patch };
        const f = spec.forms.find((x) => x.key === next.form) || spec.forms[0];
        const fits = next.op === "latest" && ops.includes("ratio") ? f.fields : f.fields.filter(isNumeric);
        if (next.op !== "count" && !fits.length) next.op = "count";
        const pick = (key) => (fits.some((x) => x.key === key) ? key : fits[0] && fits[0].key);
        next.field = next.op === "count" ? undefined : pick(next.field);
        next.per = next.op === "ratio" ? pick(next.per) : undefined;
        // The unit belongs to the field it came from.
        if (patch.op || patch.field || patch.form) delete next.unit;
        onChange(next);
    };
    return (
        <>
            {spec.forms.length > 1 && <Select label="From" value={form.key} onChange={(v) => update({ form: v })}>{spec.forms.map((f) => <option key={f.key} value={f.key}>{f.label || "Unnamed form"}</option>)}</Select>}
            <Select label="Show" value={value.op} onChange={(v) => update({ op: v })}>{usable.map((op) => <option key={op} value={op}>{OPS[op]}</option>)}</Select>
            {value.op !== "count" && <Select label="Of" value={value.field} onChange={(v) => update({ field: v })}>{fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</Select>}
            {value.op === "ratio" && <Select label="Divided by" value={value.per} onChange={(v) => update({ per: v })}>{fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</Select>}
        </>
    );
};

/**
 * Make or change a mini app by hand. `app` (with a spec) edits it; otherwise `start` is what a new
 * one begins with (a template or a blank).
 */
const AppBuilder = ({ open, app = null, start, onClose, onSaved }) => {
    const [name, setName] = useState("");
    const [icon, setIcon] = useState("🧩");
    const [spec, setSpec] = useState(null);
    const [known, setKnown] = useState([]); // "form.field" pairs that already hold entries: their type is fixed
    const [error, setError] = useState(null);
    const [busy, run] = useBusy();

    useEffect(() => {
        if (!open) return;
        const from = copy(app || start);
        setName(from.name);
        setIcon(from.icon);
        setSpec(from.spec);
        setKnown(app ? from.spec.forms.flatMap((f) => f.fields.map((x) => `${f.key}.${x.key}`)) : []);
        setError(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    if (!spec) return null;

    const change = (fn) => setSpec((s) => {
        const next = copy(s);
        fn(next);
        return next;
    });
    /** Totals and the chart that pointed at something now gone go with it. */
    const prune = (s) => {
        const ok = (m) => {
            const form = s.forms.find((f) => f.key === m.form);
            const field = (key) => form.fields.find((f) => f.key === key);
            if (!form) return false;
            if (m.op === "count") return true;
            if (!field(m.field) || (m.op === "ratio" && !isNumeric(field(m.per)))) return false;
            return m.op === "latest" || isNumeric(field(m.field));
        };
        s.stats = s.stats.filter(ok);
        if (s.chart && (!ok(s.chart) || (s.chart.op !== "count" && !isNumeric(s.forms.find((f) => f.key === s.chart.form).fields.find((f) => f.key === s.chart.field))))) s.chart = null;
    };
    const lost = known.filter((k) => {
        const [formKey, fieldKey] = k.split(".");
        const form = spec.forms.find((f) => f.key === formKey);
        return !form || !form.fields.some((f) => f.key === fieldKey);
    }).length;

    const save = (e) => {
        e.preventDefault();
        run(async () => {
            const body = { name, icon, spec: copy(spec) };
            body.spec.forms.forEach((f) => f.fields.forEach((x) => {
                if (x.type === "select" && typeof x.options === "string") x.options = x.options.split(",");
            }));
            try {
                const data = app ? await updateApp(app._id, body) : await createApp(body);
                onSaved(data.app);
            } catch (err) {
                setError(errorMessage(err, "Couldn't save the app."));
            }
        });
    };

    return (
        <Sheet
            open={open}
            onClose={onClose}
            busy={busy}
            className="hub-tall"
            title={app ? "Edit app" : "New app"}
            footer={
                <>
                    <button type="button" className="nv2-sheet-btn" onClick={onClose} disabled={busy}>Cancel</button>
                    <button type="submit" form="hub-builder" className="nv2-sheet-btn primary" disabled={busy}>{busy ? "Saving…" : app ? "Save" : "Create app"}</button>
                </>
            }
        >
            <form id="hub-builder" className="hub-in-sheet" onSubmit={save} noValidate>
                {error && <p className="hub-error" role="alert">{error}</p>}
                <div className="hub-name-row">
                    <input className="hub-input hub-icon-input" aria-label="Icon (an emoji)" value={icon} maxLength={8} onChange={(e) => setIcon(e.target.value)} />
                    <input className="hub-input" aria-label="App name" placeholder="App name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoComplete="off" />
                </div>
                <div className="hub-chips scroll" role="group" aria-label="Icons">
                    {ICONS.map((i) => <button key={i} type="button" className="hub-chip" aria-label={`Icon ${i}`} aria-pressed={i === icon} onClick={() => setIcon(i)}>{i}</button>)}
                </div>

                {spec.forms.map((form, fi) => (
                    <section key={form.key} className="hub-section">
                        <h3 className="hub-section-title">Form {spec.forms.length > 1 ? fi + 1 : ""}</h3>
                        <div className="hub-row" style={{ marginBottom: 10 }}>
                            <input className="hub-input hub-grow" aria-label="Form name" placeholder="Form name, e.g. Fuel" maxLength={30} value={form.label} onChange={(e) => change((s) => { s.forms[fi].label = e.target.value; })} autoComplete="off" />
                            {spec.forms.length > 1 && <button type="button" className="hub-icon-btn" aria-label={`Remove form ${form.label}`} onClick={() => change((s) => { s.forms.splice(fi, 1); prune(s); })}><Trash /></button>}
                        </div>
                        {form.fields.map((field, i) => {
                            const fixed = known.includes(`${form.key}.${field.key}`);
                            const set = (patch) => change((s) => { Object.assign(s.forms[fi].fields[i], patch); prune(s); });
                            return (
                                <div key={field.key} className="hub-block">
                                    <div className="hub-row" style={{ marginBottom: 10 }}>
                                        <input className="hub-input hub-grow" aria-label="Field name" placeholder="Field name" maxLength={40} value={field.label} onChange={(e) => set({ label: e.target.value })} autoComplete="off" />
                                        {i > 0 && <button type="button" className="hub-icon-btn" aria-label={`Move ${field.label} up`} onClick={() => change((s) => { const l = s.forms[fi].fields; [l[i - 1], l[i]] = [l[i], l[i - 1]]; })}><ArrowUp /></button>}
                                        {form.fields.length > 1 && <button type="button" className="hub-icon-btn" aria-label={`Remove ${field.label}`} onClick={() => change((s) => { s.forms[fi].fields.splice(i, 1); prune(s); })}><Trash /></button>}
                                    </div>
                                    <div className={field.type === "number" ? "hub-pair" : ""}>
                                        <div className="hub-field">
                                            <select className="hub-input" aria-label={`Type of ${field.label || "field"}`} value={field.type} disabled={fixed} onChange={(e) => set({ type: e.target.value, ...(e.target.value === "select" && !field.options ? { options: "" } : {}) })}>
                                                {FIELD_TYPES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                                            </select>
                                        </div>
                                        {field.type === "number" && <div className="hub-field"><input className="hub-input" aria-label={`Unit of ${field.label || "field"}`} placeholder="Unit (₹, kg)" maxLength={12} value={field.unit || ""} onChange={(e) => set({ unit: e.target.value })} autoComplete="off" autoCapitalize="none" /></div>}
                                    </div>
                                    {field.type === "select" && (
                                        <div className="hub-field">
                                            <input className="hub-input" aria-label={`Choices for ${field.label || "field"}`} placeholder="Choices, separated by commas" value={Array.isArray(field.options) ? field.options.join(", ") : field.options || ""} onChange={(e) => set({ options: e.target.value })} autoComplete="off" />
                                        </div>
                                    )}
                                    <div className="hub-row"><span className="hub-grow hub-meta" style={{ margin: 0 }}>Must be filled in</span><Switch on={!!field.required} label={`${field.label} must be filled in`} onChange={(on) => set({ required: on })} /></div>
                                </div>
                            );
                        })}
                        {form.fields.length < 12 && (
                            <button type="button" className="hub-btn" style={{ width: "100%" }} onClick={() => change((s) => {
                                const l = s.forms[fi].fields;
                                // Never a key an earlier field used: its old values would show up here.
                                l.push({ key: newKey("field", [...l.map((x) => x.key), ...known.map((k) => k.split(".")[1])]), label: "", type: "text" });
                            })}><Plus size={20} aria-hidden="true" /> Add field</button>
                        )}
                    </section>
                ))}
                {spec.forms.length < 4 && (
                    <button type="button" className="hub-btn" style={{ width: "100%", marginBottom: 20 }} onClick={() => change((s) => {
                        s.forms.push({ key: newKey("form", [...s.forms.map((f) => f.key), ...known.map((k) => k.split(".")[0])]), label: "", fields: [{ key: "field", label: "", type: "text" }] });
                    })}><Plus size={20} aria-hidden="true" /> Add another form</button>
                )}

                <section className="hub-section">
                    <h3 className="hub-section-title">Totals</h3>
                    {spec.stats.map((stat, i) => (
                        <div key={i} className="hub-block">
                            <div className="hub-row" style={{ marginBottom: 10 }}>
                                <input className="hub-input hub-grow" aria-label="Total's name" placeholder="Name, e.g. Spent" maxLength={30} value={stat.label} onChange={(e) => change((s) => { s.stats[i].label = e.target.value; })} autoComplete="off" />
                                <button type="button" className="hub-icon-btn" aria-label={`Remove total ${stat.label}`} onClick={() => change((s) => { s.stats.splice(i, 1); })}><Trash /></button>
                            </div>
                            <Measure spec={spec} value={stat} ops={Object.keys(OPS)} onChange={(v) => change((s) => { s.stats[i] = v; })} />
                            <Select label="Over" value={stat.period} onChange={(v) => change((s) => { s.stats[i].period = v; })}>{Object.entries(PERIODS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
                        </div>
                    ))}
                    {spec.stats.length < 6 && <button type="button" className="hub-btn" style={{ width: "100%" }} onClick={() => change((s) => { s.stats.push({ label: "", form: s.forms[0].key, op: "count", period: "month" }); })}><Plus size={20} aria-hidden="true" /> Add total</button>}
                </section>

                <section className="hub-section">
                    <h3 className="hub-section-title">Chart</h3>
                    <div className="hub-row"><span className="hub-grow">Show a chart</span><Switch on={!!spec.chart} label="Show a chart" onChange={(on) => change((s) => { s.chart = on ? { label: "Over time", type: "bar", form: s.forms[0].key, op: "count", by: "month" } : null; })} /></div>
                    {spec.chart && (
                        <div className="hub-block">
                            <div className="hub-field"><input className="hub-input" aria-label="Chart title" placeholder="Chart title" maxLength={40} value={spec.chart.label} onChange={(e) => change((s) => { s.chart.label = e.target.value; })} autoComplete="off" /></div>
                            <Measure spec={spec} value={spec.chart} ops={["count", "sum", "avg", "max", "latest"]} onChange={(v) => change((s) => { s.chart = v; })} />
                            <div className="hub-pair">
                                <Select label="Grouped by" value={spec.chart.by} onChange={(v) => change((s) => { s.chart.by = v; })}><option value="day">Day</option><option value="week">Week</option><option value="month">Month</option></Select>
                                <Select label="Drawn as" value={spec.chart.type} onChange={(v) => change((s) => { s.chart.type = v; })}><option value="bar">Bars</option><option value="line">Line</option></Select>
                            </div>
                        </div>
                    )}
                </section>
                {lost > 0 && <p className="hub-hint">Entries keep what you typed in removed fields; it just isn't shown.</p>}
            </form>
        </Sheet>
    );
};

export default AppBuilder;
