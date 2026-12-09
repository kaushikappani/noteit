/**
 * The one running TelegramBot, shared by everything that talks to Telegram.
 *
 * middleware/telegramBot.js owns the polling instance (production only) and
 * registers it here. Everything else reads it lazily, so requiring any of
 * services/telegram/* never creates a bot or starts polling — a second poller
 * on the same token would steal updates from the real one.
 */
let bot = null;
let usernamePromise = null;

function setBot(instance) {
    bot = instance || null;
    usernamePromise = null;
}

/** The running bot, or null (dev, or no token). */
function getBot() {
    return bot;
}

const cleanUsername = (u) => {
    const s = String(u || "").trim().replace(/^@/, "");
    return /^[A-Za-z0-9_]{3,64}$/.test(s) ? s : null;
};

/**
 * The bot's @username (without the @), for t.me deep links. Asked of Telegram
 * once while the bot runs; otherwise TELEGRAM_BOT_USERNAME. null when neither.
 */
async function getBotUsername() {
    if (bot) {
        if (!usernamePromise) {
            usernamePromise = bot.getMe()
                .then((me) => cleanUsername(me && me.username))
                .catch(() => {
                    usernamePromise = null; // retry next time rather than caching a failure
                    return null;
                });
        }
        const fromApi = await usernamePromise;
        if (fromApi) return fromApi;
    }
    return cleanUsername(process.env.TELEGRAM_BOT_USERNAME);
}

module.exports = { setBot, getBot, getBotUsername };
