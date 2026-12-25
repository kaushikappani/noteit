import React, { useState, useEffect, useRef } from 'react';
import { Line, Doughnut, Bar } from 'react-chartjs-2';
import axios from 'axios';
import { buildChartOptions } from './expenses/chartOptions';
import { categoryColor, CHART, formatINR, INVESTMENTS } from './expenses/expenseUtils';
import './css/ExpenseAnalysis.css';

const TABS = [
    { key: 'overview', label: 'Overview' },
    { key: 'trend', label: 'Trends' },
    { key: 'categories', label: 'Categories' },
    { key: 'investments', label: 'Investments' },
    { key: 'health', label: 'Health Score' },
    { key: 'inflation', label: 'Inflation' },
    { key: 'forecast', label: 'Forecast' },
    { key: 'savings', label: 'Savings' },
    { key: 'emergency', label: 'Emergency Fund' },
];

// Same colours as the Expenses page: blue is money spent, green is money invested.
const SPENT = CHART.current;
const INVESTED = categoryColor(INVESTMENTS);
const tint = (hex, alpha) => `${hex}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`;

// Green at or above the investment-rate guide, amber when investing a little, red when not at all.
const rateColor = (rate, target) => (rate >= target ? '#43e97b' : rate > 0 ? '#fee140' : '#f5576c');
const rateChange = (now, before) => {
    const pts = Math.round((now - before) * 10) / 10;
    return pts === 0 ? 'Same' : `${pts > 0 ? '▲' : '▼'} ${Math.abs(pts)} pts`;
};

const formatCurrency = (n) => {
    if (n == null) return '—';
    return '₹' + Number(n).toLocaleString('en-IN');
};

// Every chart sits in a box with a height of its own (.chart-wrapper) and fills it. Never size that
// box from the chart (max-height, or maintainAspectRatio): the two then measure each other, and the
// chart shrinks after the first draw and never grows back.
const ChartBox = ({ legend, tall, children }) => (
    <>
        {legend && (
            <div className="xp-legend chart-legend">
                {legend.map((l) => (
                    <span key={l.label}><i className={l.line ? 'line' : ''} style={{ backgroundColor: l.color }} />{l.label}</span>
                ))}
            </div>
        )}
        <div className={`chart-wrapper ${tall ? 'chart-wrapper-tall' : ''}`}>{children}</div>
    </>
);

const Shell = ({ onClose, tabs, children }) => (
    <div className="analysis-overlay" role="dialog" aria-modal="true" aria-label="Financial Analysis">
        <div className="analysis-top">
            <div className="analysis-header">
                <h2>Financial Analysis</h2>
                <button type="button" className="analysis-close-btn" onClick={onClose} aria-label="Close financial analysis">✕</button>
            </div>
            {tabs}
        </div>
        <div className="analysis-container">{children}</div>
    </div>
);

const ExpenseAnalysis = ({ open, onClose }) => {
    const [activeTab, setActiveTab] = useState('overview');
    const [analysis, setAnalysis] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const tabsRef = useRef(null);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    // While it's open the page behind must not scroll, and Escape closes it.
    useEffect(() => {
        if (!open) return undefined;
        const { overflow } = document.body.style;
        document.body.style.overflow = 'hidden';
        const onKey = (e) => { if (e.key === 'Escape') closeRef.current(); };
        window.addEventListener('keydown', onKey);
        return () => {
            document.body.style.overflow = overflow;
            window.removeEventListener('keydown', onKey);
        };
    }, [open]);

    // A new tab starts at its top, with its button in view on a narrow strip.
    useEffect(() => {
        const strip = tabsRef.current;
        const overlay = strip && strip.closest('.analysis-overlay');
        if (overlay) overlay.scrollTop = 0;
        const el = strip && strip.querySelector('.analysis-tab.active');
        if (el && strip.scrollTo) strip.scrollTo({ left: el.offsetLeft - strip.clientWidth / 2 + el.clientWidth / 2, behavior: 'smooth' });
    }, [activeTab]);

    useEffect(() => {
        if (!open) return;
        const fetchAnalysis = async () => {
            setLoading(true);
            setError(null);
            try {
                const config = { withCredentials: true };
                const { data } = await axios.get('/api/expenses/analysis', config);
                setAnalysis(data);
            } catch (e) {
                setError(e.response ? e.response.data.message : e.message);
            } finally {
                setLoading(false);
            }
        };
        fetchAnalysis();
    }, [open]);

    if (!open) return null;

    if (loading && !analysis) return <Shell onClose={onClose}><div className="no-data-msg">Crunching your numbers…</div></Shell>;
    if (error) return <Shell onClose={onClose}><div className="no-data-msg" role="alert">Couldn't load the analysis: {error}</div></Shell>;
    if (!analysis || !analysis.overview) {
        return (
            <Shell onClose={onClose}>
                <div className="no-data-msg">Not enough data for analysis. Add expenses across multiple months to see insights.</div>
            </Shell>
        );
    }

    const { monthlyData, overview, categories, investments, healthScore, inflation, forecast, savings, emergencyFund } = analysis;

    // ─── Chart data builders ───
    const lineSet = (label, data, color) => ({
        label,
        data,
        borderColor: color,
        backgroundColor: tint(color, 0.12),
        pointBackgroundColor: color,
        borderWidth: 2,
        fill: true,
        tension: 0.3,
        pointRadius: 3,
        pointHoverRadius: 6,
    });
    const barSet = (label, data, color) => ({ label, data, backgroundColor: color, borderRadius: 4, maxBarThickness: 36 });

    const trendChartData = {
        labels: monthlyData.map((m) => m.label),
        datasets: [
            lineSet('Spent', monthlyData.map((m) => m.expenseTotal), SPENT),
            lineSet('Invested', monthlyData.map((m) => m.investmentTotal), INVESTED),
        ],
    };

    const categoryChartData = {
        labels: categories.map((c) => c.name),
        datasets: [
            {
                data: categories.map((c) => c.total),
                backgroundColor: categories.map((c) => categoryColor(c.name)),
                borderColor: '#2a2a2a', // the card behind: a hairline gap between slices
                borderWidth: 2,
                hoverOffset: 6,
            },
        ],
    };

    const investmentTrendData = {
        labels: investments.trend.map((t) => t.label),
        datasets: [lineSet('Invested', investments.trend.map((t) => t.amount), INVESTED)],
    };

    // Investment rate per completed month, with the guide as a dashed line to clear.
    const ratedTrend = investments.trend.filter((t) => t.rate !== null && t.rate !== undefined);
    const GUIDE = 'rgba(255,255,255,0.6)';
    const investmentRateChart = ratedTrend.length ? {
        labels: ratedTrend.map((t) => t.label),
        datasets: [
            {
                ...barSet('Investment rate', ratedTrend.map((t) => t.rate), INVESTED),
                type: 'bar',
                order: 2,
            },
            {
                type: 'line',
                label: `${investments.targetRate}% guide`,
                data: ratedTrend.map(() => investments.targetRate),
                borderColor: GUIDE,
                borderDash: [6, 5],
                borderWidth: 1.5,
                pointRadius: 0,
                pointHoverRadius: 0,
                fill: false,
                order: 1,
            },
        ],
    } : null;

    const savingsChartData = savings ? {
        labels: savings.monthlySavings.map((s) => s.label),
        datasets: [
            barSet('Spent', savings.monthlySavings.map((s) => s.spent), SPENT),
            barSet('Invested', savings.monthlySavings.map((s) => s.invested), INVESTED),
        ],
    } : null;

    const chartOptions = buildChartOptions();
    const stackedOptions = buildChartOptions({ stacked: true });
    const moneyLegend = [{ label: 'Spent', color: SPENT }, { label: 'Invested', color: INVESTED }];

    const investmentRateOptions = {
        ...chartOptions,
        plugins: {
            ...chartOptions.plugins,
            tooltip: {
                ...chartOptions.plugins.tooltip,
                callbacks: { ...chartOptions.plugins.tooltip.callbacks, label: (ctx) => ` ${ctx.dataset.label}: ${ctx.parsed.y}%` },
            },
        },
        scales: {
            ...chartOptions.scales,
            y: {
                ...chartOptions.scales.y,
                suggestedMax: Math.max(investments.targetRate + 5, ...ratedTrend.map((t) => t.rate)),
                ticks: { ...chartOptions.scales.y.ticks, callback: (v) => `${v}%` },
            },
        },
    };

    const doughnutOptions = {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '64%',
        plugins: {
            legend: { display: false }, // the table beside it names every colour
            tooltip: { callbacks: { label: (ctx) => ` ${ctx.label}: ${formatINR(ctx.parsed)}` } },
        },
    };

    const getHealthGaugeStyle = (score) => {
        const color = score >= 80 ? '#43e97b' : score >= 60 ? '#4facfe' : score >= 40 ? '#fee140' : '#f5576c';
        return {
            background: `conic-gradient(${color} ${score * 3.6}deg, rgba(255,255,255,0.05) ${score * 3.6}deg)`,
        };
    };

    // ─── Tab Renders ───
    const renderOverview = () => (
        <div>
            <div className="stats-grid">
                <div className="stat-card">
                    <div className="stat-label">Total Expenses</div>
                    <div className="stat-value">{formatCurrency(overview.totalSpent)}</div>
                    <div className="stat-sub">{overview.totalMonths} months analyzed</div>
                </div>
                <div className="stat-card">
                    <div className="stat-label">Total Invested</div>
                    <div className="stat-value">{formatCurrency(overview.totalInvestment)}</div>
                    <div className="stat-sub">{overview.investmentRate}% of total</div>
                </div>
                {investments.overallRate !== null && investments.overallRate !== undefined && (
                    <div className="stat-card">
                        <div className="stat-label">Investment Rate</div>
                        <div className="stat-value" style={{ color: rateColor(investments.overallRate, investments.targetRate) }}>
                            {investments.overallRate}%
                        </div>
                        <div className="stat-sub">of all money out · guide {investments.targetRate}%</div>
                    </div>
                )}
                <div className="stat-card">
                    <div className="stat-label">Avg Monthly Spend</div>
                    <div className="stat-value">{formatCurrency(Math.round(overview.avgMonthlySpend))}</div>
                </div>
                <div className="stat-card">
                    <div className="stat-label">Avg Monthly Investment</div>
                    <div className="stat-value">{formatCurrency(Math.round(overview.avgMonthlyInvestment))}</div>
                </div>
                <div className="stat-card">
                    <div className="stat-label">Highest Spend Month</div>
                    <div className="stat-value">{formatCurrency(overview.highestMonth.amount)}</div>
                    <div className="stat-sub">{overview.highestMonth.label}</div>
                </div>
                <div className="stat-card">
                    <div className="stat-label">Lowest Spend Month</div>
                    <div className="stat-value">{formatCurrency(overview.lowestMonth.amount)}</div>
                    <div className="stat-sub">{overview.lowestMonth.label}</div>
                </div>
                <div className="stat-card">
                    <div className="stat-label">Expense : Investment</div>
                    <div className="stat-value">{overview.expenseToInvestmentRatio}</div>
                    <div className="stat-sub">Ratio</div>
                </div>
                <div className="stat-card">
                    <div className="stat-label">Grand Total</div>
                    <div className="stat-value">{formatCurrency(overview.grandTotal)}</div>
                </div>
            </div>
        </div>
    );

    const renderTrend = () => (
        <div className="chart-section">
            <h3>Spent and invested, month by month</h3>
            <ChartBox tall legend={moneyLegend}>
                <Line data={trendChartData} options={chartOptions} />
            </ChartBox>
        </div>
    );

    const renderCategories = () => (
        <div>
            <div className="chart-row">
                <div className="chart-section">
                    <h3>Category Distribution</h3>
                    <ChartBox>
                        <Doughnut data={categoryChartData} options={doughnutOptions} />
                    </ChartBox>
                </div>
                <div className="chart-section">
                    <h3>Category Details</h3>
                    <table className="category-table">
                        <thead>
                            <tr>
                                <th>Category</th>
                                <th>Total</th>
                                <th>Count</th>
                                <th>Share</th>
                            </tr>
                        </thead>
                        <tbody>
                            {categories.map((c) => (
                                <tr key={c.name}>
                                    <td>
                                        <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', backgroundColor: categoryColor(c.name), marginRight: 8 }}></span>
                                        {c.name}
                                    </td>
                                    <td>{formatCurrency(c.total)}</td>
                                    <td>{c.count}</td>
                                    <td>
                                        {c.percentage}%
                                        <div className="category-bar">
                                            <div className="category-bar-fill" style={{ width: `${c.percentage}%`, backgroundColor: categoryColor(c.name) }}></div>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );

    const renderInvestments = () => (
        <div>
            {investmentRateChart && (
                <>
                    <div className="stats-grid">
                        <div className="stat-card">
                            <div className="stat-label">Investment Rate</div>
                            <div className="stat-value" style={{ color: rateColor(investments.overallRate, investments.targetRate) }}>
                                {investments.overallRate}%
                            </div>
                            <div className="stat-sub">of all money out, {investments.monthsRated} completed months</div>
                        </div>
                        {investments.last3Rate !== null && (
                            <div className="stat-card">
                                <div className="stat-label">Last 3 Months</div>
                                <div className="stat-value" style={{ color: rateColor(investments.last3Rate, investments.targetRate) }}>
                                    {investments.last3Rate}%
                                </div>
                                {investments.prev3Rate !== null && (
                                    <div className="stat-sub">
                                        {rateChange(investments.last3Rate, investments.prev3Rate)} vs the 3 months before ({investments.prev3Rate}%)
                                    </div>
                                )}
                            </div>
                        )}
                        {investments.currentMonth && investments.currentMonth.rate !== null && (
                            <div className="stat-card">
                                <div className="stat-label">{investments.currentMonth.label} so far</div>
                                <div className="stat-value" style={{ color: rateColor(investments.currentMonth.rate, investments.targetRate) }}>
                                    {investments.currentMonth.rate}%
                                </div>
                                <div className="stat-sub">
                                    {formatCurrency(investments.currentMonth.invested)} invested of {formatCurrency(investments.currentMonth.invested + investments.currentMonth.spent)}
                                </div>
                            </div>
                        )}
                    </div>
                    <div className="chart-section">
                        <h3>Investment Rate by Month</h3>
                        <p className="stat-sub" style={{ margin: '0 0 10px' }}>
                            Share of each month's money out that went to Investments. {investments.monthsAtTarget} of {investments.monthsRated} months
                            reached the {investments.targetRate}% guide{investments.bestMonth ? ` · best: ${investments.bestMonth.label} (${investments.bestMonth.rate}%)` : ''}.
                        </p>
                        <ChartBox legend={[{ label: 'Investment rate', color: INVESTED }, { label: `${investments.targetRate}% guide`, color: GUIDE, line: true }]}>
                            <Bar data={investmentRateChart} options={investmentRateOptions} />
                        </ChartBox>
                    </div>
                </>
            )}
            <div className="stats-grid">
                <div className="stat-card">
                    <div className="stat-label">Total Invested</div>
                    <div className="stat-value">{formatCurrency(investments.totalInvested)}</div>
                </div>
                <div className="stat-card">
                    <div className="stat-label">Avg Monthly</div>
                    <div className="stat-value">{formatCurrency(Math.round(investments.avgMonthly))}</div>
                </div>
                {investments.growthRate !== null && (
                    <div className="stat-card">
                        <div className="stat-label">Growth Rate</div>
                        <div className="stat-value" style={{ color: investments.growthRate >= 0 ? '#43e97b' : '#f5576c' }}>
                            {investments.growthRate > 0 ? '+' : ''}{investments.growthRate}%
                        </div>
                        <div className="stat-sub">Recent 3mo vs Previous 3mo</div>
                    </div>
                )}
            </div>
            <div className="chart-section">
                <h3>Investment Trend</h3>
                <ChartBox>
                    <Line data={investmentTrendData} options={chartOptions} />
                </ChartBox>
            </div>
        </div>
    );

    const renderHealth = () => {
        if (healthScore.score === null) return <div className="no-data-msg">Need at least 2 completed months for health score.</div>;
        const { score, breakdown, maxBreakdown, grade } = healthScore;
        const bars = [
            { label: 'Investment Rate', value: breakdown.investmentScore, max: (maxBreakdown && maxBreakdown.investmentScore) || 30, color: '#43e97b' },
            { label: 'Spending Consistency', value: breakdown.consistencyScore, max: (maxBreakdown && maxBreakdown.consistencyScore) || 25, color: '#4facfe' },
            { label: 'Expense Trend', value: breakdown.trendScore, max: (maxBreakdown && maxBreakdown.trendScore) || 25, color: '#fee140' },
            { label: 'Investment Growth', value: breakdown.investGrowthScore, max: (maxBreakdown && maxBreakdown.investGrowthScore) || 20, color: '#fa709a' },
        ];

        return (
            <div className="chart-section">
                <h3>Financial Health Score</h3>
                <div className="health-score-container">
                    <div className="health-gauge" style={getHealthGaugeStyle(score)}>
                        <div className="health-gauge-inner">
                            <div className="health-score-value">{score}</div>
                            <div className={`health-grade grade-${grade}`}>Grade {grade}</div>
                        </div>
                    </div>
                    <div className="health-breakdown">
                        {bars.map((bar) => (
                            <div className="health-bar-item" key={bar.label}>
                                <div className="health-bar-label">
                                    <span>{bar.label}</span>
                                    <span>{bar.value}/{bar.max}</span>
                                </div>
                                <div className="health-bar-track">
                                    <div className="health-bar-fill" style={{ width: `${(bar.value / bar.max) * 100}%`, background: bar.color }}></div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        );
    };

    const renderInflationStat = (label, stats) => {
        if (!stats) return null;
        return (
            <div className="chart-section" style={{ marginBottom: 16 }}>
                <h3>{label}</h3>
                <div className="stats-grid">
                    <div className="stat-card">
                        <div className="stat-label">Average</div>
                        <div className="stat-value" style={{ color: stats.avg > 0 ? '#f5576c' : '#43e97b', fontSize: '1.2rem' }}>
                            {stats.avg > 0 ? '+' : ''}{stats.avg}%
                        </div>
                    </div>
                    <div className="stat-card">
                        <div className="stat-label">Median</div>
                        <div className="stat-value" style={{ color: stats.median > 0 ? '#f5576c' : '#43e97b', fontSize: '1.2rem' }}>
                            {stats.median > 0 ? '+' : ''}{stats.median}%
                        </div>
                    </div>
                    <div className="stat-card">
                        <div className="stat-label">Max Spike</div>
                        <div className="stat-value" style={{ fontSize: '1.2rem' }}>
                            {stats.max > 0 ? '+' : ''}{stats.max}%
                        </div>
                    </div>
                    <div className="stat-card">
                        <div className="stat-label">Max Drop</div>
                        <div className="stat-value" style={{ fontSize: '1.2rem' }}>
                            {stats.min > 0 ? '+' : ''}{stats.min}%
                        </div>
                    </div>
                </div>
            </div>
        );
    };

    const renderInflation = () => (
        <div>
            {/* Trend direction banner */}
            {inflation.expenseTrendDirection && (
                <div className="stat-card" style={{ marginBottom: 16, textAlign: 'center', borderColor: inflation.expenseTrendDirection === 'accelerating' ? 'rgba(245,87,108,0.3)' : 'rgba(67,233,123,0.3)' }}>
                    <div className="stat-label">Expense Inflation Trend</div>
                    <div className="stat-value" style={{ color: inflation.expenseTrendDirection === 'accelerating' ? '#f5576c' : '#43e97b', fontSize: '1.1rem' }}>
                        {inflation.expenseTrendDirection === 'accelerating' ? '▲ Accelerating' : '▼ Decelerating'}
                    </div>
                    <div className="stat-sub">Based on last 6 months</div>
                </div>
            )}

            {/* Overall Expense Inflation Stats */}
            {renderInflationStat('Overall Expense Inflation', inflation.expenseStats)}

            {/* Last 6 Months */}
            {renderInflationStat('Last 6 Months — Expense Inflation', inflation.last6 && inflation.last6.expense)}

            {/* Last 12 Months */}
            {renderInflationStat('Last 12 Months — Expense Inflation', inflation.last12 && inflation.last12.expense)}

            {/* Investment inflation stats if available */}
            {inflation.investmentStats && renderInflationStat('Overall Investment Inflation', inflation.investmentStats)}

            {/* Monthly MoM Table */}
            <div className="chart-section">
                <h3>Monthly Inflation (MoM % Change)</h3>
                {inflation.monthly.length > 0 ? (
                    <table className="inflation-table">
                        <thead>
                            <tr>
                                <th>Month</th>
                                <th>Expense Change</th>
                                <th>Investment Change</th>
                            </tr>
                        </thead>
                        <tbody>
                            {[...inflation.monthly].reverse().map((m, i) => (
                                <tr key={i}>
                                    <td>{m.label}</td>
                                    <td className={m.expenseChange > 0 ? 'positive-change' : 'negative-change'}>
                                        {m.expenseChange !== null ? `${m.expenseChange > 0 ? '+' : ''}${m.expenseChange}%` : '—'}
                                    </td>
                                    <td className={m.investmentChange > 0 ? 'positive-change' : (m.investmentChange < 0 ? 'negative-change' : '')}>
                                        {m.investmentChange !== null ? `${m.investmentChange > 0 ? '+' : ''}${m.investmentChange}%` : '—'}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : <div className="no-data-msg">Need at least 2 completed months.</div>}
            </div>

            {/* Yearly YoY Table */}
            <div className="chart-section">
                <h3>Yearly Inflation (YoY % Change — Pro-Rata Annualized)</h3>
                {inflation.yearly.length > 0 ? (
                    <table className="inflation-table">
                        <thead>
                            <tr>
                                <th>Year</th>
                                <th>Expense Change</th>
                                <th>Investment Change</th>
                            </tr>
                        </thead>
                        <tbody>
                            {inflation.yearly.map((y, i) => (
                                <tr key={i}>
                                    <td>{y.label}</td>
                                    <td className={y.expenseChange > 0 ? 'positive-change' : 'negative-change'}>
                                        {y.expenseChange !== null ? `${y.expenseChange > 0 ? '+' : ''}${y.expenseChange}%` : '—'}
                                    </td>
                                    <td className={y.investmentChange > 0 ? 'positive-change' : (y.investmentChange < 0 ? 'negative-change' : '')}>
                                        {y.investmentChange !== null ? `${y.investmentChange > 0 ? '+' : ''}${y.investmentChange}%` : '—'}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : <div className="no-data-msg">Need at least 2 years of data.</div>}
            </div>
        </div>
    );

    const renderForecast = () => {
        if (!forecast) return <div className="no-data-msg">Not enough data for forecasting. Need at least 3 completed months.</div>;

        return (
            <div>
                <div className="stats-grid" style={{ marginBottom: 24 }}>
                    <div className="stat-card">
                        <div className="stat-label">Avg Monthly Expense</div>
                        <div className="stat-value">{formatCurrency(forecast.avgExpense)}</div>
                        <div className="stat-sub">Based on last 3 months</div>
                    </div>
                    <div className="stat-card">
                        <div className="stat-label">Avg Monthly Investment</div>
                        <div className="stat-value">{formatCurrency(forecast.avgInvestment)}</div>
                        <div className="stat-sub">Based on last 3 months</div>
                    </div>
                </div>
                <div className="forecast-grid">
                    <div className="forecast-card">
                        <h4>3-Month Forecast</h4>
                        {forecast.threeMonth.map((m, i) => (
                            <div className="forecast-month" key={i}>
                                <span>{m.label}</span>
                                <span>
                                    {formatCurrency(m.projectedExpense)} <small>spent</small>{' '}
                                    {formatCurrency(m.projectedInvestment)} <small>invested</small>
                                </span>
                            </div>
                        ))}
                        <div className="forecast-month" style={{ borderTop: '1px solid rgba(255,255,255,0.15)', marginTop: 8, paddingTop: 12, fontWeight: 700 }}>
                            <span>3-Mo Total</span>
                            <span>{formatCurrency(forecast.threeMonth.reduce((s, m) => s + m.projectedTotal, 0))}</span>
                        </div>
                    </div>
                    <div className="forecast-card">
                        <h4>6-Month Forecast</h4>
                        {forecast.sixMonth.map((m, i) => (
                            <div className="forecast-month" key={i}>
                                <span>{m.label}</span>
                                <span>
                                    {formatCurrency(m.projectedExpense)} <small>spent</small>{' '}
                                    {formatCurrency(m.projectedInvestment)} <small>invested</small>
                                </span>
                            </div>
                        ))}
                        <div className="forecast-month" style={{ borderTop: '1px solid rgba(255,255,255,0.15)', marginTop: 8, paddingTop: 12, fontWeight: 700 }}>
                            <span>6-Mo Total</span>
                            <span>{formatCurrency(forecast.sixMonth.reduce((s, m) => s + m.projectedTotal, 0))}</span>
                        </div>
                    </div>
                </div>
            </div>
        );
    };

    const renderSavings = () => {
        if (!savings) return <div className="no-data-msg">No data available.</div>;

        return (
            <div>
                <div className="stats-grid">
                    <div className="stat-card">
                        <div className="stat-label">Overall Savings Rate</div>
                        <div className="stat-value">{savings.overallRate}%</div>
                        <div className="stat-sub">Investment / Total</div>
                    </div>
                    <div className="stat-card">
                        <div className="stat-label">Total Invested</div>
                        <div className="stat-value">{formatCurrency(savings.totalInvested)}</div>
                    </div>
                    <div className="stat-card">
                        <div className="stat-label">Total Spent</div>
                        <div className="stat-value">{formatCurrency(savings.totalSpent)}</div>
                    </div>
                </div>
                <div className="chart-section">
                    <h3>Monthly Spending vs Investing</h3>
                    <ChartBox tall legend={moneyLegend}>
                        <Bar data={savingsChartData} options={stackedOptions} />
                    </ChartBox>
                </div>
            </div>
        );
    };

    const renderEmergency = () => {
        if (!emergencyFund) return <div className="no-data-msg">Need at least 2 completed months for emergency fund calculation.</div>;

        return (
            <div className="chart-section">
                <h3>6-Month Emergency Fund (Inflation Adjusted)</h3>
                <div className="emergency-fund-card">
                    <div className="ef-item">
                        <div className="ef-value">{formatCurrency(emergencyFund.avgMonthlyExpense)}</div>
                        <div className="ef-label">Avg Monthly Expense</div>
                    </div>
                    <div className="ef-item">
                        <div className="ef-value">{emergencyFund.monthlyInflationRate}%</div>
                        <div className="ef-label">Avg Monthly Inflation</div>
                    </div>
                    <div className="ef-item">
                        <div className="ef-value">{formatCurrency(emergencyFund.baselineEmergencyFund)}</div>
                        <div className="ef-label">Baseline (No Inflation)</div>
                    </div>
                    <div className="ef-item ef-highlight">
                        <div className="ef-value" style={{ color: '#667eea' }}>{formatCurrency(emergencyFund.adjustedEmergencyFund)}</div>
                        <div className="ef-label">Inflation-Adjusted Fund</div>
                    </div>
                    <div className="ef-item">
                        <div className="ef-value" style={{ color: '#fa709a' }}>{formatCurrency(emergencyFund.inflationImpact)}</div>
                        <div className="ef-label">Inflation Impact</div>
                    </div>
                </div>
            </div>
        );
    };

    const tabContent = {
        overview: renderOverview,
        trend: renderTrend,
        categories: renderCategories,
        investments: renderInvestments,
        health: renderHealth,
        inflation: renderInflation,
        forecast: renderForecast,
        savings: renderSavings,
        emergency: renderEmergency,
    };

    const tabs = (
        <div className="analysis-tabs" ref={tabsRef} role="tablist" aria-label="Financial analysis sections">
            {TABS.map((tab) => (
                <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab.key}
                    className={`analysis-tab ${activeTab === tab.key ? 'active' : ''}`}
                    onClick={() => setActiveTab(tab.key)}
                >
                    {tab.label}
                </button>
            ))}
        </div>
    );

    return (
        <Shell onClose={onClose} tabs={tabs}>
            <div className="analysis-content" key={activeTab}>
                {tabContent[activeTab] ? tabContent[activeTab]() : null}
            </div>
        </Shell>
    );
};

export default ExpenseAnalysis;
