/**
 * Where the account is signed in, for the Profile page.
 *
 *   GET    /api/users/sessions        → { devices: [web, mobile], apps: [MCP connections] }
 *   DELETE /api/users/sessions/web    → sign the web browser out
 *   DELETE /api/users/sessions/mobile → sign the mobile app out
 *   DELETE /api/users/sessions/apps   → disconnect every AI app at once
 *   DELETE /api/users/sessions/<id>   → disconnect one AI app (OAuth or browser sign-in)
 *   PUT    /api/users/sessions/<id>/access { access } → what an AI app may do (read | write | full)
 *
 * Web and mobile each have exactly one login slot (`login:<platform>:<id>`,
 * which `protect` checks on every request), so "signing out" a device is
 * deleting its slot. AI apps are the MCP connections in mcpConnections.js.
 */
const express = require("express");
const asyncHandler = require("express-async-handler");
const jwt = require("jsonwebtoken");
const { protect } = require("../middleware/protect");
const { browserOnly } = require("../middleware/browserSession");
const client = require("../middleware/redis");
const connections = require("../middleware/mcpConnections");
const { resolveClient } = require("../oauth/clients");

const router = express.Router();

const DEVICE_NAMES = { web: "Web browser", mobile: "Mobile app" };

/** Name an OAuth connection recorded before its client's name was known. */
async function appName(conn) {
    if (conn.clientName) return conn.clientName;
    if (conn.clientId) {
        try {
            const c = await resolveClient(conn.clientId);
            if (c && c.client_name) return c.client_name;
        } catch (_) {
            // registration gone or metadata unreachable — fall through
        }
    }
    return conn.kind === "oauth" ? "AI app" : "AI assistant";
}

function hostOf(url) {
    try {
        return url ? new URL(url).host : null;
    } catch (_) {
        return null;
    }
}

router.get("/", protect, asyncHandler(async (req, res) => {
    const userId = String(req.user._id);
    const current = req.cookies && req.cookies.token;

    const devices = [];
    for (const kind of ["web", "mobile"]) {
        const token = await client.v4.get(`login:${kind}:${userId}`);
        if (!token) continue;
        const decoded = jwt.decode(token) || {};
        devices.push({
            id: kind,
            kind,
            name: DEVICE_NAMES[kind],
            current: token === current,
            signedInAt: decoded.iat ? decoded.iat * 1000 : null,
            expiresAt: decoded.exp ? decoded.exp * 1000 : null,
        });
    }

    const apps = [];
    for (const conn of await connections.listConnections(userId)) {
        apps.push({
            id: conn.id,
            kind: conn.kind,
            name: await appName(conn),
            site: hostOf(conn.clientUri) || hostOf(conn.clientId),
            access: conn.access,
            connectedAt: conn.createdAt,
            lastUsedAt: conn.lastUsedAt,
            expiresAt: conn.expiresAt,
        });
    }

    res.set("Cache-Control", "no-store").json({ devices, apps });
}));

// Browser sessions only: an agent must not be able to widen its own access.
router.put("/:id/access", protect, ...browserOnly, asyncHandler(async (req, res) => {
    const { access } = req.body || {};
    if (!connections.isAccess(access)) return res.status(400).json({ message: "Choose read, write or full" });
    if (!connections.isConnId(req.params.id) || !(await connections.setAccess(String(req.user._id), req.params.id, access))) {
        return res.status(404).json({ message: "That app is not connected" });
    }
    return res.json({ access });
}));

router.delete("/:id", protect, asyncHandler(async (req, res) => {
    const userId = String(req.user._id);
    const { id } = req.params;
    const current = req.cookies && req.cookies.token;

    if (id === "web" || id === "mobile") {
        const key = `login:${id}:${userId}`;
        const token = await client.v4.get(key);
        if (!token) return res.status(404).json({ message: `Not signed in on ${DEVICE_NAMES[id].toLowerCase()}` });
        await client.v4.del(key);
        const signedOut = token === current;
        if (signedOut) res.clearCookie("token");
        return res.json({ removed: true, signedOut });
    }

    if (id === "apps") {
        // Every connection, plus the one JWT they all act through — which also
        // catches any old sign-in that never got a connection recorded.
        await connections.removeAllConnections(userId);
        await client.v4.del(`login:mcp:${userId}`);
        return res.json({ removed: true });
    }

    if (!connections.isConnId(id) || !(await connections.removeConnection(userId, id))) {
        return res.status(404).json({ message: "That app is not connected" });
    }
    return res.json({ removed: true });
}));

module.exports = router;
