/**
 * One sync of one user's Gmail:
 *
 *   list ids (10-day window) → drop ids the ledger already settled
 *   → headers → guard (mailbox state, Gmail-verified sender, OTP subject)
 *   → body → normalise → guard (OTP body, confusable script)
 *   → model → expense or income draft (or skip) → ledger
 *
 * Safety properties:
 *   - one run per user at a time (Redis lock with an owner token), at most
 *     MAX_CONCURRENT runs per process, a hard per-run deadline;
 *   - every write is conditional on the connection's `generation`, so a delink
 *     during a run wins and the run cleans up whatever it raced in;
 *   - logs carry user id, counts and error codes only — never subjects,
 *     bodies, addresses or tokens.
 */
const {
    GmailConnection, ExpenseDraft, GmailSeenMessage, ExpenseCorrection, Expenses, Income, User,
} = require("../../config/models");
const { getConfig, isConfigured } = require("./config");
const secretBox = require("./secretBox");
const googleOAuth = require("./googleOAuth");
const gmailFetch = require("./gmailFetch");
const guard = require("./guard");
const { prepareEmailText } = require("./emailText");
const model = require("./ml/model");
const { understand } = require("./ml/understand");
const { draftFrom, nameWords, thresholdsFrom } = require("./drafts");
const personalMemory = require("./personalMemory");
const redisOps = require("./redisOps");
const { GmailSyncError, describe } = require("./errors");

const DAY = 24 * 60 * 60 * 1000;
const LOCK_MS = 5 * 60 * 1000;
const DEADLINE_MS = 4 * 60 * 1000;
const MAX_CONCURRENT = 2;
const MAX_PROCESS_PER_RUN = 200;
const META_PARALLEL = 5;
const MAX_ATTEMPTS = 3;
const WINDOW_DAYS = 10;
const BACKFILL_DAYS = 7;
const DRAFT_TTL = 30 * DAY;
const LEDGER_TTL = 30 * DAY; // > WINDOW_DAYS, so an entry can't expire while its message is still listed
const MAX_MESSAGE_BYTES = 100 * 1024;

const lockKey = (uid) => `gmail_sync_lock:${uid}`;
// Set while a run waits for a free slot, so the UI keeps showing "Syncing…" until it really ran.
const queuedKey = (uid) => `gmail_sync_queued:${uid}`;

let active = 0;
const waiters = [];
async function withSlot(fn) {
    if (active >= MAX_CONCURRENT) await new Promise((resolve) => waiters.push(resolve));
    active += 1;
    try {
        return await fn();
    } finally {
        active -= 1;
        const next = waiters.shift();
        if (next) next();
    }
}

const stillLinked = (uid, generation) => GmailConnection.exists({ user: uid, generation, status: "active" });

async function wipeUserData(uid) {
    await Promise.all([
        ExpenseDraft.deleteMany({ user: uid }),
        GmailSeenMessage.deleteMany({ user: uid }),
        ExpenseCorrection.deleteMany({ user: uid }),
    ]);
}

/** After a run noticed it was delinked: drop what it wrote, and everything if no link remains. */
async function cleanupGeneration(uid, generation) {
    await ExpenseDraft.deleteMany({ user: uid, generation });
    if (!(await GmailConnection.exists({ user: uid }))) await wipeUserData(uid);
}

async function ledger(uid, sourceRef, outcome, { failedAttempt = false } = {}) {
    const update = { $set: { outcome, expiresAt: new Date(Date.now() + LEDGER_TTL) } };
    if (failedAttempt) update.$inc = { attempts: 1 };
    await GmailSeenMessage.updateOne({ user: uid, sourceRef }, update, { upsert: true });
}

async function checkInferenceCaps(uid, cfg) {
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const mine = await redisOps.incrWithin(`gmail_infer:${uid}:${day}`, 2 * 86400);
    const all = await redisOps.incrWithin(`gmail_infer:all:${day}`, 2 * 86400);
    if (mine > cfg.inferenceCapPerUserDay || all > cfg.inferenceCapGlobalDay) throw new GmailSyncError("inference_cap");
}

async function recordFatal(uid, generation, err) {
    const code = (err && err.code) || "error";
    if (code === "revoked") {
        await GmailConnection.updateOne({ user: uid, generation }, { $set: { status: "revoked", lastErrorCode: "revoked" } });
    } else {
        await GmailConnection.updateOne({ user: uid, generation }, { $set: { lastErrorCode: code }, $inc: { failures: 1 } });
    }
    return { failed: code };
}

const FATAL = new Set(["revoked", "client_misconfigured", "forbidden"]);

async function processMessage(uid, generation, gmail, meta, ctx) {
    const auth = guard.checkAuthenticity({ from: meta.from, authResults: meta.authResults, labelIds: meta.labelIds });
    if (!auth.ok || ctx.ignored.has(auth.fromDomain) || meta.sizeEstimate > MAX_MESSAGE_BYTES) return "skipped";
    // Subject-only OTP check before the body is even downloaded.
    if (guard.looksLikeOtp({ subject: meta.subject })) return "skipped";

    const text = prepareEmailText(await gmailFetch.getBodies(gmail, meta.id));
    if (!text.modelText || text.confusable) return "skipped";
    if (guard.looksLikeOtp({ subject: meta.subject, texts: [text.plain, text.html] })) return "skipped";

    await checkInferenceCaps(uid, ctx.cfg);
    const understood = await understand(text.modelText);
    // Debits → expense drafts, credits (salary, interest, refunds) → income drafts.
    const result = draftFrom(understood, {
        emailDate: new Date(meta.internalDate),
        senderDomain: auth.fromDomain,
        timeZone: ctx.cfg.timeZone,
        thresholds: ctx.thresholds,
        personal: ctx.memory.lookup(understood.embedding),
        text: text.modelText, // income category words only; never stored
        selfNames: ctx.selfNames,
    });
    if (!result.draft) return "skipped";

    // Accepted before (e.g. the user delinked and linked again): never draft it twice.
    if (await Expenses.exists({ user: uid, sourceRef: meta.id })) return "accepted";
    if (await Income.exists({ user: uid, sourceRef: meta.id })) return "accepted";
    if (!(await stillLinked(uid, generation))) throw new GmailSyncError("delinked");

    const fields = { ...result.draft, generation, expiresAt: new Date(Date.now() + DRAFT_TTL) };
    Object.keys(fields).forEach((k) => fields[k] === undefined && delete fields[k]);
    await ExpenseDraft.updateOne({ user: uid, sourceRef: meta.id }, { $setOnInsert: fields }, { upsert: true });
    return "drafted";
}

async function runSync(uid, reason) {
    const deadline = Date.now() + DEADLINE_MS;
    const cfg = getConfig();
    const conn = await GmailConnection.findOne({ user: uid, status: "active" }).select("+refreshToken");
    if (!conn) return { skipped: "not_connected" };
    const { generation } = conn;

    let refreshToken;
    try {
        refreshToken = secretBox.decrypt(conn.refreshToken, uid);
    } catch (_) {
        await GmailConnection.updateOne({ user: uid, generation }, { $set: { status: "error", lastErrorCode: "decrypt" } });
        return { failed: "decrypt" };
    }

    const gmail = googleOAuth.gmailForRefreshToken(refreshToken);
    const manifest = model.getManifest();
    const owner = await User.findById(uid).select("name").lean();
    const ctx = {
        cfg,
        thresholds: thresholdsFrom(manifest),
        memory: await personalMemory.loadMemory(uid, manifest.version),
        ignored: new Set(conn.ignoredSenders || []),
        // A credit from an account in the user's own name is a transfer, never an income draft.
        selfNames: nameWords(owner && owner.name),
    };

    const now = Date.now();
    const after = Math.max(conn.connectedAt.getTime() - BACKFILL_DAYS * DAY, now - WINDOW_DAYS * DAY);

    let ids;
    try {
        ids = await gmailFetch.listMessageIds(gmail, gmailFetch.buildQuery(after / 1000));
    } catch (err) {
        return recordFatal(uid, generation, err);
    }

    const seen = await GmailSeenMessage.find({ user: uid, sourceRef: { $in: ids } }).select("sourceRef outcome attempts").lean();
    const settled = new Set(seen.filter((s) => s.outcome !== "failed" || s.attempts >= MAX_ATTEMPTS).map((s) => s.sourceRef));
    const pending = ids.filter((id) => !settled.has(id));

    const stats = { listed: ids.length, pending: pending.length, drafted: 0, skipped: 0, accepted: 0, failed: 0 };

    // Headers first (cheap), a few at a time; then process oldest first.
    const metas = [];
    for (let i = 0; i < pending.length && Date.now() < deadline; i += META_PARALLEL) {
        const batch = pending.slice(i, i + META_PARALLEL);
        const results = await Promise.allSettled(batch.map((id) => gmailFetch.getMetadata(gmail, id)));
        for (let j = 0; j < results.length; j += 1) {
            const r = results[j];
            if (r.status === "fulfilled") {
                metas.push(r.value);
                continue;
            }
            if (FATAL.has(r.reason && r.reason.code)) return recordFatal(uid, generation, r.reason);
            if (r.reason && r.reason.code === "not_found") await ledger(uid, batch[j], "skipped");
            else {
                await ledger(uid, batch[j], "failed", { failedAttempt: true });
                stats.failed += 1;
            }
        }
    }
    metas.sort((a, b) => a.internalDate - b.internalDate);

    let processed = 0;
    for (const meta of metas) {
        if (Date.now() > deadline || processed >= MAX_PROCESS_PER_RUN) break;
        processed += 1;
        try {
            const outcome = await processMessage(uid, generation, gmail, meta, ctx);
            await ledger(uid, meta.id, outcome === "drafted" ? "drafted" : outcome === "accepted" ? "accepted" : "skipped");
            stats[outcome] += 1;
        } catch (err) {
            const code = err && err.code;
            if (code === "delinked") {
                await cleanupGeneration(uid, generation);
                return { aborted: "delinked" };
            }
            if (FATAL.has(code)) return recordFatal(uid, generation, err);
            if (code === "inference_cap") {
                stats.capped = true;
                break;
            }
            await ledger(uid, meta.id, "failed", { failedAttempt: true });
            stats.failed += 1;
            console.warn(`[gmail-expenses] message failed user=${uid}: ${describe(err)}`);
        }
    }

    const set = { lastSyncAt: new Date(), lastErrorCode: null, failures: 0 };
    if (secretBox.needsRotation(conn.refreshToken)) set.refreshToken = secretBox.encrypt(refreshToken, uid);
    await GmailConnection.updateOne({ user: uid, generation }, { $set: set });

    // A delink can race the last write; make sure nothing it should have removed survives.
    if (!(await stillLinked(uid, generation))) await cleanupGeneration(uid, generation);

    console.log(`[gmail-expenses] sync user=${uid} reason=${reason} ${JSON.stringify(stats)}`);
    return stats;
}

/**
 * Sync one user. Never throws; safe to fire and forget.
 * @returns {Promise<object>} stats, or { skipped | failed | aborted: code }
 */
async function syncUser(userId, { reason = "manual" } = {}) {
    const uid = String(userId);
    try {
        if (!isConfigured()) return { skipped: "disabled" };
        if (!model.isInstalled()) return { skipped: "model_unavailable" };
        await redisOps.putJson(queuedKey(uid), 1, LOCK_MS / 1000);
        return await withSlot(async () => {
            const lock = await redisOps.acquireLock(lockKey(uid), LOCK_MS);
            if (!lock) return { skipped: "already_running" };
            try {
                // The model is loaded only while syncs run (see ml/model.js use()).
                const run = await model.use(() => runSync(uid, reason));
                return run.ready ? run.value : { skipped: "model_unavailable" };
            } finally {
                await redisOps.releaseLock(lock).catch(() => {});
            }
        });
    } catch (err) {
        console.error(`[gmail-expenses] sync user=${uid} failed: ${describe(err)}`);
        return { failed: describe(err) };
    } finally {
        await redisOps.del(queuedKey(uid)).catch(() => {});
    }
}

async function isSyncing(userId) {
    const uid = String(userId);
    return (await redisOps.exists(lockKey(uid))) || (await redisOps.exists(queuedKey(uid)));
}

/** Every active link, one after another (each run is itself bounded). */
async function syncAllActive(reason) {
    if (!isConfigured() || !model.isInstalled()) return;
    const users = await GmailConnection.find({ status: "active" }).select("user").lean();
    for (const { user } of users) await syncUser(user, { reason });
}

module.exports = { syncUser, syncAllActive, isSyncing, wipeUserData, cleanupGeneration };
