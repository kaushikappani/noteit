import { CHART, formatCompactINR, formatINR } from './expenseUtils';

// Shared Chart.js options for the dark Expenses page: one y-axis, hairline grid,
// no chart legend (cards render their own), rupee tooltips, tap/click on an index.
export const buildChartOptions = ({ onIndexClick, tooltipTitle, stacked = false } = {}) => ({
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 250 },
    interaction: { mode: 'index', intersect: false },
    plugins: {
        legend: { display: false },
        tooltip: {
            backgroundColor: '#111',
            borderColor: 'rgba(255,255,255,0.12)',
            borderWidth: 1,
            padding: 10,
            titleColor: '#fff',
            bodyColor: '#ddd',
            boxPadding: 4,
            filter: (item) => item.parsed.y !== null && !Number.isNaN(item.parsed.y),
            callbacks: {
                title: (ctx) => (tooltipTitle && ctx.length ? tooltipTitle(ctx[0].dataIndex) : ctx.length ? ctx[0].label : ''),
                label: (ctx) => ` ${ctx.dataset.label}: ${formatINR(ctx.parsed.y)}`,
            },
        },
    },
    scales: {
        x: {
            stacked,
            grid: { display: false },
            border: { color: CHART.axis },
            ticks: { color: CHART.ink, font: { size: 11 }, maxRotation: 0, autoSkipPadding: 6 },
        },
        y: {
            stacked,
            beginAtZero: true,
            grid: { color: CHART.grid },
            border: { display: false },
            ticks: { color: CHART.ink, font: { size: 11 }, maxTicksLimit: 5, callback: (v) => formatCompactINR(v) },
        },
    },
    onClick: (evt, elements) => {
        if (onIndexClick && elements && elements.length) onIndexClick(elements[0].index);
    },
    onHover: (evt, elements) => {
        const target = evt && evt.native && evt.native.target;
        if (target && onIndexClick) target.style.cursor = elements && elements.length ? 'pointer' : 'default';
    },
});
