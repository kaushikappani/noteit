/* =====================================================================================
 * Offline support: caching, the offline note-edit queue and updates.
 * (Web push for reminders is further down.)
 *
 * - Navigations: network first, falling back to the cached app shell (/index.html).
 * - /static/*: cache first (CRA puts a content hash in every file name).
 * - The API GETs the app needs to open offline: network first, falling back to the last good
 *   copy, which is marked with an `X-NoteIt-Offline: 1` header.
 * - Text edits of a note (PUT /api/notes/:id) that can't reach the server are queued in
 *   IndexedDB, answered with 202 and replayed in order later (Background Sync, worker
 *   start-up, the page's "online" message).
 * Nothing else is touched: other methods and APIs, sign-in/out, MCP/OAuth, cross-origin.
 *
 * sw.js lives in public/, so a new frontend build doesn't change it and doesn't update the
 * worker. The shell refreshes itself instead: when a navigation brings a different
 * index.html, the build files are re-read from /asset-manifest.json. Bump CACHE_VERSION only
 * when the caching rules here change (old caches are dropped on activate).
 * ===================================================================================== */

const CACHE_VERSION = "v1";
const SHELL_CACHE = `noteit-shell-${CACHE_VERSION}`; // index.html, manifest, icons
const STATIC_CACHE = `noteit-static-${CACHE_VERSION}`; // /static/* build files
const API_CACHE = `noteit-api-${CACHE_VERSION}`; // last good copy of the API reads below
const OWN_CACHES = [SHELL_CACHE, STATIC_CACHE, API_CACHE];
const SHELL_URL = "/index.html";
const SHELL_FILES = ["/manifest.json", "/noteIcon.jpg", "/icon512_maskable.png", "/icon512_rounded.png"];
// Files of earlier builds pile up in the static cache; past this many the oldest go.
const STATIC_LIMIT = 120;
// A navigation slower than this opens the cached shell (the server may be waking up); the
// fresh page still lands in the cache for next time.
const NAVIGATION_TIMEOUT = 6000;

const MSG_SOURCE = "noteit-sw";
const SYNC_TAG = "noteit-note-edits";
const OFFLINE_HEADER = "X-NoteIt-Offline";

// Under the CRA dev server nothing is cached, so hot reload keeps working. (A dev server on
// another port is caught at install: its asset-manifest lists the unhashed bundle.js.)
const DEV_SERVER = self.location.port === "3000";

// Never answered from here, whatever else matches.
const NEVER = [
    /^\/api\/users\/(login|logout)(\/|$)/,
    /^\/api\/integrations\//,
    /^\/api\/oauth\//,
    /^\/api\/remainders\/[^/]+\/(snooze|done)$/, // reminder actions sent from notifications
    /^\/mcp(\/|$)/,
    /^\/oauth(\/|$)/,
    /^\/\.well-known\//,
    /^\/gpt(\/|$)/,
];
const SESSION_CHANGE = /^\/api\/users\/(login|logout)(\/|$)/;

const NOTE_ID = "[0-9a-fA-F]{24}";
const NOTE_EDIT = new RegExp(`^/api/notes/(${NOTE_ID})$`);
const NOTE_DETAIL = new RegExp(`^/api/notes/(${NOTE_ID})/h0$`);
const NOTE_LISTS = /^\/api\/notes(\/archived)?$/;
const API_READS = [
    /^\/api\/notes\/shared$/,
    new RegExp(`^/api/notes/${NOTE_ID}/h[1-3]$`), // a note's saved versions (h0 is NOTE_DETAIL)
    /^\/api\/users\/(info|verifytoken)$/, // verifytoken: the sign-in page's "already signed in?" check
    /^\/api\/remainders$/,
    /^\/api\/expenses(\/(summary|drafts|budgets))?$/, // the Home page reads these too
    /^\/api\/agent\/(desk|rules|memories)$/,
    new RegExp(`^/api/apps(/${NOTE_ID})?$`), // My apps, and one app with its latest entries
    new RegExp(`^/api/discover(/home|/pages(/${NOTE_ID})?)?$`),
];
// Fields of a plain text edit. Pin, archive and colour are toggles on the server, so replaying
// one later could flip it back: those requests are never queued.
const EDIT_FIELDS = ["title", "content", "category"];

// SPA routes only: not the server's own pages or files such as /gmail-callback.html.
const isAppPage = (path) =>
    !/^\/(api|mcp|oauth|gpt|static|uploads|\.well-known)(\/|$)/.test(path) && !/\.[a-z0-9]+$/i.test(path);

const noop = () => {};

/* ------------------------------------------------------------------ lifecycle */

self.addEventListener("install", (event) => {
    // Take over at once; the page offers "Updated — reload" rather than waiting for every tab
    // to close (it never reloads by itself, so nothing typed is lost).
    self.skipWaiting();
    event.waitUntil(precacheShell().catch(noop)); // no manifest (dev) just means no offline shell
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((names) => Promise.all(names.filter((n) => n.startsWith("noteit-") && !OWN_CACHES.includes(n)).map((n) => caches.delete(n))))
            .then(() => self.clients.claim())
    );
});

let enabledCheck = null;
/** Caching is on once a production shell has been precached (never under the dev server). */
function cachingEnabled() {
    if (DEV_SERVER) return Promise.resolve(false);
    if (!enabledCheck) enabledCheck = caches.has(SHELL_CACHE).catch(() => false);
    return enabledCheck;
}

/** Cache this build's files from /asset-manifest.json. Resolves false where there is none (dev). */
async function precacheShell() {
    if (DEV_SERVER) return false;
    const res = await fetch("/asset-manifest.json", { cache: "no-store" });
    if (!res.ok) return false;
    const manifest = await res.json();
    const files = Object.values((manifest && manifest.files) || {}).filter((u) => typeof u === "string");
    if (!files.length || files.some((u) => /\/static\/js\/bundle\.js$/.test(u))) return false; // dev build
    const current = files.filter((u) => u.startsWith("/static/") && !u.endsWith(".map") && !u.endsWith(".txt"));

    const staticCache = await caches.open(STATIC_CACHE);
    const have = new Set((await staticCache.keys()).map((r) => new URL(r.url).pathname));
    await Promise.all(current.filter((u) => !have.has(u)).map((u) => staticCache.add(u).catch(noop)));

    const shell = await caches.open(SHELL_CACHE);
    await Promise.all(
        [SHELL_URL, ...SHELL_FILES].map((u) =>
            fetch(u, { cache: "no-cache" }).then((r) => (r.ok ? shell.put(u, r) : undefined)).catch(noop)
        )
    );
    enabledCheck = Promise.resolve(true);

    // Keyed in insertion order, so the oldest builds' files go first; never this build's.
    const keys = await staticCache.keys();
    const keep = new Set(current);
    let excess = keys.length - STATIC_LIMIT;
    for (const req of keys) {
        if (excess <= 0) break;
        if (keep.has(new URL(req.url).pathname)) continue;
        await staticCache.delete(req);
        excess -= 1;
    }
    return true;
}

/** A navigation brought index.html: keep it, and re-read the build files if it's a new build. */
async function rememberShell(response, exceptClientId) {
    const html = await response.text();
    const shell = (await cachingEnabled()) ? await caches.open(SHELL_CACHE) : null;
    const old = shell && (await shell.match(SHELL_URL));
    const oldHtml = old ? await old.text() : null;
    if (html === oldHtml) return;
    // No shell yet (e.g. the install-time precache failed): only a production build gets one.
    if (!shell && !(await precacheShell())) return;
    const cache = shell || (await caches.open(SHELL_CACHE));
    await cache.put(SHELL_URL, new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
    if (oldHtml !== null) {
        await precacheShell();
        // Other open tabs still run the previous build.
        await notifyClients({ type: "app-updated" }, exceptClientId);
    }
}

/* ------------------------------------------------------------------ routing */

self.addEventListener("fetch", (event) => {
    const { request } = event;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return; // Google sign-in, ads, fonts…
    if (NEVER.some((re) => re.test(url.pathname))) {
        if (SESSION_CHANGE.test(url.pathname)) {
            // Someone signs in or out: the last session's data must not show up offline, and
            // queued edits get another go once signed in.
            authBlocked = false;
            event.waitUntil(caches.delete(API_CACHE).catch(noop));
        }
        return;
    }
    const handler = pickHandler(request, url);
    if (!handler) return;
    const background = [];
    const keep = (task) => {
        background.push(Promise.resolve(task).catch(noop));
    };
    const response = handler(request, url, keep, event);
    event.respondWith(response);
    event.waitUntil(settle(response, background));
});

function pickHandler(request, url) {
    const path = url.pathname;
    if (request.method === "PUT") return NOTE_EDIT.test(path) ? handleNoteEdit : null;
    if (request.method !== "GET") return null;
    // Note reads stay in step with the queue even under the dev server (they cache nothing there).
    if (NOTE_LISTS.test(path) || NOTE_DETAIL.test(path)) return handleNoteRead;
    if (DEV_SERVER) return null;
    if (request.mode === "navigate") return isAppPage(path) ? handleNavigation : null;
    if (path.startsWith("/static/")) return handleStatic;
    if (SHELL_FILES.includes(path)) return handleShellFile;
    if (API_READS.some((re) => re.test(path))) return handleApiRead;
    return null;
}

/** Keep the worker alive for the background work, including tasks added while it ran. */
function settle(response, background) {
    return Promise.resolve(response)
        .catch(noop)
        .then(function drain() {
            const count = background.length;
            return Promise.all(background).then(() => (background.length > count ? drain() : undefined));
        });
}

const isCacheable = (response) => response && response.ok && response.status !== 206 && response.type === "basic";
const isAbort = (err, request) => (err && err.name === "AbortError") || (request && request.signal && request.signal.aborted);

/** A cached response, rebuilt with the offline marker header. */
function markOffline(response) {
    const headers = new Headers(response.headers);
    headers.set(OFFLINE_HEADER, "1");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function fromCache(cacheName, key) {
    return caches
        .open(cacheName)
        .then((cache) => cache.match(key, { ignoreVary: true }))
        .then((hit) => (hit ? markOffline(hit) : null))
        .catch(() => null);
}

/**
 * Network first. When the network fails (or is slower than `timeout`, if given) the cached copy
 * answers; with no copy the network's own failure goes to the page, so its existing offline
 * handling still applies. A good network response always refreshes the cache (`onFresh`
 * replaces the plain cache write, and runs even before caching is on).
 */
function networkFirst(request, keep, { cacheName, cacheKey = request, timeout = 0, store = true, onFresh = null }) {
    const network = fetch(request).then((response) => {
        reportNetwork(true);
        if (isCacheable(response) && (store || onFresh)) {
            const copy = response.clone();
            keep(onFresh ? onFresh(copy) : caches.open(cacheName).then((c) => c.put(cacheKey, copy)));
        }
        return response;
    });
    keep(network);
    return new Promise((resolve, reject) => {
        const timer = timeout && store ? setTimeout(() => fromCache(cacheName, cacheKey).then((hit) => hit && resolve(hit)), timeout) : null;
        network.then(
            (response) => {
                clearTimeout(timer);
                resolve(response);
            },
            (err) => {
                clearTimeout(timer);
                if (!isAbort(err, request)) reportNetwork(false);
                if (!store) return reject(err);
                return fromCache(cacheName, cacheKey).then((hit) => (hit ? resolve(hit) : reject(err)));
            }
        );
    });
}

// A message shared into the app (the manifest's share_target, or an iPhone Shortcut) arrives
// as /expensetracker?text=<the SMS>. The page reads it from its own address; the server only
// ever answers with the same index.html, so the text is left out of what is fetched — a bank
// alert has no business in a request log.
const SHARED_TEXT = /^\/expensetracker$/;
function navigationRequest(request, url) {
    if (!SHARED_TEXT.test(url.pathname) || !url.searchParams.has("text")) return request;
    return new Request(url.origin + url.pathname, { mode: request.mode, credentials: request.credentials, headers: request.headers, redirect: request.redirect });
}

function handleNavigation(request, url, keep, event) {
    return cachingEnabled().then((enabled) =>
        networkFirst(navigationRequest(request, url), keep, {
            cacheName: SHELL_CACHE,
            cacheKey: SHELL_URL, // every app route is the same index.html
            timeout: NAVIGATION_TIMEOUT,
            store: enabled,
            onFresh: (copy) =>
                /text\/html/.test(copy.headers.get("Content-Type") || "") ? rememberShell(copy, event.resultingClientId) : undefined,
        })
    );
}

async function handleStatic(request, url, keep) {
    if (!(await cachingEnabled())) return fetch(request);
    const cache = await caches.open(STATIC_CACHE);
    const hit = await cache.match(request, { ignoreVary: true });
    if (hit) return hit;
    const response = await fetch(request);
    // A file that's gone (an old build's chunk) gets the server's catch-all index.html with a 200.
    if (isCacheable(response) && !/text\/html/.test(response.headers.get("Content-Type") || "")) {
        keep(cache.put(request, response.clone()));
    }
    return response;
}

function handleShellFile(request, url, keep) {
    return cachingEnabled().then((enabled) => networkFirst(request, keep, { cacheName: SHELL_CACHE, cacheKey: url.pathname, store: enabled }));
}

function handleApiRead(request, url, keep) {
    return cachingEnabled().then((enabled) => networkFirst(request, keep, { cacheName: API_CACHE, store: enabled }));
}

/* ------------------------------------------------------------------ notes: reads and edits */

/**
 * A note list or a note. Edits still waiting in the queue are sent first, and any that can't be
 * are laid over the answer — otherwise the page would show (and then save over) the old text.
 */
async function handleNoteRead(request, url, keep) {
    const enabled = await cachingEnabled();
    if (!authBlocked && self.navigator.onLine !== false && (await countEdits()) > 0) {
        await replayQueue().catch(noop);
    }
    const response = await networkFirst(request, keep, { cacheName: API_CACHE, store: enabled });
    const edits = await allEdits().catch(() => []);
    return edits.length ? overlayEdits(response, url, edits) : response;
}

async function handleNoteEdit(request, url, keep) {
    const noteId = url.pathname.match(NOTE_EDIT)[1];
    let body = null;
    try {
        body = await request.clone().json();
    } catch (e) {
        body = null;
    }
    if (!isTextEdit(body)) return fetch(request);

    // An older edit of this note still waiting goes first, so this one queues behind it.
    const waiting = await getEdit(noteId).catch(() => null);
    if (!waiting && self.navigator.onLine !== false) {
        try {
            const response = await fetch(request);
            reportNetwork(true);
            if (response.ok) keep(response.clone().json().then((saved) => patchCachedNote(noteId, saved)));
            return response;
        } catch (err) {
            // An aborted save (the tab closing) is queued too: a text edit is safe to send twice.
            if (!isAbort(err, request)) reportNetwork(false);
        }
    }

    const entry = await queueEdit(noteId, request.url, body);
    const pending = await countEdits();
    keep(requestSync());
    if (!authBlocked && self.navigator.onLine !== false) keep(replayQueue());
    keep(notifyClients({ type: "queued", noteId, pending }));
    return queuedResponse(noteId, entry, pending);
}

function isTextEdit(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return false;
    const keys = Object.keys(body);
    return keys.length > 0 && keys.every((k) => EDIT_FIELDS.includes(k)) && !!(body.title || body.content);
}

/**
 * What the editor gets for a queued edit. 2xx, so the page treats it as saved; shaped like the
 * server's answer (the updated note) plus `queued` / `pending` for pages that want to say so.
 */
function queuedResponse(noteId, entry, pending) {
    const body = {
        _id: noteId,
        title: entry.body.title,
        content: entry.body.content,
        updatedAt: entry.editedAt,
        queued: true,
        pending,
        message: "Saved on this device. It will sync when you're back online.",
    };
    return new Response(JSON.stringify(body), {
        status: 202,
        statusText: "Accepted",
        headers: { "Content-Type": "application/json; charset=utf-8", [OFFLINE_HEADER]: "1" },
    });
}

/** The server ignores an empty title or content, so the overlay does too. */
function applyEdit(note, fields, { preview = false } = {}) {
    const next = { ...note };
    if (fields.title) next.title = fields.title;
    if (fields.content) next.content = preview ? String(fields.content).substring(0, 150) : fields.content; // lists carry a 150-char preview
    if (fields.updatedAt) next.updatedAt = fields.updatedAt;
    return next;
}

/** Rewrite a note list / note JSON response. `edit(note, preview)` returns the new note or null. */
async function rewriteNotes(response, path, edit) {
    let data;
    try {
        data = await response.clone().json();
    } catch (e) {
        return null;
    }
    if (!data || typeof data !== "object") return null;
    let changed = false;
    const each = (n, preview) => {
        const next = n && n._id ? edit(n, preview) : null;
        if (next) changed = true;
        return next || n;
    };
    if (NOTE_DETAIL.test(path)) {
        if (data.note) data.note = each(data.note, false);
    } else if (Array.isArray(data.modifiedNotes)) {
        data.modifiedNotes = data.modifiedNotes.map((n) => each(n, true));
    } else if (Array.isArray(data.notes)) {
        data.notes = data.notes.map((n) => each(n, true));
    }
    if (!changed) return null;
    const headers = new Headers(response.headers);
    headers.delete("Content-Length");
    headers.delete("Content-Encoding");
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(JSON.stringify(data), { status: response.status, statusText: response.statusText, headers });
}

async function overlayEdits(response, url, edits) {
    if (!response.ok) return response;
    const byId = new Map(edits.map((e) => [e.noteId, e]));
    const rewritten = await rewriteNotes(response, url.pathname, (n, preview) => {
        const e = byId.get(String(n._id));
        return e ? applyEdit(n, { ...e.body, updatedAt: e.editedAt }, { preview }) : null;
    });
    return rewritten || response;
}

/**
 * A save reached the server: update the cached copies too, or a note opened offline later
 * would show the text from before the save.
 */
async function patchCachedNote(noteId, saved) {
    if (!saved || !(await cachingEnabled())) return;
    const fields = { title: saved.title, content: saved.content, updatedAt: saved.updatedAt };
    const cache = await caches.open(API_CACHE);
    const keys = await cache.keys();
    await Promise.all(
        keys.map(async (req) => {
            const path = new URL(req.url).pathname;
            if (path !== `/api/notes/${noteId}/h0` && !NOTE_LISTS.test(path)) return;
            const res = await cache.match(req, { ignoreVary: true });
            if (!res) return;
            const rewritten = await rewriteNotes(res, path, (n, preview) => (String(n._id) === noteId ? applyEdit(n, fields, { preview }) : null));
            if (rewritten) await cache.put(req, rewritten);
        })
    );
}

/* ------------------------------------------------------------------ the queue (IndexedDB) */

// One entry per note ({ noteId, url, body, seq, rev, queuedAt, editedAt }): a newer edit of
// the same note is merged into it, so a replay sends only the latest text.
const DB_NAME = "noteit-offline";
const EDITS = "note-edits";
let dbOpen = null;

function openDb() {
    if (!dbOpen) {
        dbOpen = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(EDITS, { keyPath: "noteId" });
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        dbOpen.catch(() => {
            dbOpen = null;
        });
    }
    return dbOpen;
}

/** Run `work(store)` in one transaction; resolves with what `work` handed to `done` once committed. */
function inStore(mode, work) {
    return openDb().then(
        (db) =>
            new Promise((resolve, reject) => {
                const tx = db.transaction(EDITS, mode);
                let result;
                work(tx.objectStore(EDITS), (value) => {
                    result = value;
                });
                tx.oncomplete = () => resolve(result);
                tx.onerror = tx.onabort = () => reject(tx.error);
            })
    );
}

let seqFloor = 0;
function queueEdit(noteId, url, body) {
    const now = new Date().toISOString();
    const seq = Math.max(Date.now(), seqFloor + 1);
    seqFloor = seq;
    return inStore("readwrite", (store, done) => {
        store.get(noteId).onsuccess = (e) => {
            const prev = e.target.result;
            const entry = prev
                ? { ...prev, url, body: { ...prev.body, ...body }, rev: prev.rev + 1, editedAt: now }
                : { noteId, url, body, seq, rev: 1, queuedAt: now, editedAt: now };
            store.put(entry);
            done(entry);
        };
    });
}

const getEdit = (noteId) => inStore("readonly", (store, done) => {
    store.get(noteId).onsuccess = (e) => done(e.target.result || null);
});
const allEdits = () => inStore("readonly", (store, done) => {
    store.getAll().onsuccess = (e) => done((e.target.result || []).sort((a, b) => a.seq - b.seq));
});
const countEdits = () =>
    inStore("readonly", (store, done) => {
        store.count().onsuccess = (e) => done(e.target.result || 0);
    }).catch(() => 0);

/** Drop an entry once sent — unless it changed meanwhile (`rev`), then it waits for the next pass. */
const removeEdit = (noteId, rev) => inStore("readwrite", (store, done) => {
    store.get(noteId).onsuccess = (e) => {
        const cur = e.target.result;
        if (cur && (rev === undefined || cur.rev === rev)) {
            store.delete(noteId);
            done(true);
        } else {
            done(false);
        }
    };
});

/* ------------------------------------------------------------------ replay */

// Set when the server says the session is gone: replaying again won't help until the user
// signs in (or a page asks), so edits just queue meanwhile.
let authBlocked = false;
let replaying = null;
let replayAgain = false;

/** Send the queued edits, oldest first. Concurrent calls share one run (plus a pass for late edits). */
function replayQueue() {
    if (replaying) {
        replayAgain = true;
        return replaying;
    }
    replaying = (async () => {
        let synced = 0;
        let result;
        do {
            replayAgain = false;
            result = await replayPass();
            synced += result.synced;
        } while (replayAgain && result.ok);
        const pending = await countEdits();
        if (result.ok && pending === 0 && synced > 0) await notifyClients({ type: "drained", synced, pending });
        else if (synced > 0) await notifyClients({ type: "status", pending });
        return { ...result, synced, pending };
    })().finally(() => {
        replaying = null;
    });
    return replaying;
}

async function replayPass() {
    const queued = await allEdits();
    let synced = 0;
    for (const { noteId } of queued) {
        // Read again right before sending: the note may have been edited (merged) meanwhile.
        const entry = await getEdit(noteId);
        if (!entry) continue;
        let response;
        try {
            response = await fetch(entry.url, {
                method: "PUT",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(entry.body),
            });
        } catch (err) {
            reportNetwork(false);
            return { ok: false, retry: true, synced };
        }
        reportNetwork(true);
        // 304: the server already has this text (e.g. an aborted save that did land).
        if (response.ok || response.status === 304) {
            const saved = response.ok ? await response.json().catch(() => null) : null;
            if (await removeEdit(entry.noteId, entry.rev)) synced += 1;
            else replayAgain = true; // edited again while this was on its way
            await patchCachedNote(entry.noteId, saved).catch(noop);
            authBlocked = false;
            continue;
        }
        const data = await response.json().catch(() => null);
        const message = (data && data.message) || `HTTP ${response.status}`;
        if (response.status === 401 && /^Authorization failed/i.test(message)) {
            // Session expired: keep everything for after the next sign-in.
            authBlocked = true;
            await notifyClients({ type: "replay-failed", reason: "auth", status: 401, message, pending: await countEdits() });
            return { ok: false, retry: false, synced };
        }
        if (response.status >= 500 || response.status === 408 || response.status === 429) {
            return { ok: false, retry: true, synced }; // the server's trouble: try again later
        }
        // Refused for good (the note was deleted, no access, invalid): drop it so it can't block
        // the rest, and say so.
        await removeEdit(entry.noteId);
        await notifyClients({ type: "replay-failed", reason: "rejected", status: response.status, message, noteId: entry.noteId, pending: await countEdits() });
    }
    return { ok: true, synced };
}

function requestSync() {
    if (!self.registration.sync) return Promise.resolve(); // Safari/Firefox: the other triggers cover it
    return self.registration.sync.register(SYNC_TAG).catch(noop);
}

self.addEventListener("sync", (event) => {
    if (event.tag !== SYNC_TAG) return;
    event.waitUntil(
        replayQueue().then((result) => {
            // Rejecting asks the browser to try again later.
            if (!result.ok && result.retry) throw new Error("Note edits are still waiting for the network");
        })
    );
});

self.addEventListener("message", (event) => {
    const data = event.data || {};
    if (data.type === "online") {
        authBlocked = false;
        event.waitUntil(replayQueue().catch(noop));
    } else if (data.type === "status") {
        event.waitUntil(
            countEdits().then((pending) => {
                if (event.source) event.source.postMessage({ source: MSG_SOURCE, type: "status", pending });
            })
        );
    }
});

/* ------------------------------------------------------------------ telling the pages */

function notifyClients(message, exceptClientId) {
    return self.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then((list) => {
            list.forEach((client) => {
                if (client.id !== exceptClientId) client.postMessage({ source: MSG_SOURCE, ...message });
            });
        })
        .catch(noop);
}

// Only changes are reported, so the banner can tell "offline" from a flaky request now and then.
let networkUp = true;
function reportNetwork(up) {
    if (up === networkUp) return;
    networkUp = up;
    notifyClients({ type: "network", online: up });
}

// Every start of the worker is a chance to send edits left over from last time.
if (self.navigator.onLine !== false) {
    countEdits().then((n) => (n > 0 ? replayQueue() : null)).catch(noop);
}

/* ===================================================================================== *
 * Web push (reminders)
 * ===================================================================================== */

self.addEventListener('push', function (event) {

    const data = event.data.json();
    const extra = data.data || {};
    const url = extra.url || "/";

    const options = {
        body: data.body,
        icon: '/icon512_maskable.png', // Path to the notification icon
        badge: '/icon512_maskable.png', // Path to the badge icon
        data: {
            url: url || "/",
        },
    };

    // Reminders get their Snooze / Done buttons (other pushes carry Accept/Decline in the payload
    // but have never shown them, so they still don't). One notification per reminder: a snooze or
    // the next repeat replaces the previous one instead of piling up, and alerts again.
    if (extra.reminderId) {
        options.data.reminderId = extra.reminderId;
        options.data.occurrence = extra.occurrence;
        options.data.snooze = extra.snooze;
        if (Array.isArray(data.actions)) options.actions = data.actions;
        options.tag = 'reminder-' + extra.reminderId;
        options.renotify = true;
    }

    // An agent's question: its answers are the buttons (only sent when there are one or two).
    if (extra.questionId) {
        options.data.questionId = extra.questionId;
        if (Array.isArray(data.actions)) options.actions = data.actions;
        options.tag = 'question-' + extra.questionId;
        options.requireInteraction = true;
    }

    event.waitUntil(
        self.registration.showNotification(data.title, options)
    );
});

self.addEventListener('notificationclick', function (event) {
    const action = event.action;
    const data = event.notification.data || {};

    // Open `path` in the app, reusing an open NoteIt tab when there is one.
    function openApp(path) {
        const target = new URL(path || "/", self.location.origin).href;
        return clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
            const existing = windows.find((w) => new URL(w.url).origin === self.location.origin);
            if (existing && "navigate" in existing) {
                // navigate() rejects for a tab this worker doesn't control yet: open a window then.
                return existing
                    .navigate(target)
                    .then((w) => (w || existing).focus())
                    .catch(() => clients.openWindow(target));
            }
            return clients.openWindow(target);
        });
    }

    if (data.reminderId && (action === 'snooze' || action === 'done')) {
        // Reminder buttons act without opening the app; the session cookie authenticates the
        // request. If that fails (signed out, offline, server error) open the reminders list so it
        // can be done there. "done" sends the time that rang, so a repeating reminder — already
        // moved on to its next time — isn't skipped a second time.
        event.notification.close();
        const body = action === 'snooze' ? { preset: data.snooze || '15m' } : { occurrence: data.occurrence };
        event.waitUntil(
            fetch('/api/remainders/' + encodeURIComponent(data.reminderId) + '/' + action, {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            })
                .then((res) => {
                    if (!res.ok) throw new Error('Reminder ' + action + ' failed: ' + res.status);
                })
                .catch(() => openApp('/notesv2?view=reminders'))
        );
        return;
    }

    if (data.questionId && /^answer\d$/.test(action)) {
        // Sent as the user (the session cookie). If it can't be — signed out, offline, already
        // answered or expired — the Agents page opens and shows where the question stands.
        event.notification.close();
        event.waitUntil(
            fetch('/api/agent/questions/' + encodeURIComponent(data.questionId) + '/answer', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ option: Number(action.slice(6)) }),
            })
                .then((res) => {
                    if (!res.ok) throw new Error('Answer failed: ' + res.status);
                })
                .catch(() => openApp(data.url))
        );
        return;
    }

    if (action === 'accept') {
        console.log('User accepted the notification');
        // You can navigate the user to a URL or perform another action
        event.notification.close();
        // Optionally navigate to the URL or take other actions
        clients.openWindow(event.notification.data.url); // This opens the URL in a new tab
    } else if (action === 'decline') {
        console.log('User declined the notification');
        event.notification.close();
        // Handle decline logic
    } else {
        // A plain tap on the notification: open what it's about (a reminder opens its
        // note), reusing an open NoteIt tab when there is one.
        event.notification.close();
        event.waitUntil(openApp(data.url));
    }
});

