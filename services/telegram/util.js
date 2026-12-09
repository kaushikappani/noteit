/**
 * Small helpers shared by the Telegram modules: formatting, inline keyboards,
 * and error descriptions that are safe to log.
 */
const mongoose = require("mongoose");
const moment = require("moment-timezone");

const TIME_ZONE = () => process.env.TIME_ZONE || "Asia/Kolkata";

// Telegram's limits.
const MAX_CALLBACK_BYTES = 64;
const MAX_MESSAGE_CHARS = 4096;

const isObjectId = (id) => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id) && mongoose.Types.ObjectId.isValid(id);

/**
 * [[{ text, data }], ...] → Telegram's reply_markup, or null when nothing is
 * left. Buttons whose callback data would exceed 64 bytes are dropped rather
 * than failing the whole message.
 */
function inlineKeyboard(rows) {
    if (!Array.isArray(rows)) return null;
    const keyboard = rows
        .map((row) => (Array.isArray(row) ? row : [row])
            .filter((b) => b && typeof b.text === "string" && b.text && typeof b.data === "string" && b.data
                && Buffer.byteLength(b.data, "utf8") <= MAX_CALLBACK_BYTES)
            .map((b) => ({ text: b.text.slice(0, 64), callback_data: b.data })))
        .filter((row) => row.length);
    return keyboard.length ? { inline_keyboard: keyboard } : null;
}

const clip = (text) => {
    const s = String(text);
    return s.length > MAX_MESSAGE_CHARS ? `${s.slice(0, MAX_MESSAGE_CHARS - 1)}…` : s;
};

/**
 * What went wrong, without the error object itself: node-telegram-bot-api
 * errors carry the request, whose URL contains the bot token.
 */
function describeError(err) {
    if (!err) return "unknown error";
    const body = err.response && err.response.body;
    if (body && body.description) return `${err.code || "ETELEGRAM"}: ${body.description}`;
    return `${err.name || "Error"}: ${err.message || ""}`.slice(0, 300);
}

/** "₹1,200" / "₹99.50" */
const formatAmount = (n) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** "Thu 10 Dec, 9:00 AM" — the year only when it isn't this year. */
function formatWhen(date, tz = TIME_ZONE()) {
    const m = moment(date).tz(tz);
    return m.format(m.year() === moment().tz(tz).year() ? "ddd D MMM, h:mm A" : "ddd D MMM YYYY, h:mm A");
}

/** "Today" / "Yesterday" / "Mon 7 Dec" for a YYYY-MM-DD expense date. */
function formatDay(ymd, tz = TIME_ZONE()) {
    const today = moment().tz(tz).format("YYYY-MM-DD");
    const yesterday = moment().tz(tz).subtract(1, "day").format("YYYY-MM-DD");
    if (ymd === today) return "Today";
    if (ymd === yesterday) return "Yesterday";
    const m = moment.tz(ymd, "YYYY-MM-DD", tz);
    return m.format(m.year() === moment().tz(tz).year() ? "ddd D MMM" : "ddd D MMM YYYY");
}

const REPEAT_LABELS = {
    daily: "every day",
    weekdays: "every weekday",
    weekly: "every week",
    monthly: "every month",
    yearly: "every year",
};

module.exports = {
    TIME_ZONE, MAX_CALLBACK_BYTES, isObjectId, inlineKeyboard, clip, describeError,
    formatAmount, formatWhen, formatDay, REPEAT_LABELS,
};
