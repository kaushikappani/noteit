/* Helpers for the Discover page. */

/** How many columns a story gets on a phone (of 2) and on a wide screen (of 4). */
const WANTS = { 2: { big: 2, medium: 2, small: 1 }, 4: { big: 4, medium: 2, small: 1 } };

/** Columns per story, in reading order, stretched so that no row is left with a hole. */
export const spans = (stories, cols) => {
    const out = [];
    let left = cols;
    stories.forEach((s) => {
        const want = WANTS[cols][s.size] || cols;
        if (want > left) {
            out[out.length - 1] += left;
            left = cols;
        }
        out.push(want);
        left -= want;
        if (!left) left = cols;
    });
    if (out.length && left < cols) out[out.length - 1] += left;
    return out;
};

const TINTS = ["#a9b8ff", "#8fdcb4", "#f3c26b", "#f5a9b0", "#d0b2ff", "#86d3e6"];
/** A topic keeps its colour from page to page. */
export const tintOf = (topic) => {
    let n = 0;
    for (const c of String(topic || "").toLowerCase()) n = (n * 31 + c.codePointAt(0)) % 9973;
    return TINTS[n % TINTS.length];
};

export const writerOf = (page) => (page && page.by) || "NoteIt’s AI";

export const pageDate = (value, now = new Date()) => {
    const d = new Date(value);
    return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
};

/** The addresses came through the server's check; this keeps an old or odd one from becoming a link. */
export const safeLink = (url) => (/^https:\/\//i.test(url || "") ? url : null);
