/**
 * Background sync every GMAIL_SYNC_INTERVAL_MIN minutes, plus one catch-up
 * pass shortly after boot — Render's free plan sleeps the process, so a slot
 * can simply be missed. The expense page also syncs on open when the last
 * sync is stale, which is what really guarantees fresh drafts.
 */
const schedule = require("node-schedule");
const { getConfig, isConfigured } = require("./config");

let job = null;
let running = false;

async function guarded(reason) {
    if (running) return;
    running = true;
    try {
        await require("./sync").syncAllActive(reason);
    } catch (err) {
        console.error(`[gmail-expenses] scheduled sync failed: ${(err && err.name) || "error"}`);
    } finally {
        running = false;
    }
}

function start() {
    const cfg = getConfig();
    if (job || !cfg.schedulerEnabled || !isConfigured()) return;
    const n = cfg.syncIntervalMin;
    const rule = n < 60 ? `*/${n} * * * *` : `0 */${Math.max(1, Math.round(n / 60))} * * *`;
    job = schedule.scheduleJob("gmail-expense-sync", rule, () => guarded("schedule"));
    setTimeout(() => guarded("boot"), 60 * 1000).unref();
    console.log(`[gmail-expenses] scheduler on (${rule})`);
}

function stop() {
    if (job) job.cancel();
    job = null;
}

module.exports = { start, stop };
