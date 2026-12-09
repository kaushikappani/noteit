import React from "react";

/**
 * `text` with the character ranges ([start, end), from the search API) wrapped in <mark>. The
 * text is rendered as text, never as HTML, so a note's own markup can't get in.
 */
const Highlight = ({ text, ranges }) => {
    const s = String(text || "");
    if (!Array.isArray(ranges) || !ranges.length) return s;
    const parts = [];
    let at = 0;
    ranges.forEach(([start, end], i) => {
        const a = Math.max(at, Math.min(start, s.length));
        const b = Math.max(a, Math.min(end, s.length));
        if (a > at) parts.push(s.slice(at, a));
        if (b > a) parts.push(<mark key={i}>{s.slice(a, b)}</mark>);
        at = b;
    });
    if (at < s.length) parts.push(s.slice(at));
    return parts;
};

export default Highlight;
