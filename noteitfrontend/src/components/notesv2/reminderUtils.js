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

/** Pending reminders in display groups, soonest first. Empty groups are left out. */
export const groupPending = (reminders, now = new Date()) => {
    const today = startOfDay(now).getTime();
    const groups = [
        { id: "overdue", label: "Overdue", items: [] },
        { id: "today", label: "Today", items: [] },
        { id: "tomorrow", label: "Tomorrow", items: [] },
        { id: "week", label: "This week", items: [] },
        { id: "later", label: "Later", items: [] },
    ];
    const byId = Object.fromEntries(groups.map((g) => [g.id, g]));
    [...reminders]
        .sort((a, b) => new Date(a.date) - new Date(b.date))
        .forEach((r) => {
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

/** Pending reminders per note id, soonest first. */
export const remindersByNote = (reminders) => {
    const map = {};
    reminders.forEach((r) => {
        const id = r.note && r.note._id;
        if (!id) return;
        (map[id] = map[id] || []).push(r);
    });
    Object.values(map).forEach((list) => list.sort((a, b) => new Date(a.date) - new Date(b.date)));
    return map;
};
