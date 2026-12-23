/**
 * OAuth 2.1 authorization server for the Noteit MCP endpoint.
 *
 * Implements what the MCP authorization spec asks of a server, so any
 * spec-following remote MCP client (ChatGPT, Claude, Claude Code, Cursor,
 * VS Code, the MCP Inspector, …) can sign in without anything client-specific:
 *
 *   RFC 9728  protected resource metadata   /.well-known/oauth-protected-resource[/mcp]
 *   RFC 8414  authorization server metadata /.well-known/oauth-authorization-server
 *   RFC 7591  dynamic client registration   POST /oauth/register
 *             client ID metadata documents  client_id = https URL of the client's metadata
 *   OAuth 2.1 authorization code + PKCE     GET  /oauth/authorize, POST /oauth/token
 *             refresh token rotation        POST /oauth/token (grant_type=refresh_token)
 *   RFC 7009  token revocation              POST /oauth/revoke
 *   RFC 8707  resource indicators           `resource` checked on authorize and token
 *   RFC 9207  `iss` on the authorization response
 *
 * The user signs in and approves on the existing React page (/mcp-login), which
 * calls /api/oauth/approve with the browser's normal Noteit cookie.
 */
const express = require("express");
const asyncHandler = require("express-async-handler");
const { protect } = require("../middleware/protect");
const { MCP_PATH } = require("../middleware/mcp");
const { publicOrigin, protectedResourceMetadataUrl, trimSlash } = require("./urls");
const { OAuthError, withQuery, escapeHtml } = require("./util");
const clients = require("./clients");
const tokens = require("./tokens");
const { SUPPORTED_ALGS } = require("./clientAssertion");

function log(message) {
    console.log(`[noteit-oauth] ${message}`);
}

function resourceUrl(req) {
    return `${publicOrigin(req)}${MCP_PATH}`;
}

/**
 * What a private_key_jwt assertion's `aud` may be. RFC 7523 says the token
 * endpoint; newer guidance says the issuer. Either is accepted, plus the
 * endpoint actually being called (the revocation endpoint, for revoke).
 */
function assertionAudiences(req, endpointPath) {
    const issuer = publicOrigin(req);
    return [issuer, `${issuer}/oauth/token`, `${issuer}${endpointPath}`];
}

/**
 * RFC 8707: is this the resource we issue tokens for?
 *
 * Compared by host and path rather than exact string, because clients differ on
 * trailing slashes and on whether they name the server root or the MCP path —
 * and the point of the check, not minting tokens meant for some other server,
 * only needs the host.
 */
function resourceMatcher(req) {
    const ourHost = new URL(publicOrigin(req)).host.toLowerCase();
    const okPaths = new Set(["", "/", MCP_PATH, `${MCP_PATH}/`]);
    return (resource) => {
        if (typeof resource !== "string") return false;
        try {
            const url = new URL(resource);
            return url.host.toLowerCase() === ourHost && okPaths.has(url.pathname) && !url.hash;
        } catch (_) {
            return false;
        }
    };
}

function sendOAuthError(res, e) {
    if (!(e instanceof OAuthError)) {
        log(`unexpected error: ${e.stack || e.message}`);
        e = new OAuthError("server_error", "Something went wrong. Try again.", 500);
    }
    if (e.basicChallenge) res.set("WWW-Authenticate", 'Basic realm="noteit"');
    res.set("Cache-Control", "no-store");
    res.status(e.status).json({ error: e.error, ...(e.description ? { error_description: e.description } : {}) });
}

/** Errors before the redirect URI is trusted are shown, never redirected (RFC 6749 §4.1.2.1). */
function errorPage(res, status, title, detail) {
    res.status(status)
        .set("Content-Type", "text/html; charset=utf-8")
        .set("Cache-Control", "no-store")
        .send(
            `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">` +
                `<title>NoteIt — ${escapeHtml(title)}</title></head>` +
                `<body style="font-family:system-ui,sans-serif;background:#1e1b3a;color:#eee;display:flex;` +
                `align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px">` +
                `<div style="max-width:440px"><h2>${escapeHtml(title)}</h2><p style="opacity:.75">${escapeHtml(detail)}</p></div>` +
                `</body></html>`
        );
}

function singleParam(value) {
    return typeof value === "string" ? value : undefined;
}

function mountOAuth(app) {
    // ── Discovery ────────────────────────────────────────────────────────────

    const protectedResource = (req, res) => {
        res.set("Cache-Control", "public, max-age=3600").json({
            resource: resourceUrl(req),
            authorization_servers: [publicOrigin(req)],
            scopes_supported: [tokens.SCOPE],
            bearer_methods_supported: ["header"],
            resource_name: "NoteIt",
            resource_documentation: `${publicOrigin(req)}/mcp-login`,
        });
    };
    const resourceMetadataPaths = ["/.well-known/oauth-protected-resource"];
    if (MCP_PATH !== "/") resourceMetadataPaths.push(`/.well-known/oauth-protected-resource${MCP_PATH}`);
    app.get(resourceMetadataPaths, protectedResource);

    app.get("/.well-known/oauth-authorization-server", (req, res) => {
        const issuer = publicOrigin(req);
        res.set("Cache-Control", "public, max-age=3600").json({
            issuer,
            authorization_endpoint: `${issuer}/oauth/authorize`,
            token_endpoint: `${issuer}/oauth/token`,
            registration_endpoint: `${issuer}/oauth/register`,
            revocation_endpoint: `${issuer}/oauth/revoke`,
            scopes_supported: [tokens.SCOPE],
            response_types_supported: ["code"],
            response_modes_supported: ["query"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic", "private_key_jwt"],
            token_endpoint_auth_signing_alg_values_supported: SUPPORTED_ALGS,
            revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic", "private_key_jwt"],
            revocation_endpoint_auth_signing_alg_values_supported: SUPPORTED_ALGS,
            client_id_metadata_document_supported: true,
            authorization_response_iss_parameter_supported: true,
        });
    });

    // Not an OpenID provider. Answer as JSON so the React catch-all doesn't
    // serve index.html with a 200, which clients read as broken metadata.
    app.get("/.well-known/openid-configuration", (req, res) => {
        res.status(404).json({ error: "not_found", message: "Not an OpenID provider. Use /.well-known/oauth-authorization-server." });
    });

    // ── Endpoints clients call ───────────────────────────────────────────────

    const oauth = express.Router();

    oauth.post("/register", asyncHandler(async (req, res) => {
        try {
            const registered = await clients.registerClient(req.body);
            log(`registered client ${registered.client_id} (${registered.client_name || "unnamed"}) → ${registered.redirect_uris.join(", ")}`);
            res.set("Cache-Control", "no-store").status(201).json(registered);
        } catch (e) {
            sendOAuthError(res, e);
        }
    }));

    oauth.get("/authorize", asyncHandler(async (req, res) => {
        const q = req.query;
        const clientId = singleParam(q.client_id);
        const requestedRedirect = singleParam(q.redirect_uri);

        // 1. Until the client and redirect URI check out, errors go to the user.
        if (!clientId) return errorPage(res, 400, "Invalid sign-in request", "The request is missing client_id.");

        let oauthClient;
        try {
            oauthClient = await clients.resolveClient(clientId);
        } catch (e) {
            return errorPage(res, 400, "Unknown application", e.description || e.message);
        }
        if (!oauthClient) {
            return errorPage(res, 400, "Unknown application",
                "This application is not registered with NoteIt, or its registration expired. Remove and re-add the connector.");
        }

        const redirectUri = clients.resolveRedirectUri(oauthClient, requestedRedirect);
        if (!redirectUri) {
            return errorPage(res, 400, "Invalid redirect", "The redirect_uri does not match any registered for this application.");
        }

        // 2. From here on, errors are reported back to the client.
        const issuer = publicOrigin(req);
        const state = singleParam(q.state);
        const fail = (error, description) =>
            res.redirect(302, withQuery(redirectUri, { error, error_description: description, state, iss: issuer }));

        if (singleParam(q.response_type) !== "code") return fail("unsupported_response_type", "Only response_type=code is supported");

        const codeChallenge = singleParam(q.code_challenge);
        if (!codeChallenge || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) {
            return fail("invalid_request", "A PKCE code_challenge is required");
        }
        if ((singleParam(q.code_challenge_method) || "plain") !== "S256") {
            return fail("invalid_request", "code_challenge_method must be S256");
        }

        const resource = singleParam(q.resource);
        if (q.resource !== undefined && !resourceMatcher(req)(resource)) {
            return fail("invalid_target", "This server only issues tokens for its MCP endpoint");
        }

        const requestId = await tokens.savePendingRequest({
            clientId: oauthClient.client_id,
            redirectUri,
            redirectUriGiven: Boolean(requestedRedirect),
            codeChallenge,
            state,
            // One scope covers everything the MCP tools can do; whatever was
            // asked for, this is what is granted (RFC 6749 §3.3 allows it).
            scope: tokens.SCOPE,
            resource: resource || resourceUrl(req),
            issuer,
        });

        // The login page is the React app. DOMAIN is where it is served, which
        // differs from this host in local dev (CRA on :3000, API on :5500).
        const loginBase = trimSlash(process.env.DOMAIN || issuer);
        res.redirect(302, `${loginBase}/mcp-login?request=${encodeURIComponent(requestId)}`);
    }));

    oauth.post("/token", asyncHandler(async (req, res) => {
        try {
            const oauthClient = await clients.authenticateClient(req, { audiences: assertionAudiences(req, "/oauth/token") });
            const body = req.body || {};
            const resourceMatches = resourceMatcher(req);
            const resource = singleParam(body.resource);
            let result;

            if (body.grant_type === "authorization_code") {
                result = await tokens.redeemAuthorizationCode({
                    code: singleParam(body.code),
                    oauthClient,
                    redirectUri: singleParam(body.redirect_uri),
                    codeVerifier: singleParam(body.code_verifier),
                    resource,
                    resourceMatches,
                });
                log(`issued tokens to ${oauthClient.client_id} (${oauthClient.client_name || "unnamed"})`);
            } else if (body.grant_type === "refresh_token") {
                result = await tokens.refreshTokens({
                    refreshToken: singleParam(body.refresh_token),
                    oauthClient,
                    resource,
                    resourceMatches,
                });
            } else {
                throw new OAuthError("unsupported_grant_type", "Supported: authorization_code, refresh_token");
            }

            await clients.touchClient(oauthClient);
            res.set("Cache-Control", "no-store").set("Pragma", "no-cache").json(result);
        } catch (e) {
            sendOAuthError(res, e);
        }
    }));

    oauth.post("/revoke", asyncHandler(async (req, res) => {
        try {
            const oauthClient = await clients.authenticateClient(req, { audiences: assertionAudiences(req, "/oauth/revoke") });
            await tokens.revokeToken({ token: singleParam((req.body || {}).token), oauthClient });
            res.set("Cache-Control", "no-store").status(200).json({});
        } catch (e) {
            sendOAuthError(res, e);
        }
    }));

    app.use("/oauth", oauth);

    // ── Endpoints the consent page (/mcp-login?request=…) calls ──────────────

    const consent = express.Router();

    consent.get("/request/:id", asyncHandler(async (req, res) => {
        const pending = await tokens.loadPendingRequest(req.params.id);
        if (!pending) {
            return res.status(404).json({ message: "This sign-in request has expired. Start the connection again from your app." });
        }
        const oauthClient = await clients.resolveClient(pending.clientId).catch(() => null);
        if (!oauthClient) return res.status(404).json({ message: "The application asking for access is no longer registered." });
        res.set("Cache-Control", "no-store").json(clients.describeClient(oauthClient, pending.redirectUri));
    }));

    consent.post("/approve", protect, asyncHandler(async (req, res) => {
        const pending = await tokens.takePendingRequest((req.body || {}).request);
        if (!pending) {
            return res.status(400).json({ message: "This sign-in request has expired. Start the connection again from your app." });
        }
        const code = await tokens.createAuthorizationCode(pending, req.user._id, { access: (req.body || {}).access });
        log(`user ${req.user._id} approved ${pending.clientId}`);
        res.set("Cache-Control", "no-store").json({
            redirect: withQuery(pending.redirectUri, { code, state: pending.state, iss: pending.issuer }),
        });
    }));

    consent.post("/deny", asyncHandler(async (req, res) => {
        const pending = await tokens.takePendingRequest((req.body || {}).request);
        if (!pending) return res.status(400).json({ message: "This sign-in request has already expired." });
        res.set("Cache-Control", "no-store").json({
            redirect: withQuery(pending.redirectUri, {
                error: "access_denied",
                error_description: "The user declined access",
                state: pending.state,
                iss: pending.issuer,
            }),
        });
    }));

    app.use("/api/oauth", consent);

    log(`authorization server mounted — resource metadata at ${resourceMetadataPaths.join(", ")}`);
}

module.exports = { mountOAuth, resourceMatcher, protectedResourceMetadataUrl };
