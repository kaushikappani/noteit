// Shared helpers for the Expenses page: formatting, colours, date maths and insights.
// Everything here is pure so components stay small.

export const INVESTMENTS = 'Investments';

// Categories offered by the Add Expense form.
export const KNOWN_CATEGORIES = ['Needs', 'Wants', 'Food', 'Investments', 'Others'];
// Categories that can have a monthly budget (the server accepts exactly these): Investments is
// money set aside, not spent.
export const BUDGET_CATEGORIES = KNOWN_CATEGORIES.filter((c) => c !== INVESTMENTS);

// ─── Income ───
// Money coming in, stored apart from expenses (/api/income). Savings rate = (income − spent) /
// income; Investments are not spending, so money invested counts as saved.
export const INCOME_CATEGORIES = ['Salary', 'Business', 'Interest & dividends', 'Refund', 'Gift', 'Other'];
// One colour for every income category: in lists it says "money in", next to the spend blue.
export const INCOME_COLOR = '#2bb683';
export const SAVINGS_TARGET = 20;

export const isIncome = (item) => !!item && item._kind === 'income';
export const amountOf = (income) => Number(income.amount) || 0;
export const sumAmount = (list) => list.reduce((s, i) => s + amountOf(i), 0);

/** null without income: a savings rate needs something to take a share of. */
export const savingsRate = (income, spent) => (income > 0 ? ((income - spent) / income) * 100 : null);
export const formatRate = (rate) => `${Math.round(rate) < 0 ? '−' : ''}${Math.abs(Math.round(rate))}%`;

// Category colours keep the hues the page always used (Food blue, Wants orange, Needs amber,
// Investments green, Others violet), stepped for the dark surface. Colour follows the category,
// never its rank.
const CATEGORY_COLORS = {
    Food: '#338ced',
    Wants: '#e76624',
    Needs: '#d28e05',
    Investments: '#0aac23',
    Others: '#9887ef',
};
const EXTRA_COLORS = ['#00a888', '#e24d8b', '#eb6263'];

export const categoryColor = (category) => {
    if (CATEGORY_COLORS[category]) return CATEGORY_COLORS[category];
    if (INCOME_CATEGORIES.includes(category)) return INCOME_COLOR;
    const name = String(category || '');
    let hash = 0;
    for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
    return EXTRA_COLORS[hash % EXTRA_COLORS.length];
};

export const categoryOf = (expense) => expense.category || 'Others';
export const isInvestment = (expense) => expense.category === INVESTMENTS;
export const costOf = (expense) => Number(expense.cost) || 0;
export const sumCost = (list) => list.reduce((s, e) => s + costOf(e), 0);

// ─── Chart ink (dark theme) ───
export const CHART = {
    current: '#338ced',
    previous: '#7d7d7d',
    muted: 'rgba(51, 140, 237, 0.38)',
    ink: 'rgba(255, 255, 255, 0.62)',
    grid: 'rgba(255, 255, 255, 0.07)',
    axis: 'rgba(255, 255, 255, 0.18)',
};

// ─── Money ───
const inr0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 });

export const formatINR = (n, decimals = false) => (decimals ? inr2 : inr0).format(Number(n) || 0);

const shortNumber = (x) => {
    const fixed = x >= 100 ? String(Math.round(x)) : x.toFixed(1);
    return fixed.replace(/\.0$/, '');
};

// Indian compact notation: ₹950, ₹12.5k, ₹3.4L, ₹1.2Cr
export const formatCompactINR = (n) => {
    const value = Number(n) || 0;
    const abs = Math.abs(value);
    const sign = value < 0 ? '-' : '';
    if (abs >= 1e7) return `${sign}₹${shortNumber(abs / 1e7)}Cr`;
    if (abs >= 1e5) return `${sign}₹${shortNumber(abs / 1e5)}L`;
    if (abs >= 1e3) return `${sign}₹${shortNumber(abs / 1e3)}k`;
    return `${sign}₹${Math.round(abs)}`;
};

// % change, or null when there is no base to compare against.
export const pctChange = (current, previous) => {
    if (!previous || previous <= 0) return null;
    return ((current - previous) / previous) * 100;
};

export const formatPct = (pct) => `${Math.abs(pct) >= 10 ? Math.round(Math.abs(pct)) : Math.abs(pct).toFixed(1).replace(/\.0$/, '')}%`;

// Largest amount the expense forms accept.
export const MAX_AMOUNT = 1e9;

/** Digits and one decimal point with at most two decimals; commas and spaces dropped. */
export const cleanAmount = (raw) => {
    let s = String(raw).replace(/[^\d.]/g, '');
    const dot = s.indexOf('.');
    if (dot !== -1) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '').slice(0, 2);
    return s.replace(/^0+(?=\d)/, '').slice(0, 13);
};

// ─── Dates (all in the browser's local time, matching the tz sent to the API) ───
export const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const WEEKDAYS_MON_FIRST = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAYS_LONG_MON_FIRST = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export const localTimezone = () => {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch (e) {
        return 'UTC';
    }
};

// YYYY-MM-DD in local time (toISOString() is UTC, which is "yesterday" before 05:30 IST).
export const localISODate = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const daysInMonth = (year, month) => new Date(year, month + 1, 0).getDate();
export const mondayIndex = (date) => (date.getDay() + 6) % 7;
export const weekdayLong = (index) => WEEKDAYS_LONG_MON_FIRST[index];

export const formatDay = (date) =>
    date.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

export const formatShortDate = (date) =>
    date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

// Where "now" sits relative to a given month: past, current (in progress) or future.
export const monthStatus = (year, month, today) => {
    const a = year * 12 + month;
    const b = today.getFullYear() * 12 + today.getMonth();
    if (a < b) return 'past';
    if (a > b) return 'future';
    return 'current';
};

// Days of the month that have happened (all of them for past months).
export const elapsedDays = (year, month, today) => {
    const status = monthStatus(year, month, today);
    if (status === 'past') return daysInMonth(year, month);
    if (status === 'future') return 0;
    return today.getDate();
};

// ─── Grouping ───
// Annotates each expense with its parsed date once, then buckets by month.
export const prepareYear = (expenses, year) => {
    const items = expenses
        .map((e) => ({ ...e, _date: new Date(e.date) }))
        .filter((e) => !Number.isNaN(e._date.getTime()) && e._date.getFullYear() === year)
        .sort((a, b) => b._date - a._date);

    const months = Array.from({ length: 12 }, () => ({ spent: 0, invested: 0, count: 0, items: [] }));
    items.forEach((e) => {
        const m = months[e._date.getMonth()];
        m.items.push(e);
        m.count += 1;
        if (isInvestment(e)) m.invested += costOf(e);
        else m.spent += costOf(e);
    });
    return { items, months };
};

// Income entries of one year, annotated like expenses (and marked _kind: 'income') so lists can
// mix them with expenses, then bucketed by month.
export const prepareIncome = (incomes, year) => {
    const items = (Array.isArray(incomes) ? incomes : [])
        .map((i) => ({ ...i, _kind: 'income', _date: new Date(i.date) }))
        .filter((i) => !Number.isNaN(i._date.getTime()) && i._date.getFullYear() === year)
        .sort((a, b) => b._date - a._date);

    const months = Array.from({ length: 12 }, () => ({ total: 0, count: 0, items: [] }));
    items.forEach((i) => {
        const m = months[i._date.getMonth()];
        m.items.push(i);
        m.count += 1;
        m.total += amountOf(i);
    });
    return { items, months, total: sumAmount(items) };
};

// Spend (non-investment) per category, largest first.
export const categoryTotals = (items) => {
    const map = {};
    items.forEach((e) => {
        if (isInvestment(e)) return;
        const c = categoryOf(e);
        if (!map[c]) map[c] = { category: c, total: 0, count: 0 };
        map[c].total += costOf(e);
        map[c].count += 1;
    });
    return Object.values(map).sort((a, b) => b.total - a.total);
};

// Spend per day of month: array indexed 1..days.
export const dailySpend = (items, year, month) => {
    const days = new Array(daysInMonth(year, month) + 1).fill(0);
    items.forEach((e) => {
        if (isInvestment(e)) return;
        days[e._date.getDate()] += costOf(e);
    });
    return days;
};

// Month-end projection at the current daily pace. Single big payments (rent, insurance, ...)
// are counted once instead of being extrapolated across the rest of the month.
export const projectMonth = (items, year, month, today) => {
    const spent = sumCost(items.filter((e) => !isInvestment(e)));
    const status = monthStatus(year, month, today);
    const total = daysInMonth(year, month);
    if (status !== 'current') return { spent, projected: spent, elapsed: elapsedDays(year, month, today), total };

    const elapsed = today.getDate();
    const oneOffThreshold = Math.max(1000, spent * 0.25);
    const oneOff = sumCost(items.filter((e) => !isInvestment(e) && costOf(e) >= oneOffThreshold));
    const pace = (spent - oneOff) / elapsed;
    return { spent, projected: spent + pace * (total - elapsed), elapsed, total };
};

// ─── Recurring payments ───
const MONTH_WORDS = /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t|tember)?|oct(ober)?|nov(ember)?|dec(ember)?)\b/g;

const normaliseDescription = (text) =>
    String(text || '')
        .toLowerCase()
        .replace(/[^a-z\s]/g, ' ')
        .replace(MONTH_WORDS, ' ')
        .replace(/\s+/g, ' ')
        .trim();

const median = (values) => {
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// Same description + category showing up about once a month, for a similar amount.
export const detectRecurring = (items, today) => {
    const groups = {};
    items.forEach((e) => {
        const key = normaliseDescription(e.description);
        if (!key) return;
        const id = `${key}|${categoryOf(e)}`;
        if (!groups[id]) groups[id] = [];
        groups[id].push(e);
    });

    const activeMonths = new Set(items.map((e) => e._date.getMonth())).size;
    const minMonths = activeMonths >= 3 ? 3 : 2;

    return Object.entries(groups)
        .map(([id, list]) => {
            const months = new Set(list.map((e) => e._date.getMonth()));
            if (months.size < minMonths || list.length / months.size > 1.5) return null;

            const amounts = list.map(costOf);
            const typical = median(amounts);
            const mean = amounts.reduce((s, a) => s + a, 0) / amounts.length;
            const spread = Math.sqrt(amounts.reduce((s, a) => s + (a - mean) ** 2, 0) / amounts.length);
            if (mean <= 0 || spread / mean > 0.35) return null;

            const latest = list.reduce((a, b) => (b._date > a._date ? b : a));
            const next = new Date(latest._date);
            next.setMonth(next.getMonth() + 1);
            const lastMonthIndex = today.getFullYear() * 12 + today.getMonth();
            const latestIndex = latest._date.getFullYear() * 12 + latest._date.getMonth();

            return {
                id,
                name: latest.description,
                category: categoryOf(latest),
                typical,
                fixed: spread / mean <= 0.05,
                months: months.size,
                lastDate: latest._date,
                nextDate: next > today ? next : null,
                // Still running if it was paid this month or last month.
                active: lastMonthIndex - latestIndex <= 1,
            };
        })
        .filter(Boolean)
        .sort((a, b) => b.typical - a.typical);
};

// ─── Weekday pattern ───
// Average spend per calendar day for each weekday (Mon..Sun), over the days of `year` so far.
export const weekdayAverages = (items, year, today) => {
    const totals = new Array(7).fill(0);
    const dayCounts = new Array(7).fill(0);
    items.forEach((e) => {
        if (!isInvestment(e)) totals[mondayIndex(e._date)] += costOf(e);
    });

    const start = new Date(year, 0, 1);
    const yearEnd = new Date(year, 11, 31);
    const end = today < yearEnd ? today : yearEnd;
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        dayCounts[mondayIndex(d)] += 1;
    }
    return totals.map((t, i) => (dayCounts[i] ? t / dayCounts[i] : 0));
};

// ─── Gmail drafts ───
// "income" drafts come from credit alerts (salary, interest, refunds) and are accepted into Income.
export const isIncomeDraft = (d) => !!d && d.kind === 'income';
export const draftTitle = (d) => d.merchant || d.description || (isIncomeDraft(d) ? 'Money received' : 'Unknown merchant');

export const draftDate = (d) => {
    const date = d.date ? new Date(d.date) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
};

/** ₹ like the rest of the page; another currency (a card used abroad) keeps its own code. */
export const formatDraftAmount = (d) => {
    const currency = String(d.currency || 'INR').toUpperCase();
    if (currency === 'INR') return formatINR(d.cost, true);
    try {
        return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(d.cost) || 0);
    } catch (e) {
        return `${currency} ${Number(d.cost) || 0}`;
    }
};
