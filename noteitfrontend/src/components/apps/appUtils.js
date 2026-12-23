/* Shared by the My apps screens. What a layout may contain: functions/miniApps.js on the server. */

export const FIELD_TYPES = [
    ["text", "Short text"],
    ["longtext", "Long text"],
    ["number", "Number"],
    ["rating", "Rating (1–5)"],
    ["select", "Choice"],
    ["date", "Date"],
    ["checkbox", "Yes / no"],
];
export const isNumeric = (f) => !!f && (f.type === "number" || f.type === "rating");
export const OPS = { count: "How many entries", sum: "Total", avg: "Average", min: "Lowest", max: "Highest", latest: "Latest", ratio: "One ÷ another" };
export const PERIODS = { today: "Today", week: "This week", month: "This month", year: "This year", all: "All time" };

/** Today as YYYY-MM-DD where the phone is. */
export const localToday = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const asDate = (ymd) => {
    const [y, m, d] = String(ymd).split("-").map(Number);
    return new Date(y, m - 1, d);
};
export const formatDay = (ymd, { weekday = false } = {}) => {
    const d = asDate(ymd);
    if (Number.isNaN(d.getTime())) return String(ymd);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString([], { ...(weekday ? { weekday: "short" } : {}), day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
};
/** "Today", "Yesterday", or the date. */
export const dayHeading = (ymd) => {
    const days = Math.round((asDate(localToday()) - asDate(ymd)) / 86400000);
    return days === 0 ? "Today" : days === 1 ? "Yesterday" : formatDay(ymd, { weekday: true });
};

const number = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const CURRENCY = /^[₹$€£]$/;
export const formatNumber = (n, unit = "") => (CURRENCY.test(unit) ? `${unit}${number.format(n)}` : `${number.format(n)}${unit ? ` ${unit}` : ""}`);

const isDay = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

export const formatValue = (field, value) => {
    if (value === undefined || value === null || value === "") return "";
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (field && field.type === "rating") return `${"★".repeat(value)}${"☆".repeat(5 - value)}`;
    if (typeof value === "number") return formatNumber(value, field && field.unit);
    return isDay(value) && (!field || field.type === "date") ? formatDay(value) : String(value);
};

/** A total: { text, unit } — the unit apart, so it can be set smaller. */
export const statParts = (s) => {
    if (s.value === null || s.value === undefined) return { text: "–", unit: "" };
    if (typeof s.value === "number") return CURRENCY.test(s.unit) ? { text: formatNumber(s.value, s.unit), unit: "" } : { text: number.format(s.value), unit: s.unit };
    return { text: typeof s.value === "boolean" ? (s.value ? "Yes" : "No") : isDay(s.value) ? formatDay(s.value) : String(s.value), unit: "" };
};

/** An entry as a headline and the rest: the first word-like value leads, else the form's name. */
export const describeEntry = (spec, entry) => {
    const form = spec && spec.forms.find((f) => f.key === entry.form);
    const values = entry.values || {};
    if (!form) return { title: entry.form, extras: Object.entries(values).map(([k, v]) => [k, formatValue(null, v)]), form: null };
    const filled = form.fields.filter((f) => values[f.key] !== undefined);
    const lead = filled.find((f) => f.type === "text" || f.type === "select");
    return {
        title: lead ? String(values[lead.key]) : form.label,
        extras: filled.filter((f) => f !== lead).map((f) => [f.label, formatValue(f, values[f.key])]),
        form,
    };
};

/** A key for a new field or form that no other one uses. Existing keys never change: entries hang off them. */
export const newKey = (label, taken) => {
    const base = String(label).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "field";
    let key = base;
    for (let i = 2; taken.includes(key); i++) key = `${base}_${i}`;
    return key;
};
