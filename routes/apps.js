/**
 * /api/apps — mini apps (functions/miniApps.js describes what one is made of).
 *
 *   GET    /                     the user's apps, each with its first totals
 *   GET    /:id                  the app, totals, chart and its newest entries
 *   GET    /:id/entries          ?form=&q=&from=&to=&skip=&limit=
 *   POST   /                     { name, icon, spec }   the user: live at once; an agent: a proposal
 *   PUT    /:id                  same body              the user: applied at once; an agent: a proposed change
 *   POST   /:id/approve | reject                        user only
 *   DELETE /:id                                         user only (the entries go with it)
 *   POST   /:id/entries, PUT /:id/entries/:entry, DELETE /:id/entries/:entry
 *
 * A layout change never touches entries: values of a field that left the layout stay stored and
 * come back if the field does.
 */
const express = require("express");
const moment = require("moment-timezone");
const { MiniApp, MiniAppEntry } = require("../config/agentModels");
const { protect } = require("../middleware/protect");
const { browserOnly, rejectCrossSite, requireJson, userRateLimit } = require("../middleware/browserSession");
const { isAgent, agentName } = require("../middleware/agent");
const { cleanSpec, typeConflict, cleanEntry, compute, validDay } = require("../functions/miniApps");

const router = express.Router();

const MAX_APPS = 50;
const MAX_ENTRIES = 20000;
const PAGE = 30;

router.use(protect, rejectCrossSite, requireJson);
router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});
const writes = userRateLimit({ name: "apps_write", max: 240, windowSeconds: 60 });

const isId = (id) => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id);
const bad = (res, message, status = 400) => res.status(status).json({ message });
const str = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const timeZone = () => (moment.tz.zone(process.env.TIME_ZONE || "") ? process.env.TIME_ZONE : "Asia/Kolkata");
const today = () => moment.tz(timeZone()).format("YYYY-MM-DD");

const h = (fn) => async (req, res) => {
    try {
        await fn(req, res);
    } catch (e) {
        console.error(`[apps] ${req.method} ${req.path} failed:`, e);
        if (!res.headersSent) res.status(500).json({ message: "Something went wrong. Try again." });
    }
};
router.param("id", (req, res, next, id) => (isId(id) ? next() : bad(res, "Not found", 404)));
router.param("entry", (req, res, next, id) => (isId(id) ? next() : bad(res, "Not found", 404)));

const present = (app) => {
    const { user, __v, ...rest } = app.toObject ? app.toObject() : app;
    return rest;
};
const presentEntry = (e) => ({ _id: e._id, form: e.form, date: e.date, values: e.values || {}, agent: e.agent, createdAt: e.createdAt });

const NEWEST = { date: -1, createdAt: -1 };
const allEntries = (app) => MiniAppEntry.find({ app: app._id }).sort(NEWEST).select("form date values").lean();
const findApp = (req) => MiniApp.findOne({ _id: req.params.id, user: req.user._id });
const gone = (res) => bad(res, "That app no longer exists", 404);

/** An emoji or two; anything that looks like text falls back to the puzzle piece. */
const cleanIcon = (v) => {
    const s = str(v, 16);
    return s && !/[a-z0-9<>&"']/i.test(s) ? s : "🧩";
};

/** name, icon and spec from a request. On an update, what isn't sent stays as it is. */
function layoutFrom(body, app = null) {
    const current = app && (app.spec ? { name: app.name, icon: app.icon, spec: app.spec } : app.pending);
    const name = body.name === undefined && current ? current.name : str(body.name, 40);
    if (!name) return { error: "Give the app a name" };
    const icon = body.icon === undefined && current ? current.icon : cleanIcon(body.icon);
    const { spec, error } = cleanSpec(body.spec === undefined && current ? current.spec : body.spec);
    if (error) return { error };
    const conflict = app && typeConflict(app.spec, spec);
    return conflict ? { error: conflict } : { layout: { name, icon, spec } };
}

router.get("/", h(async (req, res) => {
    const apps = await MiniApp.find({ user: req.user._id }).sort({ updatedAt: -1 }).lean();
    const day = today();
    const out = await Promise.all(apps.map(async (app) => {
        const base = { ...present(app), count: 0, stats: [] };
        if (!app.spec) return base;
        const entries = await allEntries(app);
        return { ...base, count: entries.length, lastDate: entries[0] ? entries[0].date : null, stats: compute({ ...app.spec, chart: null }, entries, day).stats.slice(0, 2) };
    }));
    res.json({ apps: out });
}));

router.get("/:id", h(async (req, res) => {
    const app = await findApp(req);
    if (!app) return gone(res);
    if (!app.spec) return res.json({ app: present(app), stats: [], chart: null, entries: [], total: 0 });
    const entries = await allEntries(app);
    const page = await MiniAppEntry.find({ app: app._id }).sort(NEWEST).limit(PAGE).lean();
    res.json({ app: present(app), ...compute(app.spec, entries, today()), entries: page.map(presentEntry), total: entries.length });
}));

router.get("/:id/entries", h(async (req, res) => {
    const app = await findApp(req);
    if (!app) return gone(res);
    const filter = { app: app._id };
    if (typeof req.query.form === "string" && req.query.form) filter.form = req.query.form;
    if (validDay(req.query.from)) filter.date = { ...filter.date, $gte: req.query.from };
    if (validDay(req.query.to)) filter.date = { ...filter.date, $lte: req.query.to };
    const skip = Math.max(parseInt(req.query.skip, 10) || 0, 0);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || PAGE, 1), 200);
    const q = str(req.query.q, 80).toLowerCase();
    if (q) {
        // The values are free-form, so the match runs here rather than in the database.
        const hits = (await MiniAppEntry.find(filter).sort(NEWEST).lean())
            .filter((e) => Object.values(e.values || {}).some((v) => String(v).toLowerCase().includes(q)));
        return res.json({ entries: hits.slice(skip, skip + limit).map(presentEntry), total: hits.length });
    }
    const [entries, total] = await Promise.all([MiniAppEntry.find(filter).sort(NEWEST).skip(skip).limit(limit).lean(), MiniAppEntry.countDocuments(filter)]);
    res.json({ entries: entries.map(presentEntry), total });
}));

router.post("/", writes, h(async (req, res) => {
    const { layout, error } = layoutFrom(req.body || {});
    if (error) return bad(res, error);
    if ((await MiniApp.countDocuments({ user: req.user._id })) >= MAX_APPS) return bad(res, `You can have at most ${MAX_APPS} apps`, 409);
    const agent = agentName(req);
    const app = await MiniApp.create({
        user: req.user._id,
        name: layout.name,
        icon: layout.icon,
        createdBy: agent,
        ...(agent
            ? { status: "proposed", pending: layout, pendingBy: agent, pendingNote: str(req.body.note, 500) }
            : { status: "active", spec: layout.spec }),
    });
    res.status(201).json({ app: present(app) });
}));

router.put("/:id", writes, h(async (req, res) => {
    const app = await findApp(req);
    if (!app) return gone(res);
    const { layout, error } = layoutFrom(req.body || {}, app);
    if (error) return bad(res, error);
    if (isAgent(req)) {
        app.set({ pending: layout, pendingBy: agentName(req), pendingNote: str(req.body.note, 500) });
        if (!app.spec) app.set({ name: layout.name, icon: layout.icon });
    } else {
        // The user's own edit goes live, and settles any proposal that was waiting.
        app.set({ ...layout, status: "active", pending: null, pendingBy: null, pendingNote: "" });
    }
    await app.save();
    res.json({ app: present(app) });
}));

router.post("/:id/approve", ...browserOnly, writes, h(async (req, res) => {
    const app = await findApp(req);
    if (!app) return gone(res);
    if (!app.pending) return bad(res, "There's nothing to approve", 409);
    // The proposal the user looked at, not one an agent swapped in since.
    if (req.body.updatedAt && new Date(req.body.updatedAt).getTime() !== app.updatedAt.getTime()) {
        return bad(res, "This proposal has changed. Look at it again before approving.", 409);
    }
    const conflict = typeConflict(app.spec, app.pending.spec);
    if (conflict) return bad(res, conflict, 409);
    app.set({ ...app.pending, status: "active", pending: null, pendingBy: null, pendingNote: "" });
    await app.save();
    res.json({ app: present(app) });
}));

router.post("/:id/reject", ...browserOnly, writes, h(async (req, res) => {
    const app = await findApp(req);
    if (!app) return gone(res);
    if (!app.spec) {
        await app.deleteOne();
        return res.json({ removed: true });
    }
    app.set({ pending: null, pendingBy: null, pendingNote: "" });
    await app.save();
    res.json({ app: present(app) });
}));

router.delete("/:id", ...browserOnly, writes, h(async (req, res) => {
    const app = await findApp(req);
    if (!app) return gone(res);
    await MiniAppEntry.deleteMany({ app: app._id });
    await app.deleteOne();
    res.json({ message: "App deleted" });
}));

// ─── Entries ───────────────────────────────────────────────────────────────

const pickDate = (body, fallback) => (body.date === undefined || body.date === null || body.date === "" ? fallback : validDay(body.date) ? body.date : null);

router.post("/:id/entries", writes, h(async (req, res) => {
    const app = await findApp(req);
    if (!app) return gone(res);
    if (!app.spec) return bad(res, "The user hasn't approved this app yet", 409);
    const body = req.body || {};
    const { error, form, values } = cleanEntry(app.spec, body);
    if (error) return bad(res, error);
    const date = pickDate(body, today());
    if (!date) return bad(res, "date must look like 2026-03-14");
    if ((await MiniAppEntry.countDocuments({ app: app._id })) >= MAX_ENTRIES) return bad(res, "This app is full", 409);
    const entry = await MiniAppEntry.create({ user: req.user._id, app: app._id, form, date, values, agent: agentName(req) });
    res.status(201).json({ entry: presentEntry(entry) });
}));

router.put("/:id/entries/:entry", writes, h(async (req, res) => {
    const app = await findApp(req);
    if (!app || !app.spec) return gone(res);
    const entry = await MiniAppEntry.findOne({ _id: req.params.entry, app: app._id });
    if (!entry) return bad(res, "That entry no longer exists", 404);
    const body = req.body || {};
    const { error, values } = cleanEntry(app.spec, { form: entry.form, values: body.values }, { values: entry.values || {} });
    if (error) return bad(res, error);
    const date = pickDate(body, entry.date);
    if (!date) return bad(res, "date must look like 2026-03-14");
    entry.set({ values, date });
    entry.markModified("values");
    await entry.save();
    res.json({ entry: presentEntry(entry) });
}));

router.delete("/:id/entries/:entry", writes, h(async (req, res) => {
    const app = await findApp(req);
    if (!app) return gone(res);
    const { deletedCount } = await MiniAppEntry.deleteOne({ _id: req.params.entry, app: app._id });
    return deletedCount ? res.json({ message: "Entry deleted" }) : bad(res, "That entry no longer exists", 404);
}));

module.exports = router;
