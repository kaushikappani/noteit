/**
 * The morning page: NoteIt's own AI writes one for everyone who switched it on. Off by default.
 *
 * It runs every 20 minutes between 6 and 11, not once at a set time: the host puts the server to
 * sleep when idle, and a single slot can be missed. Someone who already got a page today (from any
 * AI), or hasn't opened Discover for a week, is skipped.
 */
const schedule = require("node-schedule");
const { DiscoverPage, DiscoverProfile } = require("../../config/agentModels");
const { startWriting, today, timeZone } = require("./pages");
const writer = require("./writer");

const AWAY_MS = 7 * 24 * 60 * 60 * 1000;
let job = null;
let running = false;

/** Resolves to how many pages it wrote. */
async function run() {
    if (running) return 0;
    running = true;
    let written = 0;
    try {
        const profiles = await DiscoverProfile.find({ morning: true, lastVisit: { $gt: new Date(Date.now() - AWAY_MS) } }).select("user").lean();
        const day = today();
        for (const { user } of profiles) {
            if (await DiscoverPage.exists({ user, day })) continue;
            const { done } = await startWriting(user); // refuses past the daily limit, so failures can't repeat all morning
            if (done && (await done)) written++;
        }
    } catch (e) {
        console.error("[discover] morning pages failed:", (e && e.message) || e);
    } finally {
        running = false;
    }
    return written;
}

function start() {
    if (job || !writer.isConfigured()) return;
    job = schedule.scheduleJob("discover-morning", { rule: "*/20 6-10 * * *", tz: timeZone() }, run);
}

module.exports = { start, run };
