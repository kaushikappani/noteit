/**
 * Linking a Telegram chat to a noteit account.
 *
 * The website asks for a one-time code (createLinkCode); the user sends it to
 * the bot as `/start <code>` (normally by opening a t.me deep link) and the bot
 * calls consumeLinkCode + linkChat. Codes live in Redis for 10 minutes, work
 * once, and a user has at most one live code: asking again voids the last one.
 *
 * A chat links to one user and a user to one chat; linking again replaces.
 */
const crypto = require("crypto");
const { TelegramLink, User } = require("../../config/models");

const CODE_TTL_SECONDS = 10 * 60;
// t.me start parameters allow A-Z a-z 0-9 _ - (up to 64 chars).
const CODE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const codeKey = (code) => `tg:linkcode:${code}`;
const userCodeKey = (userId) => `tg:linkcode-of:${userId}`;

// GET and DEL in one step, so two chats racing with the same code can't both link.
// (Lua rather than GETDEL, which needs Redis 6.2.)
const GET_AND_DELETE = "local v = redis.call('GET', KEYS[1]) if v then redis.call('DEL', KEYS[1]) end return v";

// Lazy: requiring this module (the bot, a check script) must not open a Redis connection.
const redis = () => require("../../middleware/redis").v4;

async function createLinkCode(userId) {
    const uid = String(userId);
    const code = crypto.randomBytes(15).toString("base64url"); // 20 URL-safe chars, 120 bits
    const r = redis();
    const previous = await r.get(userCodeKey(uid));
    if (previous) await r.del(codeKey(previous));
    await r.set(codeKey(code), uid, { EX: CODE_TTL_SECONDS });
    await r.set(userCodeKey(uid), code, { EX: CODE_TTL_SECONDS });
    return { code, expiresAt: new Date(Date.now() + CODE_TTL_SECONDS * 1000) };
}

/** The user id the code was issued to, or null (unknown, expired, already used). Single-use. */
async function consumeLinkCode(code) {
    if (typeof code !== "string" || !CODE_RE.test(code)) return null;
    const r = redis();
    const uid = await r.sendCommand(["EVAL", GET_AND_DELETE, "1", codeKey(code)]);
    if (!uid) return null;
    r.del(userCodeKey(uid)).catch(() => {});
    return String(uid);
}

/**
 * Link `chatId` to the user. Returns { link, replacedChatId } — the user's
 * previous chat, if it was a different one, so the bot can tell it.
 */
async function linkChat(userId, chatId, username) {
    const chat = String(chatId);
    if (!(await User.exists({ _id: userId }))) return null;

    // The chat belongs to one account: linking it here takes it from whoever had it.
    await TelegramLink.deleteMany({ chatId: chat, user: { $ne: userId } });
    const previous = await TelegramLink.findOne({ user: userId }).select("chatId").lean();
    const link = await TelegramLink.findOneAndUpdate(
        { user: userId },
        { $set: { chatId: chat, username: username || "", linkedAt: new Date() } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    return { link, replacedChatId: previous && previous.chatId !== chat ? previous.chatId : null };
}

const linkForChat = (chatId) => TelegramLink.findOne({ chatId: String(chatId) }).lean();
const linkForUser = (userId) => TelegramLink.findOne({ user: userId }).lean();

/** Remove the chat's link. Returns the removed link, or null. */
const unlinkChat = (chatId) => TelegramLink.findOneAndDelete({ chatId: String(chatId) }).lean();
/** Remove the user's link. Returns the removed link, or null. */
const unlinkUser = (userId) => TelegramLink.findOneAndDelete({ user: userId }).lean();

async function linkStatus(userId) {
    const link = await linkForUser(userId);
    return link
        ? { linked: true, username: link.username || "", linkedAt: link.linkedAt }
        : { linked: false, username: null, linkedAt: null };
}

module.exports = {
    CODE_TTL_SECONDS, createLinkCode, consumeLinkCode, linkChat,
    linkForChat, linkForUser, unlinkChat, unlinkUser, linkStatus,
};
