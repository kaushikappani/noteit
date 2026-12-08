/**
 * Linking and delinking a user's Gmail.
 *
 * Link flow (authorization code + PKCE):
 *   startLink   → random `state` + PKCE verifier stored in Redis for 10 minutes
 *                 under sha256(state), bound to the user who started it.
 *   completeLink → the state is CONSUMED FIRST (atomic get+delete), then it must
 *                 belong to the same user. A code that lands in the wrong
 *                 browser can therefore never be redeemed by anyone.
 */
const { GmailConnection, ExpenseDraft } = require("../../config/models");
const { isConfigured } = require("./config");
const secretBox = require("./secretBox");
const googleOAuth = require("./googleOAuth");
const redisOps = require("./redisOps");
const sync = require("./sync");
const model = require("./ml/model");
const { describe } = require("./errors");
const { randomToken, sha256hex } = require("../../oauth/util");

const STATE_TTL_SECONDS = 600;
const stateKey = (state) => `gmail_oauth:${sha256hex(state)}`;

class LinkError extends Error {
    constructor(code, status = 400) {
        super(code);
        this.name = "LinkError";
        this.code = code;
        this.status = status;
    }
}

async function startLink(userId) {
    if (!isConfigured()) throw new LinkError("disabled", 503);
    const state = randomToken(32);
    const { verifier, challenge } = googleOAuth.createPkcePair();
    await redisOps.putJson(stateKey(state), { userId: String(userId), verifier }, STATE_TTL_SECONDS);
    return { url: googleOAuth.buildAuthUrl({ state, codeChallenge: challenge }) };
}

/** Revoke without waiting — the user shouldn't wait on Google to see the delink. */
function revokeInBackground(box, uid) {
    let token;
    try {
        token = secretBox.decrypt(box, uid);
    } catch (_) {
        return;
    }
    googleOAuth.revoke(token).catch(() => {});
}

async function completeLink(userId, { code, state }) {
    const uid = String(userId);
    if (!isConfigured()) throw new LinkError("disabled", 503);

    const pending = await redisOps.takeJson(stateKey(state));
    if (!pending || String(pending.userId) !== uid) throw new LinkError("invalid_state");

    let tokens;
    try {
        tokens = await googleOAuth.exchangeCode({ code, verifier: pending.verifier });
    } catch (err) {
        console.warn(`[gmail-expenses] code exchange failed user=${uid}: ${describe(err)}`);
        throw new LinkError("exchange_failed");
    }
    // Not revoked on refusal: the grant is shared per Google account, and revoking
    // here could cut off a link this same mailbox already has.
    if (!googleOAuth.hasExactScope(tokens.scope)) throw new LinkError("scope_denied");
    if (!tokens.refreshToken || !tokens.accessToken) throw new LinkError("no_refresh_token");

    let mailbox;
    try {
        mailbox = await googleOAuth.getMailbox(googleOAuth.gmailForAccessToken(tokens.accessToken));
    } catch (err) {
        console.warn(`[gmail-expenses] profile lookup failed user=${uid}: ${describe(err)}`);
        throw new LinkError("exchange_failed");
    }

    if (await GmailConnection.exists({ mailbox, user: { $ne: uid } })) throw new LinkError("mailbox_in_use", 409);

    const existing = await GmailConnection.findOne({ user: uid }).select("+refreshToken");
    const sameMailbox = !!existing && existing.mailbox === mailbox;

    const set = {
        mailbox,
        refreshToken: secretBox.encrypt(tokens.refreshToken, uid),
        status: "active",
        generation: randomToken(12),
        lastErrorCode: null,
        failures: 0,
    };
    if (!sameMailbox) Object.assign(set, { connectedAt: new Date(), lastSyncAt: null, ignoredSenders: [] });

    try {
        await GmailConnection.updateOne({ user: uid }, { $set: set }, { upsert: true });
    } catch (err) {
        if (err && err.code === 11000) throw new LinkError("mailbox_in_use", 409);
        throw err;
    }

    if (existing && !sameMailbox) {
        // A different mailbox replaced the old one: its drafts/ledger/memory go, and its grant is revoked.
        // (For the SAME mailbox, revoking would also kill the token we just stored.)
        await sync.wipeUserData(uid);
        revokeInBackground(existing.refreshToken, uid);
    }

    sync.syncUser(uid, { reason: "link" }).catch(() => {});
    return { mailbox };
}

/** One-click delink: revoke at Google (best effort, in the background) and delete everything. */
async function unlink(userId) {
    const uid = String(userId);
    const conn = await GmailConnection.findOne({ user: uid }).select("+refreshToken");
    if (conn) await GmailConnection.deleteOne({ _id: conn._id }); // from here on, no running sync can write
    await sync.wipeUserData(uid);
    if (conn) revokeInBackground(conn.refreshToken, uid);
    // A sync that was mid-message re-checks its generation and cleans up after itself;
    // this second pass covers anything written in the instant before that check.
    setTimeout(() => {
        GmailConnection.exists({ user: uid })
            .then((linked) => (linked ? null : sync.wipeUserData(uid)))
            .catch(() => {});
    }, 30000).unref();
    return { mailbox: conn ? conn.mailbox : null };
}

async function status(userId) {
    const uid = String(userId);
    const empty = { enabled: false, modelReady: false, connected: false, mailbox: null, status: null, lastSyncAt: null, syncing: false, pendingCount: 0 };
    if (!isConfigured()) return empty;

    // isInstalled() checks the files and pinned hash without loading the runtime.
    const modelReady = model.isInstalled();
    const [conn, pendingCount] = await Promise.all([
        GmailConnection.findOne({ user: uid }).select("mailbox status lastSyncAt").lean(),
        ExpenseDraft.countDocuments({ user: uid }),
    ]);
    return {
        ...empty,
        enabled: true,
        modelReady,
        connected: !!conn,
        mailbox: conn ? conn.mailbox : null,
        status: conn ? conn.status : null,
        lastSyncAt: conn && conn.lastSyncAt ? conn.lastSyncAt.toISOString() : null,
        syncing: conn ? await sync.isSyncing(uid) : false,
        pendingCount,
    };
}

async function addIgnoredSender(userId, domain) {
    if (!domain) return;
    await GmailConnection.updateOne(
        { user: String(userId), "ignoredSenders.199": { $exists: false } },
        { $addToSet: { ignoredSenders: String(domain).toLowerCase().slice(0, 253) } },
    );
}

module.exports = { startLink, completeLink, unlink, status, addIgnoredSender, LinkError };
