/**
 * Mini apps: small trackers ("My Car", "Gym") made of fixed building blocks. Pure functions, no I/O.
 *
 * A spec is data, never code:
 *   {
 *     forms: [{ key, label, fields: [{ key, label, type, unit?, options?, required? }] }],   1–4 forms
 *     stats: [{ label, form, op, field?, per?, period, unit? }],                             0–6 totals
 *     chart: { label, type, form, op, field?, by, unit? } | null
 *   }
 *   field.type  text | longtext | number | rating (1–5) | date | select | checkbox
 *   stat.op     count | sum | avg | min | max | latest | ratio (sum of `field` ÷ sum of `per`)
 *   stat.period today | week | month | year | all
 *   chart       type bar | line, op count | sum | avg | max | latest, by day | week | month
 * Every entry also has a date of its own, so forms don't need a field for "when".
 *
 * cleanSpec() is the only way in: whatever an agent or the builder sends is rebuilt from the
 * known keys, and problems come back as one readable sentence.
 */
const moment = require("moment-timezone");

const FIELD_TYPES = ["text", "longtext", "number", "rating", "date", "select", "checkbox"];
const NUMERIC = ["number", "rating"];
const STAT_OPS = ["count", "sum", "avg", "min", "max", "latest", "ratio"];
const CHART_OPS = ["count", "sum", "avg", "max", "latest"];
const PERIODS = ["today", "week", "month", "year", "all"];
const BUCKETS = { day: 30, week: 12, month: 12 };
const LIMITS = { forms: 4, fields: 12, options: 20, stats: 6 };
const TEXT_MAX = 300;
const LONGTEXT_MAX = 4000;
const ISO_DAY = "YYYY-MM-DD";

class SpecError extends Error {}
const fail = (message) => {
    throw new SpecError(message);
};

const text = (v, max) => (typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim().slice(0, max) : "");
const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const list = (v, name) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : fail(`${name} must be a list.`));

/** A safe object key from a label or a key: "Fuel (litres)" → "fuel_litres". */
const slug = (v) => text(v, 60).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);

function uniqueKey(raw, label, taken, what, given) {
    let key = slug(raw) || slug(label) || what;
    if (["__proto__", "constructor", "prototype"].includes(key)) key = `${key}_1`;
    if (taken.has(key)) {
        if (given) fail(`Two ${what}s share the key "${key}". Keys must be different.`);
        let i = 2;
        while (taken.has(`${key}_${i}`)) i++;
        key = `${key}_${i}`;
    }
    taken.add(key);
    return key;
}

function cleanField(raw, taken, where) {
    if (!isPlain(raw)) fail(`Every field in ${where} must be an object with a label and a type.`);
    const label = text(raw.label, 40) || text(raw.key, 40) || fail(`A field in ${where} has no label.`);
    const type = raw.type === undefined ? "text" : raw.type;
    if (!FIELD_TYPES.includes(type)) fail(`"${label}" has an unknown type. Use one of: ${FIELD_TYPES.join(", ")}.`);
    const field = { key: uniqueKey(raw.key, label, taken, "field", !!raw.key), label, type };
    if (raw.required) field.required = true;
    const unit = text(raw.unit, 12);
    if (unit && NUMERIC.includes(type)) field.unit = unit;
    if (type === "select") {
        field.options = [...new Set(list(raw.options, `Options of "${label}"`).map((o) => text(o, 40)).filter(Boolean))];
        if (!field.options.length) fail(`"${label}" is a choice, so it needs options.`);
        if (field.options.length > LIMITS.options) fail(`"${label}" can have at most ${LIMITS.options} options.`);
    }
    return field;
}

/** A stat's or chart's form and field, checked against the forms. */
function resolve(raw, forms, label, ops) {
    const form = raw.form ? forms.find((f) => f.key === slug(raw.form)) : forms[0];
    if (!form) fail(`"${label}" points to a form that doesn't exist.`);
    const op = raw.op || "count";
    if (!ops.includes(op)) fail(`"${label}" can't use "${op}". Use one of: ${ops.join(", ")}.`);
    const out = { form: form.key, op };
    const pick = (key) => {
        const field = form.fields.find((f) => f.key === slug(key));
        if (!field) fail(`"${label}" points to a field that isn't in ${form.label}.`);
        if (op !== "latest" && !NUMERIC.includes(field.type)) fail(`"${label}" needs a number field, and "${field.label}" isn't one.`);
        return field;
    };
    if (op !== "count") {
        const field = pick(raw.field);
        out.field = field.key;
        if (field.unit) out.unit = field.unit;
    }
    if (op === "ratio") {
        out.per = pick(raw.per).key;
        delete out.unit;
    }
    const unit = text(raw.unit, 12);
    if (unit) out.unit = unit;
    return out;
}

/** @returns {{ spec: object } | { error: string }} */
function cleanSpec(input) {
    try {
        if (!isPlain(input)) fail("The layout must be an object with forms, stats and chart.");
        const rawForms = list(input.forms, "Forms");
        if (!rawForms.length) fail("Add at least one form.");
        if (rawForms.length > LIMITS.forms) fail(`An app can have at most ${LIMITS.forms} forms.`);
        const formKeys = new Set();
        const forms = rawForms.map((raw) => {
            if (!isPlain(raw)) fail("Every form must be an object with a label and fields.");
            const label = text(raw.label, 30) || text(raw.key, 30) || fail("A form has no name.");
            const rawFields = list(raw.fields, `Fields of ${label}`);
            if (!rawFields.length) fail(`${label} needs at least one field.`);
            if (rawFields.length > LIMITS.fields) fail(`${label} can have at most ${LIMITS.fields} fields.`);
            const taken = new Set();
            return {
                key: uniqueKey(raw.key, label, formKeys, "form", !!raw.key),
                label,
                fields: rawFields.map((f) => cleanField(f, taken, label)),
            };
        });

        const rawStats = list(input.stats, "Totals");
        if (rawStats.length > LIMITS.stats) fail(`An app can have at most ${LIMITS.stats} totals.`);
        const stats = rawStats.map((raw) => {
            if (!isPlain(raw)) fail("Every total must be an object.");
            const label = text(raw.label, 30) || fail("A total has no label.");
            const period = raw.period || "all";
            if (!PERIODS.includes(period)) fail(`"${label}" has an unknown period. Use one of: ${PERIODS.join(", ")}.`);
            return { label, period, ...resolve(raw, forms, label, STAT_OPS) };
        });

        let chart = null;
        if (input.chart) {
            const raw = input.chart;
            if (!isPlain(raw)) fail("The chart must be an object.");
            const label = text(raw.label, 40) || "Over time";
            const by = raw.by || "month";
            if (!BUCKETS[by]) fail("The chart can group by day, week or month.");
            const target = resolve(raw, forms, label, CHART_OPS);
            const form = forms.find((f) => f.key === target.form);
            const field = target.field && form.fields.find((f) => f.key === target.field);
            if (field && !NUMERIC.includes(field.type)) fail(`The chart needs a number field, and "${field.label}" isn't one.`);
            chart = { label, type: raw.type === "line" ? "line" : "bar", by, ...target };
        }
        return { spec: { forms, stats, chart } };
    } catch (e) {
        if (e instanceof SpecError) return { error: e.message };
        throw e;
    }
}

/**
 * Entries outlive layouts, so a field may be renamed, added or removed, but a key can't change
 * what kind of value it holds. Returns a sentence, or null when the change is fine.
 */
function typeConflict(before, after) {
    if (!before) return null;
    const family = (t) => (NUMERIC.includes(t) ? "number" : ["text", "longtext", "select"].includes(t) ? "text" : t);
    for (const form of after.forms) {
        const old = before.forms.find((f) => f.key === form.key);
        if (!old) continue;
        for (const field of form.fields) {
            const was = old.fields.find((f) => f.key === field.key);
            if (was && family(was.type) !== family(field.type)) {
                return `"${field.label}" already holds ${was.type} values and can't become ${field.type}. Add a new field instead.`;
            }
        }
    }
    return null;
}

const validDay = (v) => typeof v === "string" && moment.utc(v, ISO_DAY, true).isValid();

function cleanValue(field, raw) {
    if (raw === undefined || raw === null || raw === "") return undefined;
    switch (field.type) {
        case "number": {
            const n = typeof raw === "boolean" ? NaN : Number(raw);
            if (!Number.isFinite(n) || Math.abs(n) > 1e12) fail(`${field.label} must be a number.`);
            return n;
        }
        case "rating": {
            const n = Number(raw);
            if (!Number.isInteger(n) || n < 1 || n > 5) fail(`${field.label} must be 1 to 5.`);
            return n;
        }
        case "date":
            if (!validDay(raw)) fail(`${field.label} must be a date like 2026-03-14.`);
            return raw;
        case "checkbox":
            if (typeof raw !== "boolean") fail(`${field.label} must be true or false.`);
            return raw;
        case "select":
            if (!field.options.includes(raw)) fail(`${field.label} must be one of: ${field.options.join(", ")}.`);
            return raw;
        default: {
            if (typeof raw !== "string" && typeof raw !== "number") fail(`${field.label} must be text.`);
            const max = field.type === "longtext" ? LONGTEXT_MAX : TEXT_MAX;
            const s = String(raw).trim();
            if (s.length > max) fail(`${field.label} can be at most ${max} characters.`);
            return s || undefined;
        }
    }
}

/**
 * Check one entry against the spec. `keep` is the stored entry when editing: a choice that has
 * since been removed from the options, and values of fields that left the layout, stay.
 * @returns {{ form, values } | { error }}
 */
function cleanEntry(spec, input, keep = null) {
    try {
        const form = input.form ? spec.forms.find((f) => f.key === input.form) : spec.forms.length === 1 ? spec.forms[0] : null;
        if (!form) fail(`Say which form this is for: ${spec.forms.map((f) => f.key).join(", ")}.`);
        if (input.values !== undefined && !isPlain(input.values)) fail("values must be an object.");
        const given = input.values || {};
        const unknown = Object.keys(given).filter((k) => !form.fields.some((f) => f.key === k) && !(keep && k in keep.values));
        if (unknown.length) fail(`${form.label} has no field "${unknown[0]}". Fields: ${form.fields.map((f) => f.key).join(", ")}.`);
        const values = keep ? { ...keep.values } : {};
        form.fields.forEach((field) => {
            if (field.key in given && !(keep && given[field.key] === keep.values[field.key])) {
                const v = cleanValue(field, given[field.key]);
                if (v === undefined) delete values[field.key];
                else values[field.key] = v;
            }
            if (field.required && values[field.key] === undefined) fail(`${field.label} is required.`);
        });
        if (!Object.keys(values).length) fail("Fill in at least one field.");
        return { form: form.key, values };
    } catch (e) {
        if (e instanceof SpecError) return { error: e.message };
        throw e;
    }
}

const round = (n) => Math.round(n * 100) / 100;

/** `rows`: newest first. null when there is nothing to work out. */
function aggregate(op, rows, field, per) {
    if (op === "count") return rows.length;
    const having = rows.filter((e) => e.values[field] !== undefined && e.values[field] !== null);
    if (!having.length) return null;
    if (op === "latest") return having[0].values[field];
    const nums = having.map((e) => Number(e.values[field])).filter(Number.isFinite);
    if (!nums.length) return null;
    const sum = nums.reduce((a, b) => a + b, 0);
    if (op === "sum") return round(sum);
    if (op === "avg") return round(sum / nums.length);
    if (op === "min") return nums.reduce((a, b) => Math.min(a, b));
    if (op === "max") return nums.reduce((a, b) => Math.max(a, b));
    // ratio: only rows that have both sides, so a missing half can't skew it
    const both = having.filter((e) => Number.isFinite(Number(e.values[per])) && e.values[per] !== undefined);
    const bottom = both.reduce((s, e) => s + Number(e.values[per]), 0);
    return bottom ? round(both.reduce((s, e) => s + Number(e.values[field]), 0) / bottom) : null;
}

/** Totals and chart points. `entries` newest first; `today` "YYYY-MM-DD" in the user's zone. */
function compute(spec, entries, today) {
    const day = moment.utc(today, ISO_DAY, true);
    const starts = {
        today,
        week: day.clone().startOf("isoWeek").format(ISO_DAY),
        month: day.clone().startOf("month").format(ISO_DAY),
        year: day.clone().startOf("year").format(ISO_DAY),
    };
    const ends = { today, week: day.clone().endOf("isoWeek").format(ISO_DAY), month: day.clone().endOf("month").format(ISO_DAY), year: day.clone().endOf("year").format(ISO_DAY) };

    const stats = spec.stats.map((s) => {
        const rows = entries.filter((e) => e.form === s.form && (s.period === "all" || (e.date >= starts[s.period] && e.date <= ends[s.period])));
        return { label: s.label, period: s.period, unit: s.unit || "", op: s.op, value: aggregate(s.op, rows, s.field, s.per) };
    });

    let chart = null;
    if (spec.chart) {
        const c = spec.chart;
        const unit = c.by === "week" ? "isoWeek" : c.by;
        const step = c.by === "day" ? "days" : c.by === "week" ? "weeks" : "months";
        const first = day.clone().startOf(unit).subtract(BUCKETS[c.by] - 1, step);
        const rows = entries.filter((e) => e.form === c.form);
        const points = Array.from({ length: BUCKETS[c.by] }, (_, i) => {
            const from = first.clone().add(i, step);
            const start = from.format(ISO_DAY);
            const end = from.clone().endOf(unit).format(ISO_DAY);
            const value = aggregate(c.op, rows.filter((e) => e.date >= start && e.date <= end), c.field);
            // Nothing recorded is zero for an amount or a count, but unknown for an average or a reading.
            return { start, value: value === null && c.op === "sum" ? 0 : value };
        });
        chart = { label: c.label, type: c.type, by: c.by, unit: c.unit || "", points, empty: !points.some((p) => p.value) };
    }
    return { stats, chart };
}

module.exports = { cleanSpec, typeConflict, cleanEntry, compute, validDay, FIELD_TYPES, STAT_OPS, CHART_OPS, PERIODS };
