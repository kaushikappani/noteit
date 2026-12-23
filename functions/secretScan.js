/**
 * Does text look like it holds a password, key or token? Used to keep credentials out of agent
 * memory and rules, which every connected agent can read. Pattern-based: it catches the common
 * shapes, not everything.
 */
const PATTERNS = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
    [/\b(?:sk|pk|rk)[-_](?:live|test|proj|ant|or)?[-_]?[A-Za-z0-9_-]{16,}/, "an API key"],
    [/\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/, "a GitHub token"],
    [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/, "an AWS key"],
    [/\bAIza[A-Za-z0-9_-]{30,}/, "a Google API key"],
    [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "a Slack token"],
    [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/, "a sign-in token"],
    [/\bn[kr]_[A-Za-z0-9_-]{30,}/, "a NoteIt key"],
    [/\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{3,}@/i, "a connection string with a password"],
    // "password is hunter2", "api_key = abc123…": a value with a digit or symbol in it, so that
    // "the password is stored in Bitwarden" passes.
    [/\b(?:password|passwd|passcode|pwd|secret|api[ _-]?key|access[ _-]?token|pin|otp|cvv)\b\s*(?:is|=|:)\s*["'`]?(?=\S*[\d!@#$%^&*])\S{3,}/i, "a password or key"],
];

/** 13–19 digits that pass the card checksum. */
function hasCardNumber(text) {
    return (text.match(/\b\d(?:[ -]?\d){12,18}\b/g) || []).some((m) => {
        const digits = m.replace(/\D/g, "");
        let sum = 0;
        for (let i = 0; i < digits.length; i++) {
            let d = Number(digits[digits.length - 1 - i]);
            if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
            sum += d;
        }
        return sum % 10 === 0;
    });
}

/** What kind of secret the text seems to hold ("an API key"), or null. */
function findSecret(text) {
    const s = String(text || "");
    const hit = PATTERNS.find(([re]) => re.test(s));
    if (hit) return hit[1];
    return hasCardNumber(s) ? "a card number" : null;
}

module.exports = { findSecret };
