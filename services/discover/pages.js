/**
 * Storing Discover pages, and having NoteIt's own AI write one. Shared by routes/discover.js and
 * the morning job.
 */
const moment = require("moment-timezone");
const { DiscoverPage, DiscoverProfile } = require("../../config/agentModels");
const { cleanPage, withoutRepeats, briefFrom } = require("../../functions/discover");
const writer = require("./writer");
const { withPictures } = require("./pictures");

const MAX_PAGES_A_DAY = 12; // from all AIs together
const OWN_PAGES_A_DAY = 3; // by NoteIt's own AI, failed ones too: each costs the owner searches and a long answer
const STALE_WRITE_MS = 5 * 60 * 1000; // a server restart can leave "writing" behind

const timeZone = () => (moment.tz.zone(process.env.TIME_ZONE || "") ? process.env.TIME_ZONE : "Asia/Kolkata");
const today = () => moment.tz(timeZone()).format("YYYY-MM-DD");

/** Newest first, without the stories' long text. They expire after 90 days, so this is everything NoteIt remembers. */
const pagesOf = (userId) => DiscoverPage.find({ user: userId }).sort({ createdAt: -1 }).select("-stories.body").lean();

/** The same stories with their long text, for the ones that are shown. */
async function withText(stories) {
    if (!stories.length) return stories;
    const pages = await DiscoverPage.find({ "stories._id": { $in: stories.map((s) => s._id) } }).select("stories._id stories.body").lean();
    const text = new Map(pages.flatMap((p) => p.stories.map((s) => [String(s._id), s.body])));
    return stories.map((s) => ({ ...s, body: text.get(String(s._id)) }));
}

const profileOf = (userId) => DiscoverProfile.findOneAndUpdate({ user: userId }, { $setOnInsert: { user: userId } }, { new: true, upsert: true }).lean();

const briefOf = async (userId) => briefFrom(await profileOf(userId), await pagesOf(userId), { today: today(), timeZone: timeZone() });

/**
 * Check a page and put it on the user's Discover.
 * @param {string|null} by  the agent; null = NoteIt's own AI
 * @param {(noteIds: string[]) => Promise<Set<string>>} [canOpen]  which of these notes the user can open
 * @returns {{ page, leftOut } | { error, status }}
 */
async function publish(userId, raw, by, canOpen) {
    const { page, error } = cleanPage(raw);
    if (error) return { status: 400, error };
    const noteIds = page.stories.filter((s) => s.note).map((s) => s.note);
    if (noteIds.length) {
        const allowed = canOpen ? await canOpen(noteIds) : new Set();
        const wrong = noteIds.find((id) => !allowed.has(id));
        if (wrong) return { status: 400, error: `There is no note ${wrong}. Use an id from get_notes.` };
    }
    const [profile, pages] = await Promise.all([profileOf(userId), pagesOf(userId)]);
    const day = today();
    if (pages.filter((p) => p.day === day).length >= MAX_PAGES_A_DAY) {
        return { status: 409, error: `Discover already has ${MAX_PAGES_A_DAY} pages for today. Write the next one tomorrow.` };
    }
    const { stories, leftOut } = withoutRepeats(page.stories, pages, profile.leaveOut);
    if (!stories.length) {
        return { status: 409, error: `Nothing new on this page: ${leftOut.slice(0, 5).map((s) => `“${s.title}”: ${s.reason}`).join("; ")}. Find other stories.` };
    }
    const saved = await DiscoverPage.create({ user: userId, day, by, title: page.title, intro: page.intro, stories: await withPictures(stories), pictured: true });
    if (profile.writeError) await DiscoverProfile.updateOne({ user: userId }, { $set: { writeError: null } }); // there is a page after all
    return { page: saved.toObject(), leftOut };
}

/** Look up the pictures of a page from before NoteIt did that. They show the next time it is opened. */
async function addPictures(pageId) {
    const page = await DiscoverPage.findOneAndUpdate({ _id: pageId, pictured: { $ne: true } }, { $set: { pictured: true } }).lean();
    if (!page) return;
    for (const { _id, image } of await withPictures(page.stories)) {
        if (image) await DiscoverPage.updateOne({ _id: pageId, "stories._id": _id }, { $set: { "stories.$.image": image } });
    }
}

const isWriting = (profile) => !!profile.writingAt && Date.now() - new Date(profile.writingAt).getTime() < STALE_WRITE_MS;
const ownLeft = (profile) => (writer.isConfigured() ? Math.max(0, OWN_PAGES_A_DAY - (profile.own && profile.own.day === today() ? profile.own.n : 0)) : 0);

/**
 * Have NoteIt's own AI write a page. Takes up to a minute, so it carries on after the request:
 * `done` resolves to true when a page came out, and the profile says how it went.
 * @returns {{ done: Promise<boolean> } | { error, status }}
 */
async function startWriting(userId, { about = "" } = {}) {
    if (!writer.isConfigured()) return { status: 503, error: "NoteIt's own AI isn't set up. Ask a connected AI app instead." };
    const profile = await profileOf(userId);
    if (isWriting(profile)) return { status: 409, error: "A page is already being written." };
    if (!ownLeft(profile)) {
        return { status: 429, error: `NoteIt's AI gets ${OWN_PAGES_A_DAY} tries a day, and today's are used up. Try again tomorrow, or ask a connected AI app.` };
    }
    const day = today();
    const n = profile.own.day === day ? profile.own.n : 0;
    // Only if nothing changed since it was read, so two taps can't start two.
    const lock = await DiscoverProfile.findOneAndUpdate(
        { user: userId, writingAt: profile.writingAt, "own.day": profile.own.day, "own.n": profile.own.n },
        { $set: { writingAt: new Date(), writeError: null, own: { day, n: n + 1 } } }
    );
    if (!lock) return { status: 409, error: "A page is already being written." };

    const work = async () => {
        let writeError = null;
        try {
            const raw = await writer.write(await briefOf(userId), about);
            const { error } = await publish(userId, raw, null);
            if (error) {
                console.error("[discover] page refused:", error);
                writeError = "There was nothing new to put on a page. Try again later, or add more interests.";
            }
        } catch (e) {
            console.error("[discover] writing failed:", (e && e.message) || e);
            writeError = "The page couldn't be written just now. Try again in a few minutes.";
        }
        await DiscoverProfile.updateOne({ user: userId }, { $set: { writingAt: null, writeError } });
        return !writeError;
    };
    return { done: work().catch((e) => { console.error("[discover]", e); return false; }) };
}

module.exports = { timeZone, today, pagesOf, withText, profileOf, briefOf, publish, addPictures, startWriting, isWriting, ownLeft };
