/* Helpers shared by the Notes v2 page and its components. */

// The server's "no colour" value (PUT { color } with the note's current colour also resets to it).
export const DEFAULT_COLOR = "#202124";

// Dark note colours. The first three are the ones notes already use (v1 offers the same three).
export const NOTE_COLORS = [
    { code: DEFAULT_COLOR, name: "Default" },
    { code: "#5c2b29", name: "Red" },
    { code: "#614a19", name: "Brown" },
    { code: "#635d19", name: "Yellow" },
    { code: "#345920", name: "Green" },
    { code: "#16504b", name: "Teal" },
    { code: "#2d555e", name: "Blue" },
    { code: "#1e3a5f", name: "Navy" },
    { code: "#42275e", name: "Purple" },
    { code: "#5b2245", name: "Pink" },
];

export const isDefaultColor = (c) => !c || String(c).toLowerCase() === DEFAULT_COLOR;

export const colorName = (code) => {
    if (isDefaultColor(code)) return "Default";
    const hit = NOTE_COLORS.find((c) => c.code.toLowerCase() === String(code).toLowerCase());
    return hit ? hit.name : "Custom";
};

const ENTITIES = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&#x27;": "'" };

/**
 * Plain text of note HTML. The list API truncates content to 150 chars, which can cut a tag
 * in half, so a trailing unclosed tag is dropped too; tags become spaces so words don't run together.
 */
export const plainText = (html) =>
    String(html || "")
        .replace(/<[^>]*(>|$)/g, " ")
        .replace(/&(nbsp|amp|lt|gt|quot|#39|#x27);/g, (m) => ENTITIES[m] || " ")
        .replace(/​/g, "")
        .replace(/\s+/g, " ")
        .trim();

export const hasText = (html) => plainText(html).length > 0;

/** A title for a note saved without one: its first words, like Apple Notes. */
export const deriveTitle = (html) => {
    const text = plainText(html);
    if (!text) return "";
    return text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text;
};

export const noteTitle = (note) => (note && note.title && note.title.trim()) || "Untitled";

/** "Just now", "12 min ago", "3:40 PM", "Yesterday", "Mon", "3 Dec", "3 Dec 2025". */
export const editedLabel = (value, now = new Date()) => {
    if (!value) return "";
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    const diff = now - d;
    if (diff < 60 * 1000) return "Just now";
    if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} min ago`;
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dayMs = 24 * 60 * 60 * 1000;
    if (d >= startOfToday) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (d >= new Date(startOfToday - dayMs)) return "Yesterday";
    if (d >= new Date(startOfToday - 6 * dayMs)) return d.toLocaleDateString([], { weekday: "long" });
    if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { day: "numeric", month: "short" });
    return d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
};

export const fullDate = (value) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString([], { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
};

/** Newest edit first. */
export const byEdited = (a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0);

export const matchesQuery = (note, query) => {
    if (!query) return true;
    const q = query.toLowerCase();
    return (
        (note.title || "").toLowerCase().includes(q) ||
        plainText(note.content).toLowerCase().includes(q) ||
        (note.category || "").toLowerCase().includes(q)
    );
};

/**
 * Note HTML made safe to show outside the editor (version history previews): parsed
 * inertly, then scripts, frames, inline handlers and javascript: URLs removed.
 */
export const sanitizeHtml = (html) => {
    try {
        const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
        doc.querySelectorAll("script, style, iframe, object, embed, link, meta, base, form").forEach((el) => el.remove());
        doc.querySelectorAll("*").forEach((el) => {
            [...el.attributes].forEach((attr) => {
                const name = attr.name.toLowerCase();
                if (name.startsWith("on")) el.removeAttribute(attr.name);
                else if ((name === "href" || name === "src" || name === "xlink:href") && /^\s*(javascript|vbscript):/i.test(attr.value)) {
                    el.removeAttribute(attr.name);
                }
            });
        });
        return doc.body.innerHTML;
    } catch (e) {
        return "";
    }
};

export const errorMessage = (e, fallback = "Something went wrong. Try again.") =>
    (e && e.response && e.response.data && (e.response.data.message || e.response.data.error)) ||
    (e && !e.response && e.message === "Network Error" ? "You're offline or the server can't be reached." : null) ||
    (e && e.message) ||
    fallback;
