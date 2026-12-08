/**
 * The code guard that runs BEFORE the model. Pure functions, no I/O.
 *
 * It does no field extraction and knows nothing about specific banks. It only
 * answers "may this message be looked at at all?":
 *
 *   1. Mailbox state — never drafts, sent mail, chats, spam or trash.
 *   2. Authenticity — the sender's domain must be proven by Gmail itself:
 *      the FIRST Authentication-Results header (the one Gmail's MX prepends;
 *      any further copies can be forged by the sender) must come from
 *      mx.google.com and show DMARC pass for exactly the From domain, or —
 *      when the domain publishes no DMARC policy — an aligned DKIM pass.
 *   3. OTP / verification mail is dropped (the user's requirement: OTPs never
 *      reach the model).
 */

const BLOCKED_LABELS = new Set(["DRAFT", "SENT", "SPAM", "TRASH", "CHAT"]);

/** Remove (possibly nested) RFC 5322 comments: "(...)". */
function stripComments(value) {
    let out = "";
    let depth = 0;
    let escaped = false;
    for (const ch of String(value)) {
        if (escaped) {
            escaped = false;
            if (depth === 0) out += ch;
            continue;
        }
        if (ch === "\\") {
            escaped = true;
            if (depth === 0) out += ch;
            continue;
        }
        if (ch === "(") depth += 1;
        else if (ch === ")" && depth > 0) depth -= 1;
        else if (depth === 0) out += ch;
    }
    return out;
}

/** Replace quoted strings with a placeholder so their contents can't fake "<", "," or "@". */
function maskQuoted(value) {
    let out = "";
    let inQuote = false;
    let escaped = false;
    for (const ch of String(value)) {
        if (inQuote) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === "\"") {
                inQuote = false;
                out += "\"";
            }
            continue;
        }
        if (ch === "\"") {
            inQuote = true;
            out += "\"Q";
            continue;
        }
        out += ch;
    }
    return inQuote ? null : out; // unterminated quote → unparseable
}

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function normaliseDomain(domain) {
    const d = String(domain || "").trim().toLowerCase().replace(/\.$/, "");
    return DOMAIN_RE.test(d) ? d : null;
}

/**
 * Strictly parse a From header into its single address's domain.
 * Display names are ignored entirely — `"alerts@bank.com" <x@evil.tld>` → evil.tld.
 */
function parseFromDomain(fromValues) {
    if (!Array.isArray(fromValues) || fromValues.length !== 1) return null;
    const masked = maskQuoted(stripComments(fromValues[0]));
    if (masked === null) return null;
    if (masked.includes(",") || masked.includes(";")) return null; // more than one address / group syntax

    let address;
    const lt = masked.indexOf("<");
    if (lt !== -1) {
        const gt = masked.indexOf(">", lt);
        if (gt === -1 || masked.indexOf("<", lt + 1) !== -1 || masked.indexOf(">", gt + 1) !== -1) return null;
        if (masked.slice(gt + 1).trim()) return null;
        address = masked.slice(lt + 1, gt).trim();
    } else {
        address = masked.trim();
    }
    if (!address || /\s/.test(address)) return null;
    const at = address.lastIndexOf("@");
    if (at <= 0 || address.indexOf("@") !== at) return null;
    // eslint-disable-next-line no-control-regex
    if (/[^\x21-\x7e]/.test(address)) return null; // ASCII only — no homoglyph/IDN tricks
    return normaliseDomain(address.slice(at + 1));
}

/**
 * Parse one Authentication-Results header (RFC 8601) into
 * { authservId, results: [{ method, result, props: { "header.from": ..., ... } }] }.
 */
function parseAuthResults(value) {
    const clean = stripComments(String(value || "")).replace(/\s+/g, " ").trim();
    const sections = clean.split(";").map((s) => s.trim()).filter(Boolean);
    if (!sections.length) return null;
    const authservId = sections[0].split(" ")[0].toLowerCase();
    const results = [];
    for (const section of sections.slice(1)) {
        const tokens = section.split(" ").filter(Boolean);
        const head = tokens[0] || "";
        const eq = head.indexOf("=");
        if (eq <= 0) continue;
        const method = head.slice(0, eq).toLowerCase();
        const result = head.slice(eq + 1).toLowerCase();
        const props = {};
        for (const t of tokens.slice(1)) {
            const i = t.indexOf("=");
            if (i > 0) props[t.slice(0, i).toLowerCase()] = t.slice(i + 1).replace(/^"|"$/g, "");
        }
        results.push({ method, result, props });
    }
    return { authservId, results };
}

const isSameOrParent = (fromDomain, signingDomain) =>
    !!signingDomain && (fromDomain === signingDomain || fromDomain.endsWith(`.${signingDomain}`));

/**
 * @returns {{ ok: true, fromDomain: string } | { ok: false, reason: string }}
 */
function checkAuthenticity({ from, authResults, labelIds = [] }) {
    if (labelIds.some((l) => BLOCKED_LABELS.has(l))) return { ok: false, reason: "label" };

    const fromDomain = parseFromDomain(from);
    if (!fromDomain) return { ok: false, reason: "from_unparseable" };

    if (!Array.isArray(authResults) || !authResults.length) return { ok: false, reason: "no_auth_results" };
    const first = parseAuthResults(authResults[0]);
    if (!first || first.authservId !== "mx.google.com") return { ok: false, reason: "auth_not_google" };

    const dmarc = first.results.find((r) => r.method === "dmarc");
    if (dmarc) {
        if (dmarc.result === "pass") {
            const headerFrom = normaliseDomain(dmarc.props["header.from"]);
            return headerFrom === fromDomain
                ? { ok: true, fromDomain }
                : { ok: false, reason: "dmarc_other_domain" };
        }
        if (dmarc.result !== "none") return { ok: false, reason: `dmarc_${dmarc.result}` };
    }

    // No DMARC policy published: accept only a DKIM pass aligned with the From domain.
    // SPF alone is never enough (it authenticates the envelope, not the From header).
    const aligned = first.results.some((r) => {
        if (r.method !== "dkim" || r.result !== "pass") return false;
        const i = r.props["header.i"] ? String(r.props["header.i"]).split("@").pop() : null;
        const signing = normaliseDomain(r.props["header.d"] || i);
        return isSameOrParent(fromDomain, signing);
    });
    return aligned ? { ok: true, fromDomain } : { ok: false, reason: "not_authenticated" };
}

// ─── OTP / verification guard ────────────────────────────────────────────────

const OTP_TERM = "(?:otp|one[\\s-]?time[\\s-]?(?:password|passcode|pin|code)|verification\\s+code|security\\s+code|passcode|auth(?:entication)?\\s+code|login\\s+code|2fa\\s+code)";

const SUBJECT_RE = new RegExp(
    `\\b(?:${OTP_TERM}|verif(?:y|ication)|password|log[\\s-]?in|sign[\\s-]?in|two[\\s-]?factor|2fa|authenticat\\w*)\\b`,
    "i",
);

const BODY_RES = [
    // "OTP is 482913", "OTP: 482913", "verification code - 4829"
    new RegExp(`\\b${OTP_TERM}\\b\\s*(?:is|:|-|=)\\s*[^\\n\\d]{0,20}?\\b\\d{4,8}\\b`, "i"),
    // "482913 is your OTP", "4829 is the verification code"
    new RegExp(`\\b\\d{4,8}\\b\\s*(?:is|as)\\s+(?:your|the)\\s+(?:${OTP_TERM}|verification|login|security)`, "i"),
    // "OTP for txn of INR 5,000.00 at AMAZON on card XX1234 is 482913"
    new RegExp(`\\b${OTP_TERM}\\b[^\\n]{0,160}?\\bis\\s+\\d{4,8}\\b`, "i"),
    // "use 482913 to verify", "enter code 482913"
    /\b(?:use|enter)\s+(?:code\s+)?\d{4,8}\s+(?:to|as|for)\s+(?:verify|log\s*in|sign\s*in|complete|authenticate|confirm)/i,
];

/** True when the message is an OTP / verification / login message. Bounded patterns only. */
function looksLikeOtp({ subject = "", texts = [] }) {
    if (SUBJECT_RE.test(String(subject).slice(0, 500))) return true;
    return texts.some((t) => {
        const s = String(t || "").slice(0, 20000);
        return BODY_RES.some((re) => re.test(s));
    });
}

module.exports = { checkAuthenticity, looksLikeOtp, parseFromDomain, parseAuthResults, stripComments };
