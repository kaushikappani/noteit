/**
 * The account JWT that MCP clients act with.
 *
 * `protect` honours exactly one MCP token per user — the one in
 * `login:mcp:<id>`. Minting a fresh one on every sign-in therefore signed out
 * every *other* MCP client the user had: connect ChatGPT, then Claude, and
 * ChatGPT's next call failed with a token mismatch. With OAuth, several
 * connected clients per user is the normal case, so the slot's token is reused
 * while it has a reasonable life left and only replaced when it is close to
 * expiring.
 *
 * Nothing outside the server ever holds this token: clients get a grant key
 * (or an OAuth access token, which is the same thing) that resolves to it.
 */
const jwt = require("jsonwebtoken");
const client = require("./redis");

const TOKEN_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;
// Below this, mint a fresh token rather than hand out one that grants would
// have to be cut short for.
const MIN_REMAINING_MS = 30 * 24 * 60 * 60 * 1000;

function slotKey(userId) {
    return `login:mcp:${String(userId)}`;
}

async function getOrCreateMcpToken(userId) {
    const key = slotKey(userId);

    const existing = await client.v4.get(key);
    if (existing) {
        try {
            const { id, exp } = jwt.verify(existing, process.env.JWT_SECRET);
            if (String(id) === String(userId) && exp * 1000 - Date.now() > MIN_REMAINING_MS) {
                return existing;
            }
        } catch (_) {
            // Expired or signed with a rotated secret — replace it below.
        }
    }

    // The `platform` claim is not read anywhere. It makes the payload differ
    // from the web token's: JWT timestamps are second-granular and the MCP
    // login page signs in on /login immediately before this runs, so without
    // it the two tokens can come out byte-identical, and a browser logout
    // would then delete this slot too.
    const token = jwt.sign({ id: String(userId), platform: "mcp" }, process.env.JWT_SECRET, {
        expiresIn: "365d",
    });
    await client.v4.set(key, token, { PX: TOKEN_LIFETIME_MS });
    return token;
}

/** How long a JWT has left, from its own `exp`. Used to cap grants that wrap it. */
function remainingLifeMs(token) {
    const decoded = jwt.decode(token);
    if (!decoded || !decoded.exp) return TOKEN_LIFETIME_MS;
    return Math.max(0, decoded.exp * 1000 - Date.now());
}

module.exports = { getOrCreateMcpToken, remainingLifeMs };
