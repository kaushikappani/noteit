# Gmail → expense drafts

Users link Gmail (read-only). Bank, card and UPI debit alerts become expense
**drafts** on the expense page, and credit alerts (salary, interest, refunds)
become **income drafts**; the user accepts them (optionally after editing)
or declines them. An ML model that runs **inside this server** reads the emails:
no email content is sent to any outside AI service.

```
Gmail ─ list ids (10-day window, money keywords) ─ ledger dedupe
  ─ headers ─ GUARD: mailbox labels, Gmail-verified sender (DMARC/DKIM), OTP subject
  ─ body ─ normalise ─ GUARD: OTP body, lookalike scripts
  ─ ONNX model (type + entities + category) ─ per-user category memory
  ─ ExpenseDraft (30-day TTL, kind expense | income) ─ Accept → Expenses or Income | Decline → deleted
```

Income drafts (model types `INCOME`, and `REFUND` filed under the Refund category) are
held to a stricter bar than expenses: the type must clear the `review` threshold, not just
`typeFloor`, and every income draft is marked "Check". The model learnt credits from
synthetic emails only, and a transfer between your own accounts, or a merchant's "refund
initiated" mail followed by the bank's credit alert, look just like income.

## Files

| File | What it does |
|---|---|
| `config.js` | env settings, `isConfigured()` |
| `secretBox.js` | AES-256-GCM for refresh tokens (AAD = key version + user id) |
| `googleOAuth.js` | PKCE auth URL, code exchange, per-call Gmail clients, revoke |
| `accounts.js` | link / delink / status |
| `gmailFetch.js` | list ids, headers, bodies |
| `guard.js` | the pre-model code guard (authenticity + OTP) |
| `emailText.js` | HTML → normalised text |
| `ml/tokenizer.js` | WordPiece with character offsets |
| `ml/model.js` | loads the pinned ONNX model, runs it |
| `ml/understand.js`, `ml/decode.js` | logits → type, entity spans, category, embedding |
| `drafts.js` | understanding → expense or income draft (thresholds, review flags) |
| `personalMemory.js` | per-user "you filed this merchant as …" memory |
| `sync.js`, `scheduler.js` | the sync run; every 30 min + catch-up on boot |
| `routes/gmailIntegration.js` | `/api/integrations/gmail/{status,connect,callback,sync}`, `DELETE /` |
| `routes/expenses.js` | `/api/expenses/drafts`, `…/drafts/:id/accept`, `DELETE …/drafts/:id` |

## Setup

### 1. Google Cloud
1. Create (or pick) a project → **APIs & Services → Library** → enable **Gmail API**.
2. **OAuth consent screen**: External; app name, support email, logo, **privacy
   policy URL** (must describe Gmail data use, see below). Add scope
   `https://www.googleapis.com/auth/gmail.readonly`.
3. **Publishing status → In production.** (In "Testing", refresh tokens expire
   after 7 days and every user must be listed as a test user.)
4. **Credentials → Create OAuth client ID → Web application.** Authorised
   redirect URIs:
   - `https://<your-domain>/gmail-callback.html`
   - `http://localhost:3000/gmail-callback.html` (development)

`gmail.readonly` is a *restricted* scope. Until Google verifies the app, users
see an "unverified app" warning and the app is capped at **100 users, ever**.
Opening it to everyone needs Google's restricted-scope verification plus a CASA
security assessment; before applying, add security headers (helmet/CSP/HSTS),
stop showing ads on the expense page, and make the privacy policy state Limited
Use compliance: Gmail data is used only to create the user's own drafts, is never
read by humans, never used for ads, never used to train shared models, and is
deleted on delink.

### 2. Environment (Render env group and `.env`)

| Variable | Required | Notes |
|---|---|---|
| `GMAIL_INTEGRATION_ENABLED` | yes | `true` to turn the feature on |
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` | yes | from step 1 |
| `GOOGLE_OAUTH_REDIRECT_URI` | yes | exactly `https://<your-domain>/gmail-callback.html` |
| `GMAIL_TOKEN_ENC_KEY` | yes | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` — keep it ONLY in env; losing it means every user must re-link |
| `GMAIL_TOKEN_ENC_KEY_VERSION` | no | default `1`; bump when rotating |
| `GMAIL_TOKEN_ENC_KEYS_OLD` | no | `1:<old base64 key>` during a rotation |
| `GMAIL_MODEL_SHA256` | yes in production | sha256 of `model.onnx`, printed by `ml/export_onnx.py` |
| `GMAIL_MODEL_DIR` | no | default `ml-models/txn-encoder` |
| `GMAIL_SYNC_INTERVAL_MIN` | no | default `30` |
| `GMAIL_SYNC_SCHEDULER` | no | `false` disables the background job (Sync now / sync-on-open still work) |
| `GMAIL_INFERENCE_CAP_PER_USER_DAY` / `_GLOBAL_DAY` | no | defaults 300 / 20000 |
| `ONNXRUNTIME_NODE_INSTALL` | no | `skip` — the repo's `.npmrc` already sets this so `npm install` on Render doesn't download CUDA binaries; set the env var only if a future npm stops honouring `.npmrc` |

Without the required variables the feature reports `enabled: false` and the UI hides itself.

### 3. The model
Drafts appear only once a trained model is installed. Train and export it with
the toolkit in [`ml/`](../../ml/README.md), then copy `model.onnx`, `vocab.txt`,
`manifest.json` and `tokenizer_parity.json` into `ml-models/txn-encoder/`, set
`GMAIL_MODEL_SHA256`, and run `npm test` (the tokenizer parity test then runs
against the real vocabulary). Until then users can link Gmail and the UI says
drafts will start once the model is installed.

## Security notes
- Refresh tokens: encrypted at rest, `select: false`, never on `User` (which is
  returned by `/api/users/info` and cached in Redis), never logged or returned.
  Access tokens exist only in memory during a sync; a fresh OAuth client is
  built per sync so users' tokens can't mix.
- OAuth: single-use `state` bound to the user (consumed before it is checked),
  PKCE S256, fixed redirect URI, exact scope check, one mailbox per account.
  The callback is a static page with no third-party scripts (the SPA loads ads)
  and `no-referrer`, and it strips the code from the URL immediately.
- Google/gaxios errors are converted to `{code, status}` with no `cause`, because
  gaxios leaves the bearer token in `err.config`.
- Routes: website/app sessions only (MCP tokens get 403), JSON-only bodies
  (415 otherwise), `Sec-Fetch-Site: cross-site` refused, per-user rate limits.
- The model is refused unless its sha256 matches `GMAIL_MODEL_SHA256` (production).
- Delink revokes the Google grant and deletes the link, drafts, ledger and memory;
  a sync running at that moment notices the rotated `generation` and cleans up.
- Logs carry user ids, counts and error codes only.

## Tests
`npm test` — guard (spoofing, forged headers, OTP, ReDoS), encryption, text
normalisation, tokenizer offsets, BIO decoding, draft rules, error scrubbing,
validation, and the full ONNX inference path against a tiny fake model
(`__tests__/fixtures/make_fake_model.py`).
