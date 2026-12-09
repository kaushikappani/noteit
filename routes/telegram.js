/**
 * /api/integrations/telegram — link a Telegram chat to the account (quick
 * capture, reminders and budget alerts arrive there).
 *
 *   GET    /status     → { linked, username, linkedAt }
 *   POST   /link-code  {} → { code, deepLink, botUsername, expiresAt, instructions }
 *                      deepLink is https://t.me/<bot>?start=<code>, or null when the bot's
 *                      username isn't known (then send "/start <code>" to the bot by hand)
 *   DELETE /           → { linked: false }
 *
 * Browser sessions only (no MCP tokens), JSON bodies only, no cross-site calls:
 * an AI client must not be able to point the user's reminders at another chat.
 */
const express = require("express");
const { protect } = require("../middleware/protect");
const { browserOnly, userRateLimit } = require("../middleware/browserSession");
const { createLinkCode, linkStatus, unlinkUser } = require("../services/telegram/link");
const { getBot, getBotUsername } = require("../services/telegram/botRef");

const router = express.Router();
router.use(protect, ...browserOnly);

router.get("/status", async (req, res) => {
    try {
        return res.json(await linkStatus(req.user._id));
    } catch (err) {
        console.error("[telegram] status failed:", err && err.message);
        return res.status(500).json({ message: "Couldn't load your Telegram link. Please try again." });
    }
});

router.post("/link-code", userRateLimit({ name: "tg_link_code", max: 10, windowSeconds: 600 }), async (req, res) => {
    try {
        const { code, expiresAt } = await createLinkCode(req.user._id);
        const botUsername = await getBotUsername();
        const deepLink = botUsername ? `https://t.me/${botUsername}?start=${code}` : null;
        return res.json({
            code,
            deepLink,
            botUsername,
            expiresAt,
            instructions: deepLink
                ? "Open the link and tap Start in Telegram. The code works once, for 10 minutes."
                : `Send "/start ${code}" to the noteit bot on Telegram. The code works once, for 10 minutes.`,
        });
    } catch (err) {
        console.error("[telegram] link-code failed:", err && err.message);
        return res.status(500).json({ message: "Couldn't start linking. Please try again." });
    }
});

router.delete("/", async (req, res) => {
    try {
        const removed = await unlinkUser(req.user._id);
        const bot = getBot();
        if (removed && bot) {
            // Let the chat know why it went quiet; best effort.
            bot.sendMessage(removed.chatId, "This chat was disconnected from noteit from the website. Link again any time from Profile → Telegram.")
                .catch(() => {});
        }
        return res.json({ linked: false });
    } catch (err) {
        console.error("[telegram] unlink failed:", err && err.message);
        return res.status(500).json({ message: "Couldn't disconnect Telegram. Please try again." });
    }
});

module.exports = router;
