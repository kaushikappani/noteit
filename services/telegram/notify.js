/**
 * Send a plain message to a user's linked Telegram chat.
 *
 * CONTRACT (other modules call this — keep the signature):
 *   notifyUser(userId, text, { buttons } = {}) → Promise<boolean>
 *     userId  — ObjectId or string
 *     text    — plain text (no Markdown parsing)
 *     buttons — optional inline keyboard rows: [[{ text, data }], ...] (callback_data ≤ 64 bytes)
 *   Resolves true when sent, false when the user has no linked chat, the bot is not
 *   running (it only runs in production), or sending failed. Never throws.
 *
 * Button presses arrive at the bot's callback_query handler (services/telegram/handlers.js);
 * a `data` prefix it doesn't know is acknowledged and otherwise ignored.
 */
const { getBot } = require("./botRef");
const { linkForUser } = require("./link");
const { inlineKeyboard, clip, describeError } = require("./util");

async function notifyUser(userId, text, opts = {}) {
    try {
        const bot = getBot();
        if (!bot || !userId || !text) return false;
        const link = await linkForUser(userId);
        if (!link) return false;
        const markup = inlineKeyboard(opts && opts.buttons);
        await bot.sendMessage(link.chatId, clip(text), markup ? { reply_markup: markup } : {});
        return true;
    } catch (err) {
        console.error("[telegram] notifyUser failed:", describeError(err));
        return false;
    }
}

module.exports = { notifyUser };
