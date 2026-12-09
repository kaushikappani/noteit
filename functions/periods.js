/**
 * Year / timezone helpers shared by the expense and income routes, so "2026 in Asia/Kolkata" means
 * the same instants for both lists and the page's month totals line up.
 */
const moment = require("moment-timezone");

const DEFAULT_TIMEZONE = "UTC";

// The caller's IANA timezone (e.g. "Asia/Kolkata") decides where a year/month starts.
// Anything moment-timezone does not recognise falls back to `fallback` (UTC by default).
const resolveTimezone = (tz, fallback = DEFAULT_TIMEZONE) =>
    typeof tz === "string" && tz.length <= 64 && moment.tz.zone(tz) ? tz : fallback;

const parseYear = (value) => {
    if (!/^\d{4}$/.test(String(value))) return null;
    const year = Number(value);
    return year >= 1970 && year <= 2999 ? year : null;
};

// [start, end) of a calendar year in the given timezone, as UTC instants.
const yearRange = (year, tz) => ({
    start: moment.tz({ year, month: 0, date: 1 }, tz).toDate(),
    end: moment.tz({ year: year + 1, month: 0, date: 1 }, tz).toDate(),
});

module.exports = { resolveTimezone, parseYear, yearRange, DEFAULT_TIMEZONE };
