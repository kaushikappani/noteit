/**
 * Public URLs the OAuth layer advertises.
 *
 * The issuer and the protected-resource identifier have to be the URLs the
 * client actually used, or spec-following clients reject the metadata (RFC 8414
 * §3.3 requires the issuer to match the URL the document was fetched from). On
 * Render the app sits behind a TLS-terminating proxy, so the scheme comes from
 * X-Forwarded-Proto rather than the socket.
 *
 * OAUTH_ISSUER pins it explicitly, for deployments behind a proxy that does not
 * forward the original host.
 */
function trimSlash(url) {
    return String(url).replace(/\/+$/, "");
}

function firstHeaderValue(value) {
    return String(Array.isArray(value) ? value[0] : value || "").split(",")[0].trim();
}

function publicOrigin(req) {
    if (process.env.OAUTH_ISSUER) return trimSlash(process.env.OAUTH_ISSUER);
    const proto = firstHeaderValue(req.headers["x-forwarded-proto"]) || req.protocol || "http";
    const host = firstHeaderValue(req.headers["x-forwarded-host"]) || req.headers.host;
    return `${proto}://${host}`;
}

/** RFC 9728 §3.1: the metadata URL for resource https://host/mcp is /.well-known/oauth-protected-resource/mcp. */
function protectedResourceMetadataUrl(req, mcpPath) {
    return `${publicOrigin(req)}/.well-known/oauth-protected-resource${mcpPath === "/" ? "" : mcpPath}`;
}

module.exports = { publicOrigin, protectedResourceMetadataUrl, trimSlash };
