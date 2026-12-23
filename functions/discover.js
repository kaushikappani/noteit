/**
 * Discover: the page an AI writes for the user, like an empty newspaper it fills. Pure functions, no I/O.
 *
 * A page is a list of stories, in reading order:
 *   type    story | number | quote   from outside, so each needs a source to link to
 *           note                     about one of the user's own notes
 *           idea                     the AI's own suggestion or question; shown as such
 *   size    big | medium | small     how much room it gets; NoteIt does the drawing
 *
 * cleanPage() is the only way in: text loses any markup, links must be https, and problems come
 * back as one readable sentence the AI can act on.
 */
const TYPES = ["story", "number", "quote", "note", "idea"];
const OUTSIDE = ["story", "number", "quote"];
const SIZES = ["big", "medium", "small"];
const MAX_STORIES = 12;
const MAX_TOPICS = 30;
const TOPIC_CHARS = 40;
const IMAGE_URL_CHARS = 1000;
/** A story nobody has looked at stays on offer this long. */
const UNREAD_MS = 3 * 24 * 60 * 60 * 1000;

const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

/** Words only: HTML tags and the usual Markdown marks go, line breaks stay. */
function plain(v, max) {
    if (typeof v !== "string" && typeof v !== "number") return "";
    const s = String(v)
        .replace(/<(br|\/p|\/div|\/li)\b[^>]*>/gi, "\n")
        .replace(/<\/?[a-z][^>]*>/gi, "")
        .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m, e) => ENTITIES[e])
        .replace(/!?\[([^\]]*)\]\((?:https?:|\/)[^)]*\)/g, "$1")
        .replace(/\*\*|__|`/g, "")
        .replace(/^[ \t]*(#{1,6}|>)[ \t]+/gm, "")
        .replace(/^[ \t]*[-*][ \t]+/gm, "• ")
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
        .replace(/ {2,}/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}
const line = (v, max) => plain(typeof v === "string" ? v.replace(/\s*\n\s*/g, " ") : v, max);

/** An absolute https address, or null. http is upgraded; addresses with a login are refused. */
function cleanUrl(v, max = 2000) {
    if (typeof v !== "string" || v.length > max) return null;
    try {
        const u = new URL(v.trim().replace(/^http:/i, "https:"));
        return u.protocol === "https:" && !u.username && !u.password && u.hostname.includes(".") ? u.href : null;
    } catch (_) {
        return null;
    }
}
const siteOf = (url) => new URL(url).hostname.replace(/^(www|m|amp)\./, "");

function cleanStory(raw, n) {
    if (!isPlain(raw)) return { error: `Story ${n} must be an object.` };
    const title = line(raw.title, raw.type === "quote" ? 300 : 140);
    const fail = (message) => ({ error: `Story ${n}${title ? ` (“${title.slice(0, 40)}”)` : ""}: ${message}` });
    const type = raw.type === undefined ? "story" : raw.type;
    if (!TYPES.includes(type)) return fail(`unknown type. Use one of: ${TYPES.join(", ")}.`);
    const size = raw.size === undefined ? "medium" : raw.size;
    if (!SIZES.includes(size)) return fail(`unknown size. Use one of: ${SIZES.join(", ")}.`);
    if (!title) return fail("it needs a title.");
    const topic = line(raw.topic, TOPIC_CHARS);
    if (!topic) return fail("it needs a topic (one to three words), so NoteIt can learn what the user likes.");

    const story = { type, size, topic, title };
    const put = (key, value) => {
        if (value) story[key] = value;
    };
    put("summary", line(raw.summary, 400));
    put("body", plain(raw.body, 6000));
    put("why", line(raw.why, 160));
    if (type === "number" && !(story.value = line(raw.value, 24))) return fail("a number needs a value, e.g. “42%”.");
    if (type === "quote") put("by", line(raw.by, 80));
    if (raw.source !== undefined && raw.source !== null) {
        const source = isPlain(raw.source) ? raw.source : { url: raw.source };
        const url = cleanUrl(source.url);
        if (!url) return fail("its source must have a full https address.");
        story.source = { name: line(source.name, 60) || siteOf(url), url };
    }
    if (OUTSIDE.includes(type) && !story.source) return fail("it needs a source (name and url), so the user can check it.");
    if (raw.image) {
        const image = cleanUrl(raw.image, IMAGE_URL_CHARS);
        if (!image) return fail("its image must be a full https address.");
        story.image = image;
    }
    if (type === "note") {
        if (!/^[a-f0-9]{24}$/i.test(String(raw.note_id || ""))) return fail("it needs the note's note_id.");
        story.note = String(raw.note_id).toLowerCase();
    }
    return { story };
}

/** @returns {{ page: { title, intro, stories } } | { error: string }} */
function cleanPage(raw) {
    if (!isPlain(raw) || !Array.isArray(raw.stories) || !raw.stories.length) return { error: "The page needs a list of stories." };
    if (raw.stories.length > MAX_STORIES) return { error: `A page has room for ${MAX_STORIES} stories; this one has ${raw.stories.length}.` };
    const stories = [];
    for (let i = 0; i < raw.stories.length; i++) {
        const { story, error } = cleanStory(raw.stories[i], i + 1);
        if (error) return { error };
        stories.push(story);
    }
    return { page: { title: line(raw.title, 120), intro: line(raw.intro, 400), stories } };
}

/** Interests and topics to leave out: short, tidy, no doubles. */
function cleanTopics(list) {
    const seen = new Set();
    return (Array.isArray(list) ? list : [])
        .map((t) => line(t, TOPIC_CHARS))
        .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()))
        .slice(0, MAX_TOPICS);
}

// ─── What was shown before ─────────────────────────────────────────────────

const words = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** What makes two stories the same one: the address without its tracking parts, or the headline. */
function keysOf(story) {
    const keys = [];
    if (story.source && story.source.url) {
        try {
            const u = new URL(story.source.url);
            const query = [...u.searchParams].filter(([k]) => !/^(utm_|fbclid|gclid|ref$|cmp|ito$)/i.test(k)).sort().map(([k, v]) => `${k}=${v}`).join("&");
            const path = u.pathname.replace(/\/(amp\/?)?$/, "");
            // A bare home page says nothing about which story it was.
            if (path || query) keys.push(`${siteOf(u.href)}${path}?${query}`);
        } catch (_) {
            // stored before the rules changed: the headline still identifies it
        }
    }
    const title = words(story.title);
    if (title.length >= 12) keys.push(title);
    return keys;
}

const isFresh = (page, now) => now - new Date(page.createdAt).getTime() < UNREAD_MS;

/**
 * Leaves out what the user has seen, what is still waiting for them unread, and topics they
 * don't want. @returns {{ stories, leftOut: [{ title, reason }] }}
 */
function withoutRepeats(stories, pages, leaveOut = [], now = Date.now()) {
    const known = new Map();
    for (const page of pages) {
        for (const s of page.stories) {
            const reason = s.seenAt || page.removed ? "the user has already seen it" : isFresh(page, now) ? "it is already waiting for the user" : null;
            if (reason) keysOf(s).forEach((k) => known.set(k, reason));
        }
    }
    const out = { stories: [], leftOut: [] };
    for (const s of stories) {
        const keys = keysOf(s);
        const text = ` ${words(s.topic)} ${words(s.title)} `;
        const topic = leaveOut.find((t) => words(t) && text.includes(` ${words(t)} `));
        const reason = topic ? `the user doesn't want “${topic}”` : keys.map((k) => known.get(k)).find(Boolean);
        if (reason) out.leftOut.push({ title: s.title, reason });
        else {
            out.stories.push(s);
            keys.forEach((k) => known.set(k, "it is on this page twice"));
        }
    }
    return out;
}

/** Stories from the last days that never got a look, newest first. */
function unreadFrom(pages, exceptId, now = Date.now()) {
    return pages
        .filter((p) => !p.removed && String(p._id) !== String(exceptId) && isFresh(p, now))
        .flatMap((p) => p.stories.filter((s) => !s.seenAt).map((s) => ({ ...s, from: { page: p._id, by: p.by, createdAt: p.createdAt } })))
        .slice(0, MAX_STORIES);
}

// ─── What the user likes ───────────────────────────────────────────────────

/** Per topic, what the user did with it; the best liked first. */
function topicsFrom(pages) {
    const topics = new Map();
    for (const page of pages) {
        for (const s of page.stories) {
            const key = words(s.topic);
            const t = topics.get(key) || { topic: s.topic, shown: 0, seen: 0, opened: 0, more: 0, less: 0, lastShown: page.createdAt };
            t.shown++;
            if (s.seenAt) t.seen++;
            if (s.openedAt) t.opened++;
            if (s.feedback) t[s.feedback]++;
            topics.set(key, t);
        }
    }
    const score = (t) => t.opened + 3 * (t.more - t.less);
    return [...topics.values()].map((t) => ({ ...t, score: score(t) })).sort((a, b) => b.score - a.score || b.seen - a.seen);
}

/** Topics the user keeps opening that aren't on their list yet. */
function noticed(topics, { interests, leaveOut }) {
    const listed = new Set([...interests, ...leaveOut].map(words));
    return topics.filter((t) => t.score >= 2 && !listed.has(words(t.topic))).slice(0, 8).map((t) => t.topic);
}

/**
 * What an AI is told before it writes. Only what is about this page: no name, no email, no notes.
 * `pages` newest first.
 */
function briefFrom(profile, pages, { today, timeZone, now = Date.now() }) {
    const all = pages.flatMap((p) => p.stories.map((s) => ({ ...s, page: p })));
    const titles = (list, max) => list.slice(0, max).map((s) => s.title);
    const last = pages.find((p) => !p.removed);
    return {
        today,
        timeZone,
        interests: profile.interests,
        leaveOut: profile.leaveOut,
        topics: topicsFrom(pages).slice(0, 20).map(({ topic, shown, seen, opened, more, less }) => ({ topic, shown, seen, opened, moreLikeThis: more, lessLikeThis: less })),
        askedForMoreLike: titles(all.filter((s) => s.feedback === "more"), 10),
        askedForLessLike: titles(all.filter((s) => s.feedback === "less"), 10),
        alreadySeen: titles(all.filter((s) => s.seenAt), 60),
        stillUnread: titles(unreadFrom(pages, null, now), MAX_STORIES),
        lastPage: last ? { writtenAt: last.createdAt, by: last.by || "NoteIt" } : null,
    };
}

module.exports = { TYPES, OUTSIDE, SIZES, MAX_STORIES, IMAGE_URL_CHARS, words, line, cleanUrl, cleanPage, cleanTopics, withoutRepeats, unreadFrom, topicsFrom, noticed, briefFrom };
