/**
 * /api/discover — the page an AI writes for the user (functions/discover.js says what one is made of).
 *
 *   GET    /                        the newest page, unread stories from the days before, settings
 *   GET    /home                    the little of it the Home card needs
 *   GET    /pages, GET /pages/:id   earlier pages, and one of them
 *   GET    /brief                   what an AI should know before it writes
 *   POST   /pages                   an agent publishes a page
 *   PUT    /settings                { interests, leaveOut, morning }         user only, as all below
 *   POST   /write { about }         NoteIt's own AI writes one; GET / says `writing` meanwhile
 *   POST   /seen { ids }            these stories were on screen
 *   POST   /stories/:id/open | feedback { feedback } | save
 *   DELETE /pages/:id
 */
const express = require("express");
const mongoose = require("mongoose");
const { Note, NoteAccess } = require("../config/models");
const { DiscoverPage, DiscoverProfile } = require("../config/agentModels");
const { protect } = require("../middleware/protect");
const { browserOnly, rejectCrossSite, requireJson, userRateLimit } = require("../middleware/browserSession");
const { agentName, agentOnly } = require("../middleware/agent");
const redis = require("../middleware/redis");
const { cleanTopics, line, topicsFrom, noticed, unreadFrom } = require("../functions/discover");
const { pagesOf, withText, profileOf, briefOf, publish, addPictures, startWriting, isWriting, ownLeft } = require("../services/discover/pages");
const writer = require("../services/discover/writer");

const router = express.Router();

router.use(protect, rejectCrossSite, requireJson);
router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});
const writes = userRateLimit({ name: "discover_write", max: 240, windowSeconds: 60 });

const isId = (id) => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id);
const bad = (res, message, status = 400) => res.status(status).json({ message });
const h = (fn) => async (req, res) => {
    try {
        await fn(req, res);
    } catch (e) {
        console.error(`[discover] ${req.method} ${req.path} failed:`, e);
        if (!res.headersSent) res.status(500).json({ message: "Something went wrong. Try again." });
    }
};
router.param("id", (req, res, next, id) => (isId(id) ? next() : bad(res, "Not found", 404)));

const present = ({ _id, by, title, intro, createdAt, stories }) => ({ _id, by, title, intro, createdAt, stories });
const shown = (pages) => pages.filter((p) => !p.removed);

router.get("/", h(async (req, res) => {
    const user = req.user._id;
    await DiscoverProfile.updateOne({ user }, { $set: { lastVisit: new Date() } }, { upsert: true });
    const [profile, pages] = await Promise.all([profileOf(user), pagesOf(user)]);
    const [page = null] = shown(pages);
    if (page && !page.pictured) addPictures(page._id).catch((e) => console.error("[discover] pictures failed:", e && e.message));
    const [stories, unread] = await Promise.all([withText(page ? page.stories : []), withText(unreadFrom(pages, page && page._id))]);
    res.json({
        page: page && present({ ...page, stories }),
        unread,
        pages: shown(pages).length,
        settings: { interests: profile.interests, leaveOut: profile.leaveOut, morning: profile.morning },
        noticed: noticed(topicsFrom(pages), profile),
        writing: isWriting(profile),
        writeError: isWriting(profile) ? null : profile.writeError,
        // NoteIt's own AI: null when it isn't set up on this server, else how many more today.
        ownLeft: writer.isConfigured() ? ownLeft(profile) : null,
    });
}));

router.get("/home", h(async (req, res) => {
    const pages = await pagesOf(req.user._id);
    const [page = null] = shown(pages);
    if (!page) return res.json({ page: null, unread: 0 });
    const lead = page.stories.find((s) => s.size === "big") || page.stories[0];
    res.json({
        page: { _id: page._id, by: page.by, createdAt: page.createdAt, lead: { title: lead.title, topic: lead.topic, image: lead.image } },
        unread: page.stories.filter((s) => !s.seenAt).length + unreadFrom(pages, page._id).length,
    });
}));

router.get("/pages", h(async (req, res) => {
    const pages = shown(await pagesOf(req.user._id));
    res.json({
        pages: pages.map((p) => ({
            _id: p._id,
            by: p.by,
            createdAt: p.createdAt,
            title: p.title || p.stories[0].title,
            count: p.stories.length,
            unread: p.stories.filter((s) => !s.seenAt).length,
        })),
    });
}));

router.get("/pages/:id", h(async (req, res) => {
    const page = await DiscoverPage.findOne({ _id: req.params.id, user: req.user._id, removed: { $ne: true } }).lean();
    return page ? res.json({ page: present(page) }) : bad(res, "That page no longer exists", 404);
}));

// ─── AIs ───────────────────────────────────────────────────────────────────

router.get("/brief", h(async (req, res) => {
    res.json(await briefOf(req.user._id));
}));

router.post("/pages", agentOnly, writes, h(async (req, res) => {
    const user = req.user._id;
    const canOpen = async (ids) => {
        const [own, shared] = await Promise.all([
            Note.find({ _id: { $in: ids }, user }).select("_id").lean(),
            NoteAccess.find({ note: { $in: ids }, user, isActive: true }).select("note").lean(),
        ]);
        return new Set([...own.map((n) => String(n._id)), ...shared.map((a) => String(a.note))]);
    };
    const { page, leftOut, error, status } = await publish(user, req.body, agentName(req), canOpen);
    if (error) return bad(res, error, status);
    res.status(201).json({ page: present(page), leftOut });
}));

// ─── The user ──────────────────────────────────────────────────────────────

router.use(...browserOnly, writes);

router.put("/settings", h(async (req, res) => {
    const body = req.body || {};
    const set = {};
    if (body.interests !== undefined) set.interests = cleanTopics(body.interests);
    if (body.leaveOut !== undefined) set.leaveOut = cleanTopics(body.leaveOut);
    if (body.morning !== undefined) set.morning = body.morning === true;
    const { interests, leaveOut, morning } = await DiscoverProfile.findOneAndUpdate({ user: req.user._id }, { $set: set }, { new: true, upsert: true }).lean();
    res.json({ settings: { interests, leaveOut, morning } });
}));

router.post("/write", h(async (req, res) => {
    const { error, status } = await startWriting(req.user._id, { about: line(req.body.about, 120) });
    return error ? bad(res, error, status) : res.status(202).json({ writing: true });
}));

/** Update the stories with these ids on whichever pages they are; `when` keeps what is already set. */
async function markStories(user, ids, set, when = {}) {
    const wanted = ids.map((id) => new mongoose.Types.ObjectId(id));
    const cond = Object.fromEntries(Object.entries(when).map(([k, v]) => [`s.${k}`, v]));
    const { matchedCount } = await DiscoverPage.updateMany(
        { user, "stories._id": { $in: wanted } },
        { $set: Object.fromEntries(Object.entries(set).map(([k, v]) => [`stories.$[s].${k}`, v])) },
        { arrayFilters: [{ "s._id": { $in: wanted }, ...cond }] }
    );
    return matchedCount > 0;
}

router.post("/seen", h(async (req, res) => {
    const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).filter(isId).slice(0, 100);
    if (ids.length) await markStories(req.user._id, ids, { seenAt: new Date() }, { seenAt: null });
    res.json({ ok: true });
}));

router.post("/stories/:id/open", h(async (req, res) => {
    const now = new Date();
    await markStories(req.user._id, [req.params.id], { seenAt: now }, { seenAt: null });
    const found = await markStories(req.user._id, [req.params.id], { openedAt: now }, { openedAt: null });
    return found ? res.json({ ok: true }) : bad(res, "That story no longer exists", 404);
}));

router.post("/stories/:id/feedback", h(async (req, res) => {
    const feedback = req.body.feedback === undefined ? null : req.body.feedback;
    if (![null, "more", "less"].includes(feedback)) return bad(res, "feedback must be more, less or null");
    const found = await markStories(req.user._id, [req.params.id], { feedback });
    return found ? res.json({ feedback }) : bad(res, "That story no longer exists", 404);
}));

const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const paragraphs = (s) => String(s || "").split(/\n+/).filter(Boolean).map((p) => `<p>${escapeHtml(p)}</p>`).join("");

router.post("/stories/:id/save", h(async (req, res) => {
    const user = req.user._id;
    if (req.user.verified !== true) return bad(res, "Please verify your account"); // as POST /api/notes/create
    const page = await DiscoverPage.findOne({ user, "stories._id": req.params.id }).lean();
    if (!page) return bad(res, "That story no longer exists", 404);
    const s = page.stories.find((x) => String(x._id) === req.params.id);
    if (s.savedNote && (await Note.exists({ _id: s.savedNote, user }))) return res.json({ note: s.savedNote, existed: true });
    const note = await Note.create({
        user,
        title: s.type === "number" ? `${s.value} – ${s.title}` : s.title,
        category: "Discover",
        content:
            (s.by ? `<p>— ${escapeHtml(s.by)}</p>` : "") +
            paragraphs(s.summary) +
            paragraphs(s.body) +
            (s.source ? `<p>Source: <a href="${escapeHtml(s.source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.source.name)}</a></p>` : "") +
            `<p><em>${escapeHtml(`Written by ${page.by || "NoteIt's AI"} for Discover`)}</em></p>`,
    });
    await markStories(user, [req.params.id], { savedNote: note._id });
    // The cached note lists (routes/notes.js).
    await redis.v4.del([`cache:${user}:/api/notes`, `cache:${user}:/api/notes/archived`]).catch(() => {});
    res.status(201).json({ note: note._id });
}));

router.delete("/pages/:id", h(async (req, res) => {
    const { matchedCount } = await DiscoverPage.updateOne({ _id: req.params.id, user: req.user._id }, { $set: { removed: true } });
    return matchedCount ? res.json({ message: "Page removed" }) : bad(res, "That page no longer exists", 404);
}));

module.exports = router;
