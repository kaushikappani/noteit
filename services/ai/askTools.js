/**
 * Read-only tools for "Ask NoteIt" (POST /gpt/ai/ask). Every query is scoped to
 * the signed-in user; nothing here writes.
 *
 *   createAskTools(user, { webSearch }) → { declarations, execute(name, args) }
 *
 * execute() resolves to { response, sources }: `response` goes back to Gemini as
 * the functionResponse (kept small — the model pays for every character), and
 * `sources` are the chips shown under the answer. Sources marked `weak` only
 * survive if the answer actually mentions them (see pickSources in askNoteIt.js),
 * so a search that returned eight notes doesn't put eight chips under a reply
 * that talks about one.
 */
const mongoose = require("mongoose");
const moment = require("moment-timezone");
const cheerio = require("cheerio");
const { Note, NoteAccess, Expenses, Income, Remainder, Portfolio, EXPENSE_CATEGORIES } = require("../../config/models");

const TIME_ZONE = () => process.env.TIME_ZONE || "Asia/Kolkata";

const NOTE_TEXT_CAP = 6000;
const SNIPPET_CHARS = 220;
// Notes are scored in JS on their plain text, so the regex prefilter may over-fetch.
const SEARCH_CANDIDATES = 50;
const PAST_REMINDER_DAYS = 30;

const STOP_WORDS = new Set([
    "a", "an", "the", "my", "me", "i", "about", "of", "for", "and", "or", "to", "in", "on", "with",
    "note", "notes", "find", "what", "did", "is", "was", "any", "where", "which", "that", "this",
]);

const isObjectId = (id) => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id);
// Aggregations aren't cast by Mongoose, and req.user may come from the Redis cache with a string _id.
const toObjectId = (id) => new mongoose.Types.ObjectId(String(id));
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function clampInt(value, min, max, fallback) {
    const n = Math.floor(Number(value));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function cleanString(value, max = 200) {
    return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Note HTML (SunEditor) → readable plain text. Base64 images are dropped before parsing. */
function htmlToPlain(html) {
    if (!html) return "";
    let s = String(html);
    if (!/[<&]/.test(s)) return s.trim();
    s = s.replace(/\ssrc\s*=\s*(["'])data:[^"']*\1/gi, "").slice(0, 300000);
    const $ = cheerio.load(s);
    $("script,style,img,svg,iframe,object,video,audio,head,noscript").remove();
    $("br").replaceWith("\n");
    $("li").each((_, el) => { $(el).prepend("- "); });
    $("td,th").append(" | ");
    $("p,div,li,tr,h1,h2,h3,h4,h5,h6,blockquote,pre,ul,ol,table,section,article,hr").append("\n");
    return $.root().text()
        .replace(/ /g, " ")
        .replace(/[ \t\f\v]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function snippetAround(text, words) {
    const flat = text.replace(/\s+/g, " ").trim();
    if (!flat) return "";
    const lower = flat.toLowerCase();
    let at = -1;
    for (const w of words) {
        const i = lower.indexOf(w);
        if (i !== -1 && (at === -1 || i < at)) at = i;
    }
    if (at === -1 || flat.length <= SNIPPET_CHARS) return flat.slice(0, SNIPPET_CHARS) + (flat.length > SNIPPET_CHARS ? "…" : "");
    const start = Math.max(0, at - 70);
    const end = Math.min(flat.length, start + SNIPPET_CHARS);
    return (start > 0 ? "…" : "") + flat.slice(start, end) + (end < flat.length ? "…" : "");
}

// ─── Dates ───────────────────────────────────────────────────────────────

const DAY_FORMATS = ["YYYY-MM-DD", "YYYY-MM", "YYYY"];

/** A "YYYY-MM-DD" / "YYYY-MM" / "YYYY" in TIME_ZONE → { m, unit } or null. */
function parsePeriod(value) {
    const s = cleanString(value, 20);
    if (!s) return null;
    for (const f of DAY_FORMATS) {
        const m = moment.tz(s, f, true, TIME_ZONE());
        if (m.isValid()) return { m, unit: f === "YYYY" ? "year" : f === "YYYY-MM" ? "month" : "day" };
    }
    return null;
}

/**
 * [start, end) instants for an inclusive from/to range of local days.
 * Defaults to this month so far; a reversed range is swapped rather than refused.
 */
function resolveRange(from, to) {
    const now = moment.tz(TIME_ZONE());
    const f = parsePeriod(from);
    const t = parsePeriod(to);
    let start = f ? f.m.clone().startOf(f.unit) : now.clone().startOf("month");
    let end = t ? t.m.clone().endOf(t.unit) : now.clone().endOf("day");
    if (!f && t) start = end.clone().startOf("month");
    if (end.isBefore(start)) [start, end] = [end.clone().startOf("day"), start.clone().endOf("day")];
    const endExclusive = end.clone().add(1, "day").startOf("day");
    return {
        start: start.toDate(),
        end: endExclusive.toDate(),
        from: start.format("YYYY-MM-DD"),
        to: end.format("YYYY-MM-DD"),
        label: rangeLabel(start, end),
    };
}

function rangeLabel(start, end) {
    const wholeMonth = start.date() === 1 && start.isSame(end, "month")
        && (end.date() === end.clone().endOf("month").date() || end.isSame(moment.tz(TIME_ZONE()), "day"));
    if (wholeMonth) return start.format("MMM YYYY");
    if (start.format("MM-DD") === "01-01" && end.format("MM-DD") === "12-31" && start.isSame(end, "year")) return start.format("YYYY");
    if (start.isSame(end, "day")) return start.format("D MMM YYYY");
    if (start.isSame(end, "year")) return `${start.format("D MMM")} – ${end.format("D MMM YYYY")}`;
    return `${start.format("D MMM YYYY")} – ${end.format("D MMM YYYY")}`;
}

const localDay = (d) => (d ? moment(d).tz(TIME_ZONE()).format("YYYY-MM-DD") : null);
const localWhen = (d) => moment(d).tz(TIME_ZONE()).format("ddd, D MMM YYYY, h:mm A");

/** Case-insensitive exact category match; the known names are normalised to their stored spelling. */
function categoryFilter(category) {
    const c = cleanString(category, 40);
    if (!c) return null;
    const known = EXPENSE_CATEGORIES.find((k) => k.toLowerCase() === c.toLowerCase());
    return { name: known || c, regex: new RegExp(`^${escapeRegex(known || c)}$`, "i") };
}

// ─── Declarations (what Gemini sees) ─────────────────────────────────────

const DECLARATIONS = [
    {
        name: "search_notes",
        description: "Search the user's notes (their own and ones shared with them) by words in the title, text or labels. "
            + "Returns the best matches with a short snippet. Call with an empty query to list the most recently edited notes.",
        parameters: {
            type: "OBJECT",
            properties: {
                query: { type: "STRING", description: "Keywords to look for, e.g. \"goa trip packing\". Empty for recent notes." },
                limit: { type: "INTEGER", description: "How many notes to return, 1-15 (default 8)." },
            },
        },
    },
    {
        name: "get_note",
        description: "Read the full text of one note by its id (from search_notes). Use it when the snippet isn't enough to answer.",
        parameters: {
            type: "OBJECT",
            properties: { id: { type: "STRING", description: "The note id returned by search_notes." } },
            required: ["id"],
        },
    },
    {
        name: "expense_summary",
        description: "Totals of the user's expenses for a date range: spent vs invested, totals by category, by month, and the largest transactions, "
            + "plus income received, amount saved and savings rate (by month too). "
            + "Use for questions like \"how much did I spend on food this month\" or \"what's my savings rate this year\".",
        parameters: {
            type: "OBJECT",
            properties: {
                from: { type: "STRING", description: "First day, YYYY-MM-DD (inclusive). Defaults to the 1st of this month." },
                to: { type: "STRING", description: "Last day, YYYY-MM-DD (inclusive). Defaults to today." },
                category: { type: "STRING", description: "Optional single category: Needs, Wants, Food, Investments or Others." },
            },
        },
    },
    {
        name: "list_expenses",
        description: "List individual expense transactions in a date range, newest first, optionally filtered by category or by words in the description "
            + "(e.g. \"swiggy\", \"rent\"). Also returns the count and total of everything that matched.",
        parameters: {
            type: "OBJECT",
            properties: {
                from: { type: "STRING", description: "First day, YYYY-MM-DD (inclusive). Defaults to the 1st of this month." },
                to: { type: "STRING", description: "Last day, YYYY-MM-DD (inclusive). Defaults to today." },
                category: { type: "STRING", description: "Optional single category: Needs, Wants, Food, Investments or Others." },
                query: { type: "STRING", description: "Optional words to match in the description." },
                limit: { type: "INTEGER", description: "How many transactions to return, 1-50 (default 25)." },
            },
        },
    },
    {
        name: "get_reminders",
        description: "The user's reminders. scope \"upcoming\" = pending ones, soonest first (overdue ones are flagged); "
            + "\"past\" = fired or completed in the last 30 days, newest first.",
        parameters: {
            type: "OBJECT",
            properties: {
                scope: { type: "STRING", enum: ["upcoming", "past"], format: "enum", description: "upcoming or past (default upcoming)." },
            },
        },
    },
    {
        name: "get_portfolio",
        description: "The user's stock holdings (NSE symbols): quantity, average buy price, amount invested and weight. No live prices.",
        parameters: { type: "OBJECT", properties: {} },
    },
];

const WEB_SEARCH_DECLARATION = {
    name: "web_search",
    description: "Search the web (Google) for current or general information that is NOT in the user's own data: news, prices, facts, how-tos. "
        + "Returns a short grounded summary.",
    parameters: {
        type: "OBJECT",
        properties: { query: { type: "STRING", description: "What to search for." } },
        required: ["query"],
    },
};

// ─── Implementations ─────────────────────────────────────────────────────

async function sharedNoteIds(uid) {
    const access = await NoteAccess.find({ user: uid, isActive: true }).select("note").lean();
    return access.map((a) => a.note);
}

async function searchNotes(user, args) {
    const uid = toObjectId(user._id);
    const limit = clampInt(args.limit, 1, 15, 8);
    const query = cleanString(args.query, 200).toLowerCase();
    const words = [...new Set(query.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2 && !STOP_WORDS.has(w)))].slice(0, 6);

    const shared = await sharedNoteIds(uid);
    const scope = { $or: [{ user: uid }, { _id: { $in: shared } }] };
    let filter = scope;
    if (words.length) {
        const fields = words.flatMap((w) => {
            const rx = new RegExp(escapeRegex(w), "i");
            return [{ title: rx }, { content: rx }, { labels: rx }];
        });
        filter = { $and: [scope, { $or: fields }] };
    }

    const docs = await Note.find(filter)
        .sort({ updatedAt: -1 })
        .limit(words.length ? SEARCH_CANDIDATES : limit)
        .select("title content labels updatedAt archived user")
        .lean();

    const phrase = words.length > 1 ? words.join(" ") : "";
    const scored = docs.map((d) => {
        const text = htmlToPlain(d.content);
        const title = String(d.title || "").toLowerCase();
        const labels = (d.labels || []).join(" ").toLowerCase();
        const body = text.toLowerCase();
        let score = 0;
        for (const w of words) {
            if (title.includes(w)) score += 3;
            if (labels.includes(w)) score += 2;
            if (body.includes(w)) score += 1;
        }
        if (phrase && (title.includes(phrase) || body.includes(phrase))) score += 3;
        return { d, text, score };
    });

    // The regex prefilter also matches inside HTML markup; a note that only matched there scores 0.
    const hits = (words.length ? scored.filter((s) => s.score > 0) : scored)
        .sort((a, b) => b.score - a.score || new Date(b.d.updatedAt) - new Date(a.d.updatedAt))
        .slice(0, limit);

    const notes = hits.map(({ d, text }) => ({
        id: String(d._id),
        title: d.title || "Untitled",
        snippet: snippetAround(text, words),
        labels: (d.labels || []).slice(0, 8),
        updatedAt: localDay(d.updatedAt),
        shared: String(d.user) !== String(uid),
        archived: !!d.archived,
    }));

    return {
        response: { query, count: notes.length, notes },
        sources: notes.map((n) => ({ type: "note", id: n.id, title: n.title, weak: true })),
    };
}

async function getNote(user, args) {
    const id = cleanString(args.id, 40);
    if (!isObjectId(id)) return { response: { error: "That isn't a note id. Use search_notes to find the note first." } };
    const uid = toObjectId(user._id);
    const note = await Note.findById(id).select("title content labels updatedAt archived user").lean();
    let shared = false;
    if (note && String(note.user) !== String(uid)) {
        shared = !!(await NoteAccess.exists({ note: note._id, user: uid, isActive: true }));
        if (!shared) return { response: { error: "Note not found." } };
    }
    if (!note) return { response: { error: "Note not found." } };

    const text = htmlToPlain(note.content);
    const title = note.title || "Untitled";
    return {
        response: {
            id,
            title,
            labels: note.labels || [],
            updatedAt: localDay(note.updatedAt),
            shared,
            archived: !!note.archived,
            text: text.slice(0, NOTE_TEXT_CAP),
            truncated: text.length > NOTE_TEXT_CAP,
        },
        sources: [{ type: "note", id, title }],
    };
}

function expenseMatch(user, range, category, query) {
    const match = { user: toObjectId(user._id), isActive: true, date: { $gte: range.start, $lt: range.end } };
    const q = cleanString(query, 80);
    if (q) match.description = new RegExp(escapeRegex(q), "i");
    const pipeline = [
        { $match: match },
        // Old expenses without a category count as "Others", as on the expenses page.
        { $addFields: { cat: { $ifNull: ["$category", "Others"] } } },
    ];
    if (category) pipeline.push({ $match: { cat: category.regex } });
    return pipeline;
}

const expenseSource = (range, category) => ({
    type: "expenses",
    label: `Expenses · ${category ? `${category.name} · ` : ""}${range.label}`,
});

const isInvestment = (cat) => String(cat).toLowerCase() === "investments";

async function expenseSummary(user, args) {
    const tz = TIME_ZONE();
    const range = resolveRange(args.from, args.to);
    const category = categoryFilter(args.category);
    const inTz = (op) => ({ [op]: { date: "$date", timezone: tz } });

    const [[facets], [incomeFacets]] = await Promise.all([
        Expenses.aggregate([
            ...expenseMatch(user, range, category),
            {
                $facet: {
                    byCategory: [{ $group: { _id: "$cat", total: { $sum: "$cost" }, count: { $sum: 1 } } }, { $sort: { total: -1 } }],
                    byMonth: [{ $group: { _id: { y: inTz("$year"), m: inTz("$month"), cat: "$cat" }, total: { $sum: "$cost" } } }],
                    largest: [
                        { $sort: { cost: -1 } },
                        { $limit: 5 },
                        { $project: { _id: 0, cost: 1, description: 1, cat: 1, date: 1 } },
                    ],
                },
            },
        ]),
        // Income over the same range (a savings rate needs it). Not filtered by expense category.
        Income.aggregate([
            { $match: { user: toObjectId(user._id), isActive: true, date: { $gte: range.start, $lt: range.end } } },
            {
                $facet: {
                    byCategory: [{ $group: { _id: { $ifNull: ["$category", "Other"] }, total: { $sum: "$amount" }, count: { $sum: 1 } } }, { $sort: { total: -1 } }],
                    byMonth: [{ $group: { _id: { y: inTz("$year"), m: inTz("$month") }, total: { $sum: "$amount" } } }],
                },
            },
        ]),
    ]);

    const totals = { spent: 0, invested: 0, total: 0, count: 0 };
    const byCategory = (facets.byCategory || []).map((r) => {
        totals.total += r.total;
        totals.count += r.count;
        if (isInvestment(r._id)) totals.invested += r.total;
        else totals.spent += r.total;
        return { category: r._id, amount: round2(r.total), count: r.count };
    });

    const months = {};
    (facets.byMonth || []).forEach(({ _id, total }) => {
        const key = `${_id.y}-${String(_id.m).padStart(2, "0")}`;
        if (!months[key]) months[key] = { month: key, spent: 0, invested: 0, byCategory: {} };
        if (isInvestment(_id.cat)) months[key].invested += total;
        else months[key].spent += total;
        months[key].byCategory[_id.cat] = round2((months[key].byCategory[_id.cat] || 0) + total);
    });
    const income = { total: 0, count: 0 };
    const incomeByCategory = ((incomeFacets && incomeFacets.byCategory) || []).map((r) => {
        income.total += r.total;
        income.count += r.count;
        return { category: r._id, amount: round2(r.total), count: r.count };
    });
    ((incomeFacets && incomeFacets.byMonth) || []).forEach(({ _id, total }) => {
        const key = `${_id.y}-${String(_id.m).padStart(2, "0")}`;
        if (!months[key]) months[key] = { month: key, spent: 0, invested: 0, byCategory: {} };
        months[key].income = (months[key].income || 0) + total;
    });
    // Savings rate = share of income not spent; Investments are not spending, so they count as saved.
    const savingsRate = (inc, spent) => (inc > 0 ? Math.round(((inc - spent) / inc) * 1000) / 10 : null);

    const byMonth = Object.values(months)
        .sort((a, b) => a.month.localeCompare(b.month))
        .slice(-24)
        .map((m) => ({
            ...m,
            spent: round2(m.spent),
            invested: round2(m.invested),
            income: m.income ? round2(m.income) : undefined,
            savingsRatePct: !category && m.income ? savingsRate(m.income, m.spent) : undefined,
        }));

    // With a category filter, "spent" is that category only, so a savings rate would be wrong.
    const incomeSummary = income.count
        ? {
            total: round2(income.total),
            entries: income.count,
            byCategory: incomeByCategory,
            saved: category ? undefined : round2(income.total - totals.spent),
            savingsRatePct: category ? undefined : savingsRate(income.total, totals.spent),
        }
        : { total: 0, entries: 0, note: "No income recorded for this period, so there is no savings rate." };

    return {
        response: {
            from: range.from,
            to: range.to,
            category: category ? category.name : null,
            currency: "INR",
            totals: { spent: round2(totals.spent), invested: round2(totals.invested), total: round2(totals.total), transactions: totals.count },
            income: incomeSummary,
            byCategory,
            // One month is already the totals; repeating it only costs tokens.
            byMonth: byMonth.length > 1 ? byMonth : undefined,
            largest: (facets.largest || []).map((e) => ({
                date: localDay(e.date),
                description: String(e.description || "").slice(0, 80),
                category: e.cat,
                amount: round2(e.cost),
            })),
            note: "spent excludes the Investments category (money set aside, not spending). savingsRatePct = (income − spent) ÷ income, so invested money counts as saved.",
        },
        sources: totals.count || income.count ? [expenseSource(range, category)] : [],
    };
}

async function listExpenses(user, args) {
    const range = resolveRange(args.from, args.to);
    const category = categoryFilter(args.category);
    const limit = clampInt(args.limit, 1, 50, 25);
    const base = expenseMatch(user, range, category, args.query);

    const [rows, agg] = await Promise.all([
        Expenses.aggregate([
            ...base,
            { $sort: { date: -1, createdAt: -1 } },
            { $limit: limit },
            { $project: { _id: 0, cost: 1, description: 1, cat: 1, date: 1 } },
        ]),
        Expenses.aggregate([...base, { $group: { _id: null, total: { $sum: "$cost" }, count: { $sum: 1 } } }]),
    ]);
    const all = agg[0] || { total: 0, count: 0 };

    return {
        response: {
            from: range.from,
            to: range.to,
            category: category ? category.name : null,
            query: cleanString(args.query, 80) || null,
            currency: "INR",
            matched: all.count,
            matchedTotal: round2(all.total),
            shown: rows.length,
            expenses: rows.map((e) => ({
                date: localDay(e.date),
                description: String(e.description || "").slice(0, 100),
                category: e.cat,
                amount: round2(e.cost),
            })),
        },
        sources: all.count ? [expenseSource(range, category)] : [],
    };
}

async function getReminders(user, args) {
    const scope = args.scope === "past" ? "past" : "upcoming";
    const uid = toObjectId(user._id);
    const query = scope === "past"
        ? Remainder.find({ user: uid, expired: true, updatedAt: { $gte: new Date(Date.now() - PAST_REMINDER_DAYS * 864e5) } }).sort({ date: -1 })
        : Remainder.find({ user: uid, expired: false }).sort({ date: 1 });
    const list = await query.limit(30).populate("note", "title").lean();
    const now = Date.now();

    const reminders = list.map((r) => ({
        id: String(r._id),
        description: String(r.description || "").slice(0, 200),
        when: localWhen(r.date),
        date: localDay(r.date),
        repeat: r.repeat && r.repeat !== "none" ? r.repeat : undefined,
        overdue: scope === "upcoming" && new Date(r.date).getTime() < now ? true : undefined,
        note: r.note && r.note.title ? r.note.title : undefined,
    }));

    const sources = reminders.map((r) => ({ type: "reminder", id: r.id, label: r.description.slice(0, 60), match: r.description.slice(0, 40), weak: true }));
    // When the reply paraphrases every reminder, still link to the list once.
    if (reminders.length) sources.push({ type: "reminder", id: null, label: scope === "past" ? "Past reminders" : "Reminders", fallback: true });

    return { response: { scope, count: reminders.length, reminders }, sources };
}

async function getPortfolio(user) {
    const lots = await Portfolio.find({ user: toObjectId(user._id) }).select("symbol quantity price purchaseDate").lean();
    const bySymbol = {};
    for (const l of lots) {
        const s = bySymbol[l.symbol] || (bySymbol[l.symbol] = { symbol: l.symbol, quantity: 0, invested: 0, lots: 0, first: null, last: null });
        s.quantity += Number(l.quantity) || 0;
        s.invested += (Number(l.quantity) || 0) * (Number(l.price) || 0);
        s.lots += 1;
        const d = l.purchaseDate ? new Date(l.purchaseDate) : null;
        if (d && (!s.first || d < s.first)) s.first = d;
        if (d && (!s.last || d > s.last)) s.last = d;
    }
    const held = Object.values(bySymbol).filter((s) => s.quantity > 0);
    const totalInvested = held.reduce((sum, s) => sum + s.invested, 0);
    const holdings = held
        .sort((a, b) => b.invested - a.invested)
        .slice(0, 40)
        .map((s) => ({
            symbol: s.symbol,
            quantity: round2(s.quantity),
            avgPrice: round2(s.invested / s.quantity),
            invested: round2(s.invested),
            weightPct: totalInvested ? round2((s.invested / totalInvested) * 100) : 0,
            lots: s.lots,
            firstBought: localDay(s.first),
            lastBought: localDay(s.last),
        }));

    return {
        response: {
            currency: "INR",
            holdingsCount: held.length,
            totalInvested: round2(totalInvested),
            holdings,
            note: "Invested amounts are at purchase price. Live prices, current value and P&L are not available here (see the Portfolio page).",
        },
        sources: held.length ? [{ type: "portfolio", label: "Portfolio" }] : [],
    };
}

/**
 * @param {object} user  req.user (a Mongoose doc or the cached JSON with a string _id)
 * @param {{ webSearch?: (query: string) => Promise<{ response, sources }> }} [options]
 */
function createAskTools(user, { webSearch } = {}) {
    const impl = {
        search_notes: (a) => searchNotes(user, a),
        get_note: (a) => getNote(user, a),
        expense_summary: (a) => expenseSummary(user, a),
        list_expenses: (a) => listExpenses(user, a),
        get_reminders: (a) => getReminders(user, a),
        get_portfolio: () => getPortfolio(user),
    };
    const declarations = [...DECLARATIONS];
    if (webSearch) {
        impl.web_search = (a) => {
            const q = cleanString(a.query, 300);
            return q ? webSearch(q) : { response: { error: "query is required" } };
        };
        declarations.push(WEB_SEARCH_DECLARATION);
    }

    async function execute(name, args) {
        const fn = impl[name];
        if (!fn) return { response: { error: `Unknown tool ${name}` }, sources: [] };
        try {
            const out = await fn(args && typeof args === "object" ? args : {});
            return { response: out.response, sources: out.sources || [] };
        } catch (e) {
            console.error(`[ask] tool ${name} failed:`, e && e.message);
            return { response: { error: "That lookup failed. Try again or answer without it." }, sources: [] };
        }
    }

    return { declarations, execute };
}

module.exports = { createAskTools, htmlToPlain, resolveRange };
