/**
 * Reading Gmail: list candidate ids, fetch headers, then (only for messages
 * that pass the authenticity guard) fetch the body.
 *
 * The search query is a data-minimisation pre-filter — it keeps unrelated mail
 * from ever being downloaded. It is not a security control and does no
 * extraction; the guard and the model decide everything.
 */
const { fromGoogleError } = require("./errors");

// Credit alerts (salary, interest, refunds) become income drafts, hence "credited", "refund",
// "salary". Not "received": nearly every money mail that says it also says INR / Rs / ₹, which
// are already here, while on its own it would pull in every "we received your request" email.
const MONEY_TERMS = [
    "debited", "debit", "spent", "paid", "payment", "transaction", "txn",
    "purchase", "withdrawn", "UPI", "INR", "Rs", "\"₹\"", "charged", "autopay", "mandate",
    "credited", "refund", "refunded", "salary",
];

const EXCLUDED = "-in:spam -in:trash -in:drafts -in:sent -in:chats -category:promotions -category:social";

const MAX_LIST = 500;
const MAX_BODY_BYTES = 200 * 1024;

function buildQuery(afterEpochSeconds) {
    return `after:${Math.floor(afterEpochSeconds)} ${EXCLUDED} (${MONEY_TERMS.join(" OR ")})`;
}

async function listMessageIds(gmail, query, max = MAX_LIST) {
    const ids = [];
    let pageToken;
    try {
        do {
            const { data } = await gmail.users.messages.list({
                userId: "me",
                q: query,
                maxResults: Math.min(100, max - ids.length),
                pageToken,
                includeSpamTrash: false,
            });
            for (const m of (data && data.messages) || []) {
                if (typeof m.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(m.id)) ids.push(m.id);
            }
            pageToken = data && data.nextPageToken;
        } while (pageToken && ids.length < max);
    } catch (err) {
        throw fromGoogleError(err, "list_failed");
    }
    return ids.slice(0, max);
}

/** Header names → every value, in message order (the topmost header first). */
function headerMap(headers) {
    const map = new Map();
    for (const h of headers || []) {
        const name = String(h.name || "").toLowerCase();
        if (!map.has(name)) map.set(name, []);
        map.get(name).push(String(h.value || ""));
    }
    return map;
}

async function getMetadata(gmail, id) {
    try {
        const { data } = await gmail.users.messages.get({
            userId: "me",
            id,
            format: "metadata",
            metadataHeaders: ["From", "Subject", "Authentication-Results"],
        });
        const headers = headerMap(data.payload && data.payload.headers);
        return {
            id,
            internalDate: Number(data.internalDate) || 0,
            sizeEstimate: Number(data.sizeEstimate) || 0,
            labelIds: Array.isArray(data.labelIds) ? data.labelIds : [],
            from: headers.get("from") || [],
            subject: (headers.get("subject") || [""])[0],
            authResults: headers.get("authentication-results") || [],
        };
    } catch (err) {
        throw fromGoogleError(err, "get_failed");
    }
}

function decodePart(body) {
    if (!body || typeof body.data !== "string") return "";
    return Buffer.from(body.data, "base64url").toString("utf8");
}

/** First text/plain and first text/html part, walking multipart trees (attachments skipped). */
function collectBodies(payload) {
    const out = { plain: "", html: "" };
    let budget = MAX_BODY_BYTES;
    const stack = payload ? [payload] : [];
    let visited = 0;
    while (stack.length && visited < 50) {
        const part = stack.shift();
        visited += 1;
        if (part.filename) continue; // attachment
        const mime = String(part.mimeType || "").toLowerCase();
        if (mime.startsWith("multipart/")) {
            stack.push(...(part.parts || []));
            continue;
        }
        if (mime === "text/plain" && !out.plain && budget > 0) {
            out.plain = decodePart(part.body).slice(0, budget);
            budget -= out.plain.length;
        } else if (mime === "text/html" && !out.html && budget > 0) {
            out.html = decodePart(part.body).slice(0, budget);
            budget -= out.html.length;
        }
    }
    return out;
}

async function getBodies(gmail, id) {
    try {
        const { data } = await gmail.users.messages.get({ userId: "me", id, format: "full" });
        return collectBodies(data.payload);
    } catch (err) {
        throw fromGoogleError(err, "get_failed");
    }
}

module.exports = { buildQuery, listMessageIds, getMetadata, getBodies, collectBodies, MAX_LIST };
