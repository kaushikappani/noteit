/* Reminder time helpers. All times are the browser's local time; the API gets ISO (UTC) strings. */

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

const pad = (n) => String(n).padStart(2, "0");

/** "YYYY-MM-DDTHH:mm" for <input type="datetime-local"> (local time, no seconds). */
export const toLocalInput = (value) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** The datetime-local value as a Date (it is read as local time), or null. */
export const fromLocalInput = (value) => {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
};

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const at = (day, hours, minutes = 0) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes, 0, 0);

export const inOneHour = (now = new Date()) => {
    const d = new Date(now.getTime() + 60 * MINUTE);
    d.setSeconds(0, 0);
    return d;
};

export const tomorrowAt9 = (now = new Date()) => at(new Date(startOfDay(now).getTime() + DAY + 2 * 60 * MINUTE), 9);

/** Quick choices for the reminder sheet. "This evening" is 6 PM, or 8 PM once 6 has passed, and is left out late at night. */
export const quickTimes = (now = new Date()) => {
    const today = startOfDay(now);
    const options = [{ id: "hour", label: "In 1 hour", date: inOneHour(now) }];

    const six = at(today, 18);
    const eight = at(today, 20);
    if (now < six) options.push({ id: "evening", label: "This evening", date: six });
    else if (eight - now > 15 * MINUTE) options.push({ id: "evening", label: "This evening", date: eight });

    const tomorrow = tomorrowAt9(now);
    options.push({ id: "tomorrow", label: "Tomorrow", date: tomorrow });

    // Next Monday: never today; on a Sunday that is tomorrow, so it's skipped as a duplicate.
    const daysToMonday = ((8 - now.getDay()) % 7) || 7;
    const monday = at(new Date(today.getFullYear(), today.getMonth(), today.getDate() + daysToMonday), 9);
    if (monday.getTime() !== tomorrow.getTime()) options.push({ id: "monday", label: "Next Monday", date: monday });

    return options;
};

export const timeOnly = (d) => new Date(d).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** "Today, 6:00 PM" · "Tomorrow, 9:00 AM" · "Mon 14 Dec, 9:00 AM" · "14 Dec 2027, 9:00 AM" */
export const formatWhen = (value, now = new Date()) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    const day = startOfDay(d).getTime();
    const today = startOfDay(now).getTime();
    const time = timeOnly(d);
    if (day === today) return `Today, ${time}`;
    if (day === today + DAY) return `Tomorrow, ${time}`;
    if (day === today - DAY) return `Yesterday, ${time}`;
    if (Math.abs(day - today) < 180 * DAY || d.getFullYear() === now.getFullYear()) {
        return `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}, ${time}`;
    }
    return `${d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}, ${time}`;
};

/** Compact label for a note card's bell: "6:00 PM", "Tomorrow 9:00 AM", "Mon 9:00 AM", "14 Dec". */
export const formatShort = (value, now = new Date()) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    const day = startOfDay(d).getTime();
    const today = startOfDay(now).getTime();
    if (day === today) return timeOnly(d);
    if (day === today + DAY) return `Tomorrow ${timeOnly(d)}`;
    if (day > today && day < today + 7 * DAY) return `${d.toLocaleDateString([], { weekday: "short" })} ${timeOnly(d)}`;
    return d.toLocaleDateString([], { day: "numeric", month: "short" });
};

/** "in 45 min" · "in 3 hr" · "in 2 days" · "5 min ago" */
export const formatRelative = (value, now = new Date()) => {
    const diff = new Date(value).getTime() - now.getTime();
    const abs = Math.abs(diff);
    let text;
    if (abs < MINUTE) return diff >= 0 ? "now" : "just now";
    if (abs < 60 * MINUTE) text = `${Math.round(abs / MINUTE)} min`;
    else if (abs < DAY) {
        const h = Math.round(abs / (60 * MINUTE));
        text = `${h} hr`;
    } else {
        const days = Math.round(abs / DAY);
        text = days === 1 ? "1 day" : `${days} days`;
    }
    return diff >= 0 ? `in ${text}` : `${text} ago`;
};

/* ---------- place reminders ---------- */

/** Tied to a place rather than a time: rings on arrival (location: { name, lat, lng, radius, every }). */
export const isPlace = (reminder) => !!(reminder && reminder.location && typeof reminder.location.lat === "number");

export const RADIUS_OPTIONS = [
    { metres: 100, label: "100 m" },
    { metres: 250, label: "250 m" },
    { metres: 500, label: "500 m" },
    { metres: 1000, label: "1 km" },
];
export const DEFAULT_RADIUS = 200;

export const formatRadius = (metres) => {
    const m = Number(metres) || 0;
    return m >= 1000 ? `${(m / 1000).toFixed(m % 1000 ? 1 : 0)} km` : `${Math.round(m)} m`;
};

/** When a reminder rings, in words: "At Office" for a place reminder, else its time. */
export const reminderWhen = (reminder, now = new Date()) =>
    isPlace(reminder) ? `At ${reminder.location.name}` : formatWhen(reminder.date, now);

/** The compact form for a note card's bell: the place's name, or the short time. */
export const reminderShort = (reminder, now = new Date()) =>
    isPlace(reminder) ? reminder.location.name : formatShort(reminder.date, now);

/** Pending reminders in time order; place reminders (no time) at the end. */
export const byDue = (a, b) => {
    const t = (r) => (isPlace(r) || !r.date ? Infinity : new Date(r.date).getTime());
    return t(a) - t(b);
};

/** Great-circle distance in metres (haversine) — the in-app arrival check. */
export const distanceMetres = (lat1, lng1, lat2, lng2) => {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
};

/** Window event fired whenever a page changes reminders, so the arrival watcher reloads them. */
export const REMINDERS_CHANGED = "noteit:reminders-changed";
export const announceRemindersChanged = () => {
    try {
        window.dispatchEvent(new Event(REMINDERS_CHANGED));
    } catch (e) {
        // very old browsers: the watcher still refreshes when the app comes back to the front
    }
};

/** Pending reminders in display groups, soonest first. Empty groups are left out. */
export const groupPending = (reminders, now = new Date()) => {
    const today = startOfDay(now).getTime();
    const groups = [
        { id: "overdue", label: "Overdue", items: [] },
        { id: "place", label: "When you get there", items: [] },
        { id: "today", label: "Today", items: [] },
        { id: "tomorrow", label: "Tomorrow", items: [] },
        { id: "week", label: "This week", items: [] },
        { id: "later", label: "Later", items: [] },
    ];
    const byId = Object.fromEntries(groups.map((g) => [g.id, g]));
    [...reminders]
        .sort(byDue)
        .forEach((r) => {
            if (isPlace(r)) {
                byId.place.items.push(r);
                return;
            }
            const d = new Date(r.date);
            const day = startOfDay(d).getTime();
            if (d < now) byId.overdue.items.push(r);
            else if (day === today) byId.today.items.push(r);
            else if (day === today + DAY) byId.tomorrow.items.push(r);
            else if (day < today + 7 * DAY) byId.week.items.push(r);
            else byId.later.items.push(r);
        });
    return groups.filter((g) => g.items.length);
};

/* ---------- repeating reminders ---------- */

/** How a reminder can repeat: the API's values, with labels. */
export const REPEAT_OPTIONS = [
    { id: "none", label: "None" },
    { id: "daily", label: "Daily" },
    { id: "weekdays", label: "Weekdays" },
    { id: "weekly", label: "Weekly" },
    { id: "monthly", label: "Monthly" },
    { id: "yearly", label: "Yearly" },
];

export const isRepeating = (reminder) => !!reminder && !!reminder.repeat && reminder.repeat !== "none";

/** "Daily", "Weekdays", … — empty for a one-off. */
export const repeatLabel = (repeat) => {
    const option = repeat && repeat !== "none" && REPEAT_OPTIONS.find((o) => o.id === repeat);
    return option ? option.label : "";
};

const isWeekend = (d) => d.getDay() === 0 || d.getDay() === 6;

/** A "weekdays" reminder set for a Saturday or Sunday starts on the Monday after (as the server does). */
export const firstOccurrence = (value, repeat) => {
    const d = new Date(value);
    if (repeat !== "weekdays" || Number.isNaN(d.getTime())) return d;
    while (isWeekend(d)) d.setDate(d.getDate() + 1);
    return d;
};

const ordinal = (n) => {
    const tens = n % 100;
    if (tens >= 11 && tens <= 13) return `${n}th`;
    return `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th"}`;
};

/** "Every day at 9:00 AM" · "Mon–Fri at 9:00 AM" · "Every Monday at 9:00 AM" · "Every month on the 15th at 9:00 AM" … */
export const repeatSummary = (repeat, value) => {
    const d = new Date(value);
    if (!isRepeating({ repeat }) || Number.isNaN(d.getTime())) return "";
    const time = timeOnly(d);
    switch (repeat) {
        case "daily":
            return `Every day at ${time}`;
        case "weekdays":
            return `Mon–Fri at ${time}`;
        case "weekly":
            return `Every ${d.toLocaleDateString([], { weekday: "long" })} at ${time}`;
        case "monthly":
            // Shorter months get their last day instead.
            return `Every month on the ${ordinal(d.getDate())}${d.getDate() > 28 ? " (or the last day)" : ""} at ${time}`;
        case "yearly":
            return `Every year on ${d.toLocaleDateString([], { day: "numeric", month: "short" })} at ${time}`;
        default:
            return "";
    }
};

/* ---------- snoozing ---------- */

// The quick snoozes offered in the app; the ids are the API's presets (POST /:id/snooze).
export const SNOOZE_CHOICES = [
    { id: "10m", label: "10 min", long: "10 minutes" },
    { id: "1h", label: "1 hour", long: "1 hour" },
    { id: "tomorrow", label: "Tomorrow", long: "tomorrow morning" },
];
const SNOOZE_MINUTES = { "10m": 10, "15m": 15, "30m": 30, "1h": 60, "3h": 180 };

/** When a snooze preset ends: so many minutes from now, or 9:00 AM tomorrow. */
export const snoozeDate = (preset, now = new Date()) =>
    preset === "tomorrow" ? tomorrowAt9(now) : new Date(now.getTime() + (SNOOZE_MINUTES[preset] || 60) * MINUTE);

// How long after ringing a reminder still offers "snooze" at the top of the list.
export const JUST_RANG_MS = 2 * 60 * MINUTE;

/** Rang (fired) within the last JUST_RANG_MS. */
export const justRang = (reminder, now = new Date()) => {
    if (!reminder || !reminder.firedAt) return false;
    const ago = now.getTime() - new Date(reminder.firedAt).getTime();
    return ago >= -MINUTE && ago < JUST_RANG_MS;
};

/** Pending reminders per note id, soonest first (place reminders last). */
export const remindersByNote = (reminders) => {
    const map = {};
    reminders.forEach((r) => {
        const id = r.note && r.note._id;
        if (!id) return;
        (map[id] = map[id] || []).push(r);
    });
    Object.values(map).forEach((list) => list.sort(byDue));
    return map;
};

/**
 * Places used by existing reminders (pending and past), most recent first and without repeats,
 * offered as quick picks in the reminder sheet.
 */
export const recentPlaces = (...lists) => {
    const seen = new Set();
    const out = [];
    lists
        .flat()
        .filter(isPlace)
        .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0))
        .forEach((r) => {
            const key = `${r.location.name.toLowerCase()}|${r.location.lat.toFixed(3)},${r.location.lng.toFixed(3)}`;
            if (seen.has(key)) return;
            seen.add(key);
            out.push({ name: r.location.name, lat: r.location.lat, lng: r.location.lng, radius: r.location.radius });
        });
    return out.slice(0, 6);
};
