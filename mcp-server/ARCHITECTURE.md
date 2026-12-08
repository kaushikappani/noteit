# How the Noteit MCP setup fits together

Three independent pieces. Noteit does not know the extension exists, and the
extension does not know Noteit exists — they meet over plain MCP.

```
┌────────────────────┐   MCP / JSON-RPC over HTTP   ┌──────────────────────────┐
│  Any MCP client    │ ───────────────────────────► │  Noteit MCP server       │
│  (TL;DR extension, │                              │  mcp-server/src/         │
│   Claude Desktop,  │ ◄─────────────────────────── │  20 tools                │
│   inspector, …)    │      tool results + _meta    └───────────┬──────────────┘
└────────────────────┘                                          │ HTTP + cookie
                                                                ▼
                                                  ┌──────────────────────────┐
                                                  │  Noteit REST API         │
                                                  │  routes/*.js  + Mongo    │
                                                  │  + Redis                 │
                                                  └──────────────────────────┘
```

The MCP server is a **translator, not a data store**. Every tool turns into an
ordinary call to the Noteit REST API with the user's JWT replayed as a cookie —
the same API the web app uses, with the same `protect` middleware in front.

## Where it runs

Two ways, same code:

| Mode | Entry point | Used for |
| --- | --- | --- |
| **Mounted** (production) | `middleware/mcp.js` mounts the handlers into the Express app at `/mcp` | The deployed server |
| **Standalone** | `node mcp-server/src/index.js` (`--http` or stdio) | Local dev, Claude Desktop, the inspector |

Transports: streamable HTTP at `/mcp` (current spec) and legacy SSE at
`/mcp/sse` + `/mcp/messages`. Replies default to plain JSON — SSE through a
compressing proxy is where hosted MCP usually breaks.

## Signing in

Nobody types a password into a chat. There are two flows.

### OAuth 2.1 (hosted `/mcp`, the default)

The Noteit app is its own authorization server (`oauth/`), built to the MCP
authorization spec so any OAuth-capable MCP client works without anything
client-specific: protected resource metadata, authorization server metadata,
dynamic client registration *and* client ID metadata documents, authorization
code + PKCE, rotating refresh tokens, revocation.

```
 client                    Noteit app                                   browser
   │  POST /mcp (no token)     │                                           │
   ├──────────────────────────►│ 401 WWW-Authenticate: resource_metadata=… │
   │  GET /.well-known/…       │                                           │
   │  POST /oauth/register     │ client_id                                 │
   │  open /oauth/authorize ───┼──────────────────────────────────────────►│
   │                           │ 302 → /mcp-login?request=…  (consent)     │
   │                           │◄── POST /api/oauth/approve (cookie) ──────┤
   │                           │ code → redirect_uri                       │
   │  POST /oauth/token        │ verify PKCE, issue grant key "nk_…"       │
   │  Authorization: Bearer nk_… on every /mcp request                     │
```

The access token **is a grant key** (below). `/mcp` already resolves
`Bearer nk_…` per request on whatever session it lands on, so issuing one is all
OAuth needs to do — the tool layer does not know OAuth exists. This also makes
OAuth clients immune to session loss, which matters: ChatGPT does not reliably
reuse an MCP session between tool calls, and the device-code flow below lives in
the session.

With `MCP_REQUIRE_AUTH` on (the default when mounted), every `/mcp` request
without a valid token gets the `401` challenge.

All OAuth clients of one user share the one `login:mcp:<id>` JWT, which is
reused while it has more than 30 days left (`middleware/mcpToken.js`). Minting a
fresh one per sign-in would sign every other MCP client out.

### `start_login` device-code flow (stdio, standalone, or `MCP_REQUIRE_AUTH=false`)

A device-code flow with **two** secrets, which is the part worth understanding.

```
 client                MCP server                 Noteit API              browser
   │  start_login          │                          │                      │
   ├──────────────────────►│  GET /mcp/auth           │                      │
   │                       ├─────────────────────────►│  mint code + secret  │
   │  login URL (code)     │◄─────────────────────────┤  store sha256(secret)│
   │◄──────────────────────┤  keeps the secret        │                      │
   │                       │                          │   user opens URL     │
   │                       │                          │◄─────────────────────┤
   │                       │                          │  POST /mcp/exchange  │
   │                       │                          │  (cookie-authed)     │
   │  check_login          │                          │                      │
   ├──────────────────────►│  GET /mcp/token          │                      │
   │                       │  ?code=…&secret=…        │                      │
   │                       ├─────────────────────────►│  returns the JWT,    │
   │  ✅ + _meta credential │◄─────────────────────────┤  burns the code      │
   │◄──────────────────────┤  mints a grant           │                      │
```

- **`code`** rides in the login URL, so it ends up in the chat and in the model's
  prompt. It cannot be kept quiet — the user has to click it.
- **`secret`** never leaves the MCP server's session memory. Redeeming needs
  both, so reading the URL back out of a transcript buys nothing.
- The **JWT** never goes to the client and is never printed. It lives in the
  per-session API client.

The deposit puts a **365-day token in its own `login:mcp:<id>` slot** (reusing
the slot's current token while it has life left) rather than copying the
browser's cookie. There is only one slot per platform,
so while MCP shared the web slot, the next ordinary sign-in on the website
overwrote it and every MCP call started failing with a token mismatch — a large
part of what "I keep having to log in again" actually was. `protect` accepts all
three slots, so the browser and the AI client no longer disturb each other in
either direction.

(The token carries a `platform: "mcp"` claim nothing reads. JWT timestamps are
second-granular and the deposit runs immediately after `/login`, so without it
the two tokens come out byte-identical and a browser logout would delete both
slots.)

## Staying signed in

The problem this solves: the session map is process memory, the deployment is
Render's free plan, and a free plan stops the process after ~15 idle minutes.
Every cold start used to be a silent mass logout — the client dutifully replayed
a session id the new process had never heard of, got a 404, re-handshook into a
fresh signed-out session, and the user logged in again with a token that was
still good for eleven more months.

So the login moved out of process memory:

```
check_login  ──►  mint grant key "nk_…"
                  store sha256(key) → { jwt } in Redis, 365d
                  hand the key to the client in the result's `_meta`

every later   ──►  Authorization: Bearer nk_…
request           server looks it up, binds the JWT to whatever session
                  this client happens to be on now
```

`_meta` is out-of-band by design: the client renders `content` into the prompt
and reads `_meta` separately, so the credential never reaches the model.

What survives what:

| Event | Session id | Login |
| --- | --- | --- |
| MV3 service worker torn down | survives (storage.local) | survives |
| MCP server restart / redeploy | lost, re-handshakes | **survives** (grant) |
| Second instance / no sticky routing | lost, re-handshakes | **survives** (grant) |
| Session evicted at the 500 cap | lost, re-handshakes | **survives** (grant) |
| `logout` tool | kept | revoked, both ends |
| Signing in / out on the website | unaffected | **survives** (separate slot) |

A grant is revocable; the raw JWT is not. That is the other reason to hand out a
grant rather than the token itself.

## This does not couple the two projects

- **Any MCP client works.** On the hosted endpoint, any client that speaks
  standard MCP OAuth signs in with it. Locally (stdio, standalone), clients that
  ignore `_meta` get the session-bound `start_login` behaviour, unchanged.
  Nothing in `mcp-server/` mentions the extension. A client that only knows
  `start_login` — the extension before it has a grant key — needs OAuth support
  or `MCP_REQUIRE_AUTH=false` to sign in to the hosted endpoint for the first time.
- **The extension is generic.** It implements "if a server sends a `_meta`
  credential, store it and replay it", with no mention of Noteit. Any MCP server
  can use the same convention.
- **The wire format is ordinary.** The grant is a standard
  `Authorization: Bearer` header, so a client that can set a static header can
  use one too.

The `mcp.client/credential` `_meta` key is a convention these two agree on, not a
spec feature, and neither side requires the other to implement it.

## Storage

| What | Where | Lifetime |
| --- | --- | --- |
| Account JWT | Redis `login:<platform>:<id>` — one slot each for web, mobile, mcp — plus the cookie | 365 days, revoked on logout |
| Pending login code | Redis `mcp_auth:<code>` (secret hashed) | 5 minutes, single use |
| Grant | Redis `mcp_grant:<sha256(key)>` | 365 days (OAuth access tokens: 7 days), capped to the token's remaining life; revoked by `logout` |
| OAuth client registration | Redis `oauth_client:<client_id>` (secret hashed) | 365 days, renewed on every token issue |
| OAuth pending request / code | Redis `oauth_req:<id>` / `oauth_code:<sha256(code)>` | 10 / 5 minutes, single use |
| OAuth refresh token | Redis `oauth_refresh:<sha256(token)>` | 365 days, rotated on use (60 s grace) |
| Client metadata document cache | Redis `oauth_cimd:<sha256(url)>` | 1 hour |
| MCP connection (one per signed-in AI app) | Redis hash `mcp_conn:<userId>` + last-used `mcp_conn_seen:<userId>` | until its refresh token / grant expires. Every grant and refresh token carries its `connId`; deleting the entry (Profile → Disconnect, `logout`, revocation) kills them all at their next check |
| MCP session | MCP server process memory | 30 days idle, cap 500 |
| Grant key (client copy) | `chrome.storage.local` — never `.sync` | until revoked |
| Session id (client copy) | `chrome.storage.local` | 30 days |

## Config

Everything has a working default; see `.env.example`. The ones that matter:

- `NOTEIT_API_URL` — backend origin. Unset when mounted (loops back to `$PORT`).
- `MCP_PATH` — defaults to `/mcp`.
- `MCP_ALLOWED_ORIGINS` — extra browser origins allowed to drive `/mcp`. No
  Origin, browser extensions, and the server's own origin are always allowed;
  other web pages are refused.
- `MCP_HTTP_ENABLED=false` — don't mount `/mcp` at all.

Standalone mode keeps grants in memory rather than Redis, so they die with the
process. Fine for stdio and local work; the mounted build is the one people log
into.
