/**
 * /api/integrations/gmail — link, delink, status and manual sync.
 * Browser sessions only (no MCP tokens), JSON bodies only, no cross-site calls.
 */
const express = require("express");
const { protect } = require("../middleware/protect");
const { browserOnly, userRateLimit } = require("../middleware/browserSession");
const accounts = require("../services/gmailExpenses/accounts");
const sync = require("../services/gmailExpenses/sync");
const redisOps = require("../services/gmailExpenses/redisOps");
const { isConfigured } = require("../services/gmailExpenses/config");
const { describe } = require("../services/gmailExpenses/errors");
const { GmailConnection } = require("../config/models");

const router = express.Router();
router.use(protect, ...browserOnly);

const MESSAGES = {
    disabled: "Gmail linking isn't available right now.",
    invalid_state: "This link request expired or came from another session. Please try again.",
    exchange_failed: "Google didn't confirm the link. Please try again.",
    scope_denied: "Gmail read access wasn't granted, so nothing was linked.",
    no_refresh_token: "Google didn't grant ongoing access. Please try again.",
    mailbox_in_use: "This Gmail account is already linked to another noteit account.",
};

function fail(res, err, what) {
    if (err && err.name === "LinkError") {
        return res.status(err.status || 400).json({ message: MESSAGES[err.code] || "Could not link Gmail", code: err.code });
    }
    console.error(`[gmail-expenses] ${what} failed: ${describe(err)}`);
    return res.status(500).json({ message: "Something went wrong. Please try again." });
}

router.get("/status", async (req, res) => {
    try {
        return res.json(await accounts.status(req.user._id));
    } catch (err) {
        return fail(res, err, "status");
    }
});

router.post("/connect", userRateLimit({ name: "gmail_connect", max: 10, windowSeconds: 600 }), async (req, res) => {
    try {
        return res.json(await accounts.startLink(req.user._id));
    } catch (err) {
        return fail(res, err, "connect");
    }
});

const CODE_RE = /^[\x21-\x7e]{10,2048}$/;
const STATE_RE = /^[A-Za-z0-9_-]{20,128}$/;

router.post("/callback", userRateLimit({ name: "gmail_callback", max: 10, windowSeconds: 600 }), async (req, res) => {
    const { code, state } = req.body || {};
    if (typeof code !== "string" || typeof state !== "string" || !CODE_RE.test(code) || !STATE_RE.test(state)) {
        return res.status(400).json({ message: MESSAGES.invalid_state, code: "invalid_state" });
    }
    try {
        const { mailbox } = await accounts.completeLink(req.user._id, { code, state });
        return res.json({ connected: true, mailbox });
    } catch (err) {
        return fail(res, err, "callback");
    }
});

router.post("/sync", async (req, res) => {
    try {
        if (!isConfigured()) return res.status(503).json({ message: MESSAGES.disabled });
        const uid = String(req.user._id);
        if (!(await GmailConnection.exists({ user: uid, status: "active" }))) {
            return res.status(409).json({ message: "Gmail isn't linked." });
        }
        const gate = await redisOps.cooldown(`gmail_sync_cd:${uid}`, 120);
        if (!gate.ok) {
            res.set("Retry-After", String(gate.retryAfter));
            return res.status(429).json({ message: "Synced moments ago — try again shortly.", retryAfterSeconds: gate.retryAfter });
        }
        sync.syncUser(uid, { reason: "manual" }).catch(() => {});
        return res.status(202).json({ started: true });
    } catch (err) {
        return fail(res, err, "sync");
    }
});

// One-click delink: revokes Google access and deletes the link, drafts and memory.
router.delete("/", userRateLimit({ name: "gmail_unlink", max: 20, windowSeconds: 600 }), async (req, res) => {
    try {
        const { mailbox } = await accounts.unlink(req.user._id);
        return res.json({ disconnected: true, mailbox });
    } catch (err) {
        return fail(res, err, "unlink");
    }
});

module.exports = router;
