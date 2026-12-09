/**
 * Quick capture: turn a Telegram message into an expense, a reminder or a note.
 * This is the fast path, tried before Gemini (services/telegram/aiParse.js).
 * Pure — no I/O, and the clock is the `now` it's given — so it's cheap to run
 * on every message and easy to try out from a scratch script.
 *
 *   parseQuick(text, { now = new Date(), tz }) →
 *     { kind: "note",     title, text }                                  text = everything after "note:"
 *     { kind: "reminder", description, date: Date | null, repeat }       date null: no time in the message
 *     { kind: "expense",  cost, description, category, date: "YYYY-MM-DD" }
 *     { kind: "income",   amount, description, category, date: "YYYY-MM-DD" }
 *     null — no rule matched; the caller asks Gemini.
 *
 * Handled shapes (case-insensitive):
 *   note: …  /  memo - …  /  note to self …
 *   remind me tomorrow 9am call bank        remind me in 2 hours to …
 *   remind me every monday 8am gym (weekly) remind me to pay rent on 1 jan at 10:30
 *   remind me daily 7am / every weekday 9am / tonight / at 6pm / on friday evening …
 *   spent 450 lunch    paid 999 netflix    450 lunch    ₹1,200 groceries yesterday
 *   lunch ₹450 / uber 230rs (amount last needs a currency mark)    2k rent
 *   received 50000 salary    got 1200 refund    salary 85k    +5000 freelance    85k salary
 */
const moment = require("moment-timezone");

const DEFAULT_TZ = "Asia/Kolkata";

// ─── word lists ────────────────────────────────────────────────────────────
const MONTH_RE = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const WD_RE = "monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun";
const WEEKDAYS = {
    sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tues: 2, tue: 2, wednesday: 3, wed: 3,
    thursday: 4, thurs: 4, thur: 4, thu: 4, friday: 5, fri: 5, saturday: 6, sat: 6,
};
const FULL_WEEKDAY = /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i;
const NUMBER_WORDS = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, "forty five": 45, "forty-five": 45,
};
// When only a part of the day is given: "tomorrow morning", "tonight".
const PART_OF_DAY = { morning: [9, 0], afternoon: [14, 0], evening: [18, 0], night: [21, 0], tonight: [21, 0] };
const DEFAULT_TIME = [9, 0];

// Category guess for expenses, first match wins (so "chocolate bar" is Food, not a pub).
const CATEGORY_WORDS = [
    ["Investments", /\b(sip|mutual\s*funds?|mf|stocks?|shares|equity|fd|fixed\s+deposit|rd|ppf|nps|elss|sgb|gold\s+(?:bonds?|etf|coins?)|invest(?:ed|ment|ments)?|zerodha|groww|smallcase)\b/i],
    ["Food", /\b(food|lunch|dinner|breakfast|brunch|snacks?|coffee|tea|chai|cafe|café|restaurant|swiggy|zomato|eats|pizza|burgers?|biryani|dosa|idli|juice|ice\s*cream|desserts?|sweets?|bakery|cake|meals?|tiffin|dabba|canteen|mess|takeaway|dominos|domino's|kfc|mcdonalds|mcdonald's|starbucks|chocolates?|fruits?|groceries|grocery|vegetables?|veggies|milk|eggs|bread|kirana|bigbasket|blinkit|zepto|instamart)\b/i],
    ["Needs", /\b(rent|electricity|power\s+bill|water\s+bill|gas|cylinder|lpg|bills?|recharge|mobile|internet|wifi|wi-fi|broadband|fuel|petrol|diesel|cng|medicines?|medical|pharmacy|doctor|hospital|clinic|insurance|premium|emi|loan|fees?|tuition|school|college|bus|metro|train|uber|ola|rapido|auto|cab|taxi|parking|toll|commute|maintenance|repairs?|laundry|tax|dmart)\b/i],
    ["Wants", /\b(netflix|prime|hotstar|spotify|youtube|subscription|movies?|cinema|pvr|inox|shopping|amazon|flipkart|myntra|ajio|nykaa|clothes|clothing|shoes|dress|shirts?|jeans|gifts?|games?|gaming|party|drinks|beer|wine|alcohol|bar|pub|travel|trip|vacation|holiday|flights?|hotel|gadgets?|headphones|concert|salon|spa|haircut)\b/i],
];

function guessCategory(description) {
    const hit = CATEGORY_WORDS.find(([, re]) => re.test(description || ""));
    return hit ? hit[0] : "Others";
}

// ─── helpers ───────────────────────────────────────────────────────────────

/** Find `re` in st.s and cut it out (when `accept` agrees). Returns the match or null. */
function take(st, re, accept) {
    const m = st.s.match(re);
    if (!m || (accept && !accept(m))) return null;
    st.s = `${st.s.slice(0, m.index)} ${st.s.slice(m.index + m[0].length)}`;
    return m;
}

const capitalize = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Tidy what's left once the date/time words are cut out: stranded connectors, punctuation. */
function cleanText(s) {
    let d = s.replace(/\s+/g, " ").trim();
    for (let i = 0; i < 3; i++) {
        d = d
            .replace(/^(?:to|that|about|for|at|on|by|of|and)\b\s*/i, "")
            .replace(/\s+(?:at|on|by)$/i, "")
            .replace(/^[\s,.:;\-–—]+|[\s,.:;\-–—]+$/g, "")
            .trim();
    }
    return capitalize(d.replace(/\s+([,.!?])/g, "$1"));
}

const monthIndex = (word) => MONTHS[word.slice(0, 3).toLowerCase()];

function numberFrom(word) {
    const w = word.toLowerCase().replace(/\s+/g, " ");
    if (/^half an?$/.test(w)) return 0.5;
    if (NUMBER_WORDS[w] !== undefined) return NUMBER_WORDS[w];
    const n = Number(w);
    return Number.isFinite(n) ? n : null;
}

/** "1,200" + "50" + "k" → 1200.5 / 2000 */
function amountFrom(int, frac, k) {
    const n = Number(`${int.replace(/,/g, "")}${frac ? `.${frac}` : ""}`);
    return k ? n * 1000 : n;
}

// Explicit calendar dates. Day-first numeric (25/12), as written in India.
const DATE_DM = new RegExp(String.raw`\b(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${MONTH_RE})\b\.?(?:,?\s+(\d{4})\b)?`, "i");
const DATE_MD = new RegExp(String.raw`\b(?:on\s+)?(${MONTH_RE})\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4})\b)?`, "i");
const DATE_NUM = /\b(?:on\s+)?(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}|\d{2}))?\b/i;

/**
 * Cut an explicit date out of st.s → { y, mo, d, hasYear } or null.
 * Invalid dates (31 feb, 13/13) are left in the text.
 */
function takeExplicitDate(st, now, tz) {
    const valid = (y, mo, d) => moment.tz({ year: y, month: mo, date: d }, tz).isValid();
    const thisYear = moment(now).tz(tz).year();
    let parts = null;
    const check = (y, mo, d) => {
        if (mo === undefined || !valid(y || thisYear, mo, d)) return false;
        parts = { y: y || thisYear, mo, d, hasYear: !!y };
        return true;
    };
    const year = (s) => (s ? (s.length === 2 ? 2000 + Number(s) : Number(s)) : null);
    take(st, DATE_DM, (m) => check(year(m[3]), monthIndex(m[2]), Number(m[1])))
        || take(st, DATE_MD, (m) => check(year(m[3]), monthIndex(m[1]), Number(m[2])))
        || take(st, DATE_NUM, (m) => check(year(m[3]), Number(m[2]) - 1, Number(m[1])));
    return parts;
}

// ─── notes ─────────────────────────────────────────────────────────────────
const NOTE_RE = /^(?:\/note(?:@\w+)?\s+|note\s+to\s+self\b\s*[:\-–—]?\s*|(?:note|memo)\s*[:\-–—]\s*)([\s\S]*\S[\s\S]*)$/i;

/** A note from free text: the first line (trimmed to 80 chars) is the title. */
function noteFromText(text) {
    const body = String(text || "").trim();
    if (!body) return null;
    const first = body.split(/\r?\n/).find((l) => l.trim()) || body;
    let title = first.trim().replace(/\s+/g, " ");
    if (title.length > 80) title = `${title.slice(0, 79).replace(/\s+\S*$/, "")}…`;
    return { kind: "note", title, text: body };
}

// ─── reminders ─────────────────────────────────────────────────────────────
const REMIND_RE = /^(?:(?:hey|ok|okay|pls|plz|please)[,\s]+)*(?:remind(?:\s+(?:me|us))?|set\s+(?:a\s+)?reminder(?:\s+(?:for|to))?|reminder)\b\s*[:,\-–]?\s*/i;

function parseReminder(body, now, tz) {
    const st = { s: ` ${body} ` };
    const nowM = moment(now).tz(tz);
    const today = nowM.clone().startOf("day");
    let repeat = "none";
    let weekday = null;
    let nextWeek = false; // "next monday" when today is Monday → a week out
    let partOfDay = null;
    let m;

    // 1. Repetition ("every monday" also names the day).
    if ((m = take(st, new RegExp(String.raw`\bevery\s+(${WD_RE})(?:day)?s?\b`, "i")))) {
        repeat = "weekly";
        weekday = WEEKDAYS[m[1].toLowerCase()];
    } else if (take(st, /\bevery\s*(?:week\s*day|weekday)s?\b|\b(?:on\s+)?week\s*days\b/i)) {
        repeat = "weekdays";
    } else if ((m = take(st, /\bevery\s+(morning|afternoon|evening|night)\b/i))) {
        repeat = "daily";
        partOfDay = m[1].toLowerCase();
    } else if (take(st, /\b(?:every\s*day|daily|each\s+day)\b/i)) {
        repeat = "daily";
    } else if (take(st, /\b(?:every\s+week|weekly|each\s+week)\b/i)) {
        repeat = "weekly";
    } else if (take(st, /\b(?:every\s+month|monthly|each\s+month)\b/i)) {
        repeat = "monthly";
    } else if (take(st, /\b(?:every\s+year|yearly|annually|each\s+year)\b/i)) {
        repeat = "yearly";
    }

    // 2. "in 2 hours" / "after 30 mins" — a relative time settles it.
    const REL = /\b(?:in|after)\s+(\d+(?:\.\d+)?|half\s+an?|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty[\s-]five)\s*(minutes?|mins?|min|m|hours?|hrs?|hr|h|days?|d|weeks?|wks?|w)\b/i;
    if ((m = take(st, REL))) {
        const n = numberFrom(m[1]);
        const perUnit = { m: 1, h: 60, d: 1440, w: 10080 }[m[2][0].toLowerCase()];
        if (n && n > 0) {
            const date = nowM.clone().add(Math.round(n * perUnit), "minutes").seconds(0).milliseconds(0);
            return { kind: "reminder", description: cleanText(st.s), date: date.toDate(), repeat };
        }
    }

    // 3. Which day.
    let base = null;
    let tonight = false;
    const explicit = takeExplicitDate(st, now, tz);
    if (explicit) {
        base = moment.tz({ year: explicit.y, month: explicit.mo, date: explicit.d }, tz);
        // "25 dec" with no year means the next 25 Dec.
        if (!explicit.hasYear && base.isBefore(today)) base.add(1, "year");
    } else if ((m = take(st, /\b(day\s+after\s+tomorrow|tomorrow|tomorow|tommorow|tommorrow|tmrw|tmr|today|tonight)\b/i))) {
        const w = m[1].toLowerCase();
        base = today.clone().add(w.startsWith("day") ? 2 : w === "today" || w === "tonight" ? 0 : 1, "day");
        if (w === "tonight") tonight = true;
    } else if (weekday === null && (m = take(
        st,
        new RegExp(String.raw`\b(?:(on|next|this|coming)\s+)?(${WD_RE})\b`, "i"),
        // Short forms ("sat", "sun", "wed") are ordinary words too: only with "on"/"next"/…
        // in front or a time after ("sat morning", "fri 6pm").
        (mm) => !!mm[1] || FULL_WEEKDAY.test(mm[2])
            || /^\s+(?:morning|afternoon|evening|night|at\b|@|\d)/i.test(mm.input.slice(mm.index + mm[0].length))
    ))) {
        weekday = WEEKDAYS[m[2].toLowerCase()];
        nextWeek = !!m[1] && m[1].toLowerCase() === "next";
    } else if ((m = take(
        st,
        /\b(on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/i,
        // "on the 5th" any time; a bare "5th" only for a monthly reminder ("every month 5th").
        (mm) => (!!mm[1] || repeat === "monthly") && Number(mm[2]) >= 1 && Number(mm[2]) <= 31
    ))) {
        // The next such day, clamped to short months (31st → 30 Apr).
        const day = Number(m[2]);
        const inMonth = (start) => start.clone().date(Math.min(day, start.daysInMonth()));
        base = inMonth(today);
        if (base.isBefore(today)) base = inMonth(today.clone().startOf("month").add(1, "month"));
    }
    let weekdayToday = false;
    if (!base && weekday !== null) {
        let diff = (weekday - today.day() + 7) % 7;
        if (diff === 0 && nextWeek) diff = 7;
        weekdayToday = diff === 0;
        base = today.clone().add(diff, "day");
    }

    // 4. What time. A bare hour ("at 9", "9:30") is ambiguous between AM and PM.
    let time = null;
    if ((m = take(st, /(?:(?:\bat|\bby|\baround|@)\s*)?\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/i))) {
        let h = Number(m[1]) % 12;
        if (/^p/i.test(m[3])) h += 12;
        if (Number(m[1]) <= 12 && Number(m[2] || 0) < 60) time = { h, min: Number(m[2] || 0), ambiguous: false };
    } else if ((m = take(st, /(?:(?:\bat|\bby|\baround|@)\s*)?\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/i))) {
        const h = Number(m[1]);
        time = { h, min: Number(m[2]), ambiguous: h >= 1 && h <= 12 };
    } else if ((m = take(st, /(?:\bat|@)\s*(\d{1,2})\b(?![:./-]?\d)/i, (mm) => Number(mm[1]) <= 23))) {
        const h = Number(m[1]);
        time = { h, min: 0, ambiguous: h >= 1 && h <= 12 };
    } else if ((m = take(st, /\b(?:at\s+)?(noon|midday)\b/i))) {
        time = { h: 12, min: 0, ambiguous: false };
    }
    if (!time && (m = take(st, /\b(?:in\s+the\s+|this\s+)?(morning|afternoon|evening|night)\b/i))) {
        partOfDay = m[1].toLowerCase();
    }
    if (tonight && !time && !partOfDay) partOfDay = "tonight";

    const at = (day, h, min) => day.clone().hour(h).minute(min).second(0).millisecond(0);
    // With a day named, a bare 1–6 means afternoon (nobody sets 3 AM reminders by accident), 7–11 morning.
    const likelyHour = (h) => (tonight || (h >= 1 && h <= 6) ? (h < 12 ? h + 12 : h) : h);

    let date = null;
    if (base) {
        let hm = DEFAULT_TIME;
        if (time) hm = [time.ambiguous ? likelyHour(time.h) : time.h, time.min];
        else if (partOfDay) hm = PART_OF_DAY[partOfDay];
        date = at(base, hm[0], hm[1]);
        // "today at 9": whichever 9 is still ahead.
        if (time && time.ambiguous && time.h < 12 && !tonight && base.isSame(today, "day")) {
            date = [time.h, time.h + 12].map((h) => at(base, h, time.min)).find((d) => d.isAfter(nowM)) || date;
        }
        if (weekdayToday && !date.isAfter(nowM)) date.add(7, "day");
    } else if (time || partOfDay) {
        // No day: the next time it comes round — "at 9" at 8 PM means 9 PM, at 10 PM tomorrow 9 AM.
        const options = time
            ? (time.ambiguous && time.h < 12 ? [time.h, time.h + 12] : [time.h]).map((h) => [h, time.min])
            : [PART_OF_DAY[partOfDay]];
        date = options.map(([h, min]) => at(today, h, min)).find((d) => d.isAfter(nowM)) || null;
        if (!date) {
            const [h, min] = time ? [time.ambiguous ? likelyHour(time.h) : time.h, time.min] : PART_OF_DAY[partOfDay];
            date = at(today.clone().add(1, "day"), h, min);
        }
    } else if (repeat !== "none") {
        // "every day gym": the next 9 AM.
        date = at(today, DEFAULT_TIME[0], DEFAULT_TIME[1]);
        if (!date.isAfter(nowM)) date.add(1, "day");
    }

    if (date && repeat === "weekdays") {
        while (date.day() === 0 || date.day() === 6) date.add(1, "day");
    }

    return { kind: "reminder", description: cleanText(st.s), date: date ? date.toDate() : null, repeat };
}

// ─── expenses ──────────────────────────────────────────────────────────────
// Captures: 1 integer part (Indian or western grouping), 2 paise, 3 "k".
const NUM = String.raw`(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?(k)?(?![\d,.]*\d)`;
const PRE = String.raw`(?:₹|rs\.?|inr)`;
const POST = String.raw`(?:₹|(?:rs|inr|rupees?|bucks)(?![a-z])\.?|\/-)`;
const AMOUNT = String.raw`(?:${PRE}\s*)?${NUM}(?:\s*${POST})?`;
const VERB = String.raw`(?:spent|spend|paid|pay|bought|expense|exp)`;
const LINK = String.raw`(?:(?:on|for|at|to|towards)\s+)?`;

const EXPENSE_FORMS = [
    // spent 450 lunch / paid ₹999 for netflix
    { re: new RegExp(String.raw`^${VERB}\s+(?:of\s+)?${AMOUNT}\s+${LINK}(.+)$`, "i"), amount: 1, desc: 4 },
    // paid netflix 999 / spent on lunch 450
    { re: new RegExp(String.raw`^${VERB}\s+${LINK}(.+?)\s+${AMOUNT}$`, "i"), amount: 2, desc: 1 },
    // 450 lunch / ₹1,200 groceries yesterday
    { re: new RegExp(String.raw`^${AMOUNT}\s+${LINK}(.+)$`, "i"), amount: 1, desc: 4, guarded: true },
    // lunch ₹450 / uber 230rs — amount last only with a currency mark, or "lunch 450" would catch "call 5"
    { re: new RegExp(String.raw`^(.+?)\s+${PRE}\s*${NUM}$`, "i"), amount: 2, desc: 1 },
    { re: new RegExp(String.raw`^(.+?)\s+${NUM}\s*${POST}$`, "i"), amount: 2, desc: 1 },
];

// "10 min walk", "2 kg rice", "5 things to do" — a number, not an amount.
const NOT_AN_AMOUNT = /^(?:min|mins|minutes?|hours?|hrs?|hr|h|days?|weeks?|months?|years?|yrs?|km|kms|kg|kgs|g|gm|gms|ml|l|litres?|liters?|times?|x|people|persons?|pcs|pieces?|items?|things?|ideas?|tips?|reasons?|ways?|steps?|tasks?|points?|questions?|%|percent|am|pm|a\.m\.|p\.m\.|st|nd|rd|th|of)\b/i;

/** Cut a past date out of an expense description → "YYYY-MM-DD" (today when none). */
function takePastDate(st, now, tz) {
    const today = moment(now).tz(tz).startOf("day");
    let day = today.clone();
    let m;
    if (take(st, /\bday\s+before\s+yesterday\b/i)) day.subtract(2, "day");
    else if (take(st, /\b(?:yesterday|yday|ystd|last\s+night)\b/i)) day.subtract(1, "day");
    else if (take(st, /\b(?:today|tonight|this\s+morning|this\s+afternoon|this\s+evening)\b/i)) { /* today */ }
    else if ((m = take(st, /\b(\d{1,2})\s+days?\s+ago\b/i))) day.subtract(Number(m[1]), "day");
    else if ((m = take(st, new RegExp(String.raw`\b(on|last)\s+(${WD_RE})\b`, "i")))) {
        let diff = (today.day() - WEEKDAYS[m[2].toLowerCase()] + 7) % 7;
        if (diff === 0 && m[1].toLowerCase() === "last") diff = 7;
        day.subtract(diff, "day");
    } else {
        const explicit = takeExplicitDate(st, now, tz);
        if (explicit) {
            day = moment.tz({ year: explicit.y, month: explicit.mo, date: explicit.d }, tz);
            // "5 dec" in early January means last December.
            if (!explicit.hasYear && day.isAfter(today)) day.subtract(1, "year");
        }
    }
    return day.format("YYYY-MM-DD");
}

function parseExpense(text, now, tz) {
    for (const form of EXPENSE_FORMS) {
        const m = text.match(form.re);
        if (!m) continue;
        const [int, frac, k] = [m[form.amount], m[form.amount + 1], m[form.amount + 2]];
        const rawDesc = m[form.desc];
        if (form.guarded && (NOT_AN_AMOUNT.test(rawDesc) || rawDesc.split(/\s+/).length > 8)) return null;
        const cost = Math.round(amountFrom(int, frac, k) * 100) / 100;
        if (!(cost > 0 && cost <= 1e9)) return null;

        const st = { s: ` ${rawDesc} ` };
        const date = takePastDate(st, now, tz);
        const description = cleanText(st.s).slice(0, 200);
        if (!description || !/[a-z]/i.test(description)) return null;
        return { kind: "expense", cost, description, category: guessCategory(description), date };
    }
    return null;
}

// ─── income ────────────────────────────────────────────────────────────────
// Money that came in. Only clear shapes: an income verb ("received", "credited", "earned"), a
// leading "+", or an income word right next to the amount ("salary 85k", "1200 refund").
// "got" is also how people log purchases ("got coffee 150"), so it needs an income word too.
const INCOME_CATEGORY_WORDS = [
    ["Salary", /\b(salary|sal|payroll|pay\s*check|paycheck|stipend|bonus|incentive|wages)\b/i],
    ["Interest & dividends", /\b(interest|dividends?|fd\s+maturity|coupon)\b/i],
    ["Refund", /\b(refund(?:ed)?|cash\s*back|cashback|reimburse(?:ment|d)?|reversal|deposit\s+back)\b/i],
    ["Gift", /\b(gift(?:ed)?|birthday|shagun|wedding)\b/i],
    ["Business", /\b(freelance|freelancing|client|invoice|consulting|business|sales?|project|commission|side\s+gig)\b/i],
];
const INCOME_HINT = /\b(salary|sal|payroll|stipend|bonus|incentive|wages|interest|dividends?|refund(?:ed)?|cash\s*back|cashback|reimburse(?:ment|d)?|gift|freelance|client|invoice|income)\b/i;
const STRONG_IN = String.raw`(?:received|recieved|recd|rcvd|credited|earned|income)`;
const LEAD_IN = String.raw`(salary|bonus|stipend|refund|cash\s*back|cashback|dividends?|reimbursement)`;

function guessIncomeCategory(description) {
    const hit = INCOME_CATEGORY_WORDS.find(([, re]) => re.test(description || ""));
    return hit ? hit[0] : "Other";
}

const INCOME_FORMS = [
    // +5000 freelance
    { re: new RegExp(String.raw`^\+\s*${AMOUNT}\s+${LINK}(.+)$`, "i"), amount: 1, desc: 4 },
    // received 50000 salary / credited ₹85,000 / got 1200 refund
    { re: new RegExp(String.raw`^${STRONG_IN}\s+(?:of\s+)?${AMOUNT}(?:\s+(?:as\s+)?(.+))?$`, "i"), amount: 1, desc: 4 },
    { re: new RegExp(String.raw`^got\s+(?:of\s+)?${AMOUNT}\s+(?:as\s+)?(.+)$`, "i"), amount: 1, desc: 4, needsHint: true },
    // received salary 85000 / received from client 5000 / got refund of 1200 (amount last: "received
    // parcel 500" is not income, so these need an income word or "from …")
    { re: new RegExp(String.raw`^${STRONG_IN}\s+(?:(?:a|my|the)\s+)?(.+?)\s+(?:of\s+)?${AMOUNT}$`, "i"), amount: 2, desc: 1, needsHint: true },
    { re: new RegExp(String.raw`^got\s+(?:(?:a|my|the)\s+)?(.+?)\s+(?:of\s+)?${AMOUNT}$`, "i"), amount: 2, desc: 1, needsHint: true },
    // salary 85k / salary credited 85000 / refund 1200 amazon / bonus ₹20,000
    { re: new RegExp(String.raw`^${LEAD_IN}(?:\s+(?:credited|received|recd|rcvd|came\s+in))?\s+(?:of\s+)?${AMOUNT}(?:\s+(.+))?$`, "i"), lead: 1, amount: 2, desc: 5 },
    // 85k salary / ₹1,200 refund from amazon
    { re: new RegExp(String.raw`^${AMOUNT}\s+(${LEAD_IN}\b.*)$`, "i"), amount: 1, desc: 4 },
];

function parseIncome(text, now, tz) {
    for (const form of INCOME_FORMS) {
        const m = text.match(form.re);
        if (!m) continue;
        const [int, frac, k] = [m[form.amount], m[form.amount + 1], m[form.amount + 2]];
        const rest = (m[form.desc] || "").trim();
        // "salary 15000 to the maid", "bonus 2000 to driver": money going out.
        if (/^(?:to|paid)\b/i.test(rest) || /\b(?:salary|bonus)\s+(?:to|paid)\b/i.test(rest)) return null;
        const raw = form.lead ? `${m[form.lead]} ${rest}` : rest;
        if (form.needsHint && !INCOME_HINT.test(raw) && !/^from\b/i.test(raw)) return null;
        if (raw && NOT_AN_AMOUNT.test(raw)) return null;
        const amount = Math.round(amountFrom(int, frac, k) * 100) / 100;
        if (!(amount > 0 && amount <= 1e9)) return null;

        const st = { s: ` ${raw} ` };
        const date = takePastDate(st, now, tz);
        const category = guessIncomeCategory(raw);
        const description = cleanText(st.s).slice(0, 200) || category;
        return { kind: "income", amount, description, category, date };
    }
    return null;
}

// ─── entry point ───────────────────────────────────────────────────────────
function parseQuick(text, { now = new Date(), tz = DEFAULT_TZ } = {}) {
    const t = String(text || "").trim();
    if (!t) return null;

    const note = t.match(NOTE_RE);
    if (note) return noteFromText(note[1]);

    const remind = t.match(REMIND_RE);
    if (remind) return parseReminder(t.slice(remind[0].length), now, tz);

    // An expense is one short line; anything longer is left to Gemini.
    if (/\n/.test(t) || t.length > 200) return null;
    const line = t.replace(/\s+/g, " ");
    return parseIncome(line, now, tz) || parseExpense(line, now, tz);
}

module.exports = { parseQuick, noteFromText, guessCategory, guessIncomeCategory };
