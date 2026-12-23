/**
 * Which AI agent a request comes from.
 *
 * Agents reach the API only through the MCP server, which holds the account's MCP token and adds
 * X-Noteit-Agent (the connected app's name) and X-Noteit-Conn (its connection id). Both count only
 * on an MCP session (`protect` sets req.authVia); from a browser they are ignored.
 */
const isAgent = (req) => req.authVia === "mcp";

function header(req, name, max) {
    const raw = req.get(name);
    if (!raw) return "";
    try {
        // eslint-disable-next-line no-control-regex
        return decodeURIComponent(raw).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
    } catch (_) {
        return "";
    }
}

/** The agent's name, or null when the user is acting. */
const agentName = (req) => (isAgent(req) ? header(req, "x-noteit-agent", 60) || "AI agent" : null);

/** What ties a claimed task to the agent that claimed it. */
const claimKey = (req) => header(req, "x-noteit-conn", 60) || `name:${agentName(req)}`;

function agentOnly(req, res, next) {
    if (isAgent(req)) return next();
    return res.status(403).json({ message: "Only a connected agent can do this." });
}

module.exports = { isAgent, agentName, claimKey, agentOnly };
