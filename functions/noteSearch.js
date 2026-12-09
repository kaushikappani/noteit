/**
 * Full-text search over a user's notes (GET /api/notes/search, routes/notes.js).
 *
 * The database does a broad, case-insensitive prefilter (every word somewhere in the title, the
 * HTML or the labels); this module does the exact part on the notes that come back: it reads the
 * text out of the HTML, so a word that only appears in a tag or a style never counts, ranks the
 * matches and cuts a snippet around the first hit for the result list. Pure functions, no I/O.
 */
const cheerio = require("cheerio");

const MAX_QUERY = 120;
const MAX_WORDS = 8;
const SNIPPET = 150;
const PREVIEW = 150;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The query as distinct lower-case words (at most 8, each at least one character). */
function queryWords(q) {
    const words = String(q || "")
        .slice(0, MAX_QUERY)
        .toLowerCase()
        .split(/\s+/)
        .map((w) => w.trim())
        .filter(Boolean);
    return [...new Set(words)].slice(0, MAX_WORDS);
}

/** A case-insensitive regex that matches the word anywhere (the same substring rule the app uses). */
const wordRegex = (w) => new RegExp(escapeRegex(w), "i");

/** Note HTML as plain text: tags gone, block boundaries as spaces, entities decoded. */
function htmlToPlain(html) {
    if (!html) return "";
    try {
        const $ = cheerio.load(String(html), null, false);
        $("script, style").remove();
        $("p, div, li, br, tr, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th").each((_, el) => {
            $(el).append(" ");
        });
        return $.root().text().replace(/[​﻿]/g, "").replace(/\s+/g, " ").trim();
    } catch (e) {
        return String(html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    }
}

/** [start, end) of every occurrence of `word` in `text` (both lower-cased by the caller). */
function occurrences(text, word) {
    const out = [];
    if (!word) return out;
    let i = text.indexOf(word);
    while (i !== -1) {
        out.push([i, i + word.length]);
        i = text.indexOf(word, i + word.length);
    }
    return out;
}

/** Overlapping or touching ranges merged, in order. */
function mergeRanges(ranges) {
    const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const r of sorted) {
        const last = out[out.length - 1];
        if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
        else out.push([r[0], r[1]]);
    }
    return out;
}

/**
 * Ranges (relative to `text`) of every word, merged. Lower-cases internally, so offsets map onto
 * the original text as long as lower-casing keeps its length — true for the Latin and Indic text
 * notes hold; a rare length change would only shift a highlight, never the result.
 */
function highlightRanges(text, words) {
    const lower = String(text || "").toLowerCase();
    return mergeRanges(words.flatMap((w) => occurrences(lower, w)));
}

/**
 * A window of the text around the first matching word, with the match ranges inside it.
 * Without a hit in the body it is the start of the text. `{ text, ranges, leading, trailing }`:
 * leading / trailing say an ellipsis belongs before / after.
 */
function snippetFor(text, words) {
    const plain = String(text || "");
    const ranges = highlightRanges(plain, words);
    if (!plain) return { text: "", ranges: [], leading: false, trailing: false };
    if (!ranges.length) {
        return { text: plain.slice(0, SNIPPET), ranges: [], leading: false, trailing: plain.length > SNIPPET };
    }
    const first = ranges[0][0];
    let start = Math.max(0, first - Math.floor(SNIPPET / 3));
    // Start on a word boundary rather than mid-word, when one is close.
    if (start > 0) {
        const space = plain.lastIndexOf(" ", start + 20);
        if (space >= start - 20 && space > 0) start = space + 1;
    }
    const end = Math.min(plain.length, start + SNIPPET);
    const inside = ranges
        .filter((r) => r[0] < end && r[1] > start)
        .map((r) => [Math.max(r[0], start) - start, Math.min(r[1], end) - start]);
    return { text: plain.slice(start, end), ranges: inside, leading: start > 0, trailing: end < plain.length };
}

/**
 * Does the note match every word (in its title, text or labels), and how well? Returns null for
 * no match, otherwise a score — title hits weigh most, then labels, then the body, with a bonus
 * when the words appear together as a phrase.
 */
function scoreNote(note, words, plain) {
    if (!words.length) return 0;
    const title = String(note.title || "").toLowerCase();
    const labels = (Array.isArray(note.labels) ? note.labels : []).join(" ").toLowerCase();
    const body = String(plain || "").toLowerCase();
    let score = 0;
    for (const w of words) {
        let hit = false;
        if (title.includes(w)) {
            score += title.startsWith(w) ? 5 : 3;
            hit = true;
        }
        if (labels.includes(w)) {
            score += 2;
            hit = true;
        }
        const n = occurrences(body, w).length;
        if (n) {
            score += 1 + Math.min(n - 1, 4) * 0.25;
            hit = true;
        }
        if (!hit) return null;
    }
    if (words.length > 1) {
        const phrase = words.join(" ");
        if (title.includes(phrase)) score += 4;
        else if (body.includes(phrase)) score += 2;
    }
    return score;
}

/**
 * Checklist progress of note HTML ({ done, total }), or undefined without one — the same shape the
 * list endpoints send.
 */
function checklistProgress(html) {
    if (!html || html.indexOf("nv2-checklist") === -1) return undefined;
    try {
        const $ = cheerio.load(html, null, false);
        const items = $("ul.nv2-checklist > li");
        if (!items.length) return undefined;
        return { done: items.filter('[data-checked="true"]').length, total: items.length };
    } catch (e) {
        return undefined;
    }
}

/**
 * Rank candidate notes for `words` and shape them for the result list. Notes that don't match
 * every word are dropped (the database prefilter is looser: it also matches inside tags).
 * Ties go to the most recently edited note.
 */
function rankNotes(notes, words, { limit, ownerId }) {
    const owner = String(ownerId);
    const scored = [];
    for (const note of notes) {
        const plain = htmlToPlain(note.content);
        const score = scoreNote(note, words, plain);
        if (score === null) continue;
        scored.push({ note, plain, score });
    }
    scored.sort((a, b) => b.score - a.score || new Date(b.note.updatedAt || 0) - new Date(a.note.updatedAt || 0));
    return {
        total: scored.length,
        results: scored.slice(0, limit).map(({ note, plain, score }) => {
            const own = String(note.user) === owner;
            return {
                _id: note._id,
                title: note.title,
                content: String(note.content || "").substring(0, PREVIEW),
                category: note.category,
                color: note.color,
                pinned: !!note.pinned,
                archived: !!note.archived,
                labels: Array.isArray(note.labels) ? note.labels : [],
                checklist: checklistProgress(note.content),
                createdAt: note.createdAt,
                updatedAt: note.updatedAt,
                shared: !own,
                view: true,
                edit: own,
                score,
                titleRanges: highlightRanges(note.title, words),
                snippet: snippetFor(plain, words),
            };
        }),
    };
}

module.exports = { queryWords, wordRegex, htmlToPlain, highlightRanges, snippetFor, scoreNote, rankNotes, escapeRegex, MAX_QUERY };
