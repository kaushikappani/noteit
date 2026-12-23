import React, { useMemo, useState } from "react";
import "chart.js/auto";
import { Bar, Line } from "react-chartjs-2";
import { CHART } from "../expenses/expenseUtils";
import { buildChartOptions } from "../expenses/chartOptions";
import { FieldInput } from "./EntrySheet";
import { OPS, PERIODS, formatDay, formatNumber, statParts } from "./appUtils";

export const StatTiles = ({ stats }) =>
    stats.length > 0 && (
        <div className="hub-tiles">
            {stats.map((s, i) => {
                const { text, unit } = statParts(s);
                return (
                    <div key={i} className="hub-tile">
                        <div className="hub-tile-label">{s.label}</div>
                        <div className="hub-tile-value">{text} {unit && <small>{unit}</small>}</div>
                        {s.period !== "all" && <div className="hub-tile-sub">{PERIODS[s.period]}</div>}
                    </div>
                );
            })}
        </div>
    );

const compact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });
const pointLabel = (by, start) =>
    by === "month" ? new Date(`${start}T00:00:00`).toLocaleDateString([], { month: "short" }) : formatDay(start);
const longLabel = (by, start) =>
    by === "month" ? new Date(`${start}T00:00:00`).toLocaleDateString([], { month: "long", year: "numeric" }) : by === "week" ? `Week of ${formatDay(start)}` : formatDay(start, { weekday: true });

/** The app's one chart: a single series in the Expenses chart's style, with its numbers as a table on request. */
export const AppChart = ({ chart }) => {
    const [table, setTable] = useState(false);
    const { data, options } = useMemo(() => {
        const base = buildChartOptions({ tooltipTitle: (i) => longLabel(chart.by, chart.points[i].start) });
        const line = chart.type === "line";
        return {
            data: {
                labels: chart.points.map((p) => pointLabel(chart.by, p.start)),
                datasets: [{
                    label: chart.label,
                    data: chart.points.map((p) => p.value),
                    backgroundColor: CHART.current,
                    borderColor: CHART.current,
                    ...(line
                        ? { borderWidth: 2, pointRadius: 4, pointHoverRadius: 6, spanGaps: true, tension: 0 }
                        : { borderRadius: 4, maxBarThickness: 24 }),
                }],
            },
            options: {
                ...base,
                plugins: { ...base.plugins, tooltip: { ...base.plugins.tooltip, callbacks: { ...base.plugins.tooltip.callbacks, label: (c) => ` ${formatNumber(c.parsed.y, chart.unit)}` } } },
                scales: {
                    ...base.scales,
                    // A reading such as body weight barely moves: from zero, its line would be flat.
                    y: { ...base.scales.y, beginAtZero: !line, ticks: { ...base.scales.y.ticks, ...(chart.points.every((p) => !p.value || Number.isInteger(p.value)) ? { precision: 0 } : {}), callback: (v) => compact.format(v) } },
                },
            },
        };
    }, [chart]);
    const Chart = chart.type === "line" ? Line : Bar;
    return (
        <section className="hub-card" style={{ marginBottom: 16 }}>
            <div className="hub-row">
                <h2 className="hub-card-title hub-grow">{chart.label}{chart.unit ? <span className="hub-meta"> ({chart.unit})</span> : null}</h2>
                {!chart.empty && <button type="button" className="hub-icon-btn" style={{ width: "auto", padding: "0 8px", fontSize: "0.86rem" }} onClick={() => setTable((t) => !t)}>{table ? "Chart" : "Numbers"}</button>}
            </div>
            {chart.empty ? (
                <p className="hub-meta">The chart fills in as you add entries.</p>
            ) : table ? (
                <table className="hub-chart-table">
                    <tbody>
                        {[...chart.points].reverse().filter((p) => p.value).map((p) => <tr key={p.start}><th scope="row">{longLabel(chart.by, p.start)}</th><td>{formatNumber(p.value, chart.unit)}</td></tr>)}
                    </tbody>
                </table>
            ) : (
                <div className="hub-chart"><Chart data={data} options={options} aria-label={chart.label} role="img" /></div>
            )}
        </section>
    );
};

/** What a layout will look like, before it exists: its forms (not usable), totals and chart. */
export const LayoutPreview = ({ spec }) => {
    const name = (formKey, key) => {
        const form = spec.forms.find((f) => f.key === formKey);
        const field = form && form.fields.find((f) => f.key === key);
        return field ? field.label : "";
    };
    return (
        <>
            {spec.forms.map((form) => (
                <fieldset key={form.key} className="hub-block" style={{ margin: "0 0 10px" }}>
                    <div className="hub-block-head">+ {form.label}</div>
                    {form.fields.map((f) => <FieldInput key={f.key} field={f} value="" onChange={() => {}} disabled />)}
                </fieldset>
            ))}
            {spec.stats.length > 0 && (
                <div className="hub-field">
                    <p className="hub-label">Totals</p>
                    {spec.stats.map((s, i) => (
                        <p key={i} className="hub-text" style={{ marginBottom: 6 }}>
                            <strong>{s.label}</strong>
                            <span className="hub-meta"> · {s.op === "ratio" ? `${name(s.form, s.field)} ÷ ${name(s.form, s.per)}` : `${OPS[s.op]}${s.field ? ` of ${name(s.form, s.field)}` : ""}`} · {PERIODS[s.period]}</span>
                        </p>
                    ))}
                </div>
            )}
            {spec.chart && <div className="hub-field"><p className="hub-label">Chart</p><p className="hub-text">{spec.chart.label}<span className="hub-meta"> · by {spec.chart.by}</span></p></div>}
        </>
    );
};
