import axios from "axios";
import { readUserInfo } from "./session";

/*
 * App lock: an optional, per-device lock screen that asks for the device's own user verification
 * (fingerprint, face, or the screen lock's PIN/pattern) through WebAuthn's platform authenticator.
 * The lock screen is components/AppLock.js; the setting is the "App lock" card on Profile.
 *
 * Threat model, honestly: it stops someone who picks up your unlocked phone (or sits at your
 * signed-in computer) from casually opening NoteIt and reading your notes and finances. It is NOT a
 * security boundary. The httpOnly `token` cookie is still the session and the API answers it
 * whether this lock is open or not; anyone who can run code in the page (dev tools, a modified
 * browser) can skip the lock. For the same reason the WebAuthn signature isn't verified anywhere:
 * the check would run on the very device the lock guards, so it would prove nothing more than the
 * browser and the platform authenticator already did when they verified the user.
 *
 * Storage
 * - localStorage "nit-applock:<email>" = { v: 1, credentialId, delay, createdAt }
 *     credentialId: base64url of the credential's rawId; delay: ms away before it locks again
 *     (one of LOCK_DELAYS). Per device and per account (the email in "userInfo"). It outlives a
 *     sign-out on purpose: signing back in on this device keeps the lock.
 * - sessionStorage "nit-applock-session" = { email, at, hidden, how, since }
 *     This tab's unlock: `at` is when the app was last known on screen (or went `hidden`), `how`
 *     and `since` say how and when it was unlocked ("device" | "password"). It lets a reload
 *     (pull-to-refresh in a browser tab, "Reload" after an update, a notification opening a link
 *     here) skip the lock unless the app had been away longer than the delay. A new app start has
 *     an empty sessionStorage, so it always locks.
 */

export const LOCK_DELAYS = [
    { ms: 0, label: "Immediately" },
    { ms: 60 * 1000, label: "After 1 min" },
    { ms: 5 * 60 * 1000, label: "After 5 min" },
];
// Not "Immediately": that also locks on every trip to the camera for a receipt photo.
export const DEFAULT_DELAY = 60 * 1000;

const KEY_PREFIX = "nit-applock:";
const SESSION_KEY = "nit-applock-session";
const COVER_CLASS = "nit-applock-cover"; // styles in components/AppLock.css
const PROMPT_TIMEOUT = 60 * 1000;
// A reload while the app is on screen isn't time away; one that takes longer than this is.
const RELOAD_GRACE = 30 * 1000;
// On some phones the fingerprint sheet is its own system screen, so the page goes hidden while it
// shows. That isn't leaving the app.
const PROMPT_GRACE = 5 * 1000;
// Just after signing in with the password, turning the lock off doesn't also need the
// fingerprint, which may be exactly what stopped working (keys reset, passkey deleted).
const PASSWORD_GRACE = 10 * 60 * 1000;

const normEmail = (email) => String(email || "").trim().toLowerCase();

/** The signed-in account on this device, as the "userInfo" entry has it ("" when signed out). */
export const currentEmail = () => normEmail((readUserInfo() || {}).email);

const readJson = (area, key) => {
    try {
        return JSON.parse(window[area].getItem(key));
    } catch (e) {
        return null;
    }
};

const writeJson = (area, key, value) => {
    try {
        if (value) window[area].setItem(key, JSON.stringify(value));
        else window[area].removeItem(key);
    } catch (e) {
        // Storage full or blocked: the lock just doesn't persist.
    }
};

/** The lock set up on this device for `email`, or null. */
export function readLock(email) {
    const e = normEmail(email);
    if (!e) return null;
    const lock = readJson("localStorage", KEY_PREFIX + e);
    if (!lock || typeof lock.credentialId !== "string" || !lock.credentialId) return null;
    const delay = LOCK_DELAYS.some((d) => d.ms === lock.delay) ? lock.delay : DEFAULT_DELAY;
    return { ...lock, delay };
}

const readSession = (email) => {
    const s = readJson("sessionStorage", SESSION_KEY);
    return s && s.email === email && typeof s.at === "number" ? s : null;
};
const writeSession = (s) => writeJson("sessionStorage", SESSION_KEY, s);
const touchSession = (email, at, hidden) => {
    const s = readSession(email) || { email, how: "device", since: at };
    writeSession({ ...s, at, hidden });
};

// ------------------------------------------------------------------------------------ state

let unlockedFor = null; // the account this tab is unlocked for
let epoch = 0; // bumps each time the lock screen (re)appears; it tries the fingerprint once per epoch
let prompts = 0; // WebAuthn prompts in flight
let promptEndedAt = 0;
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn());

/** Called on every lock, unlock and setting change. Returns the unsubscribe function. */
export function subscribe(fn) {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
}

// App start (or a reload): locked, unless this tab was unlocked and hasn't been away too long.
(function init() {
    const email = currentEmail();
    if (!email) return;
    const lock = readLock(email);
    if (!lock) {
        unlockedFor = email; // nothing to lock
        return;
    }
    const s = readSession(email);
    const away = s ? Date.now() - s.at : -1;
    const limit = s && (s.hidden ? lock.delay : Math.max(lock.delay, RELOAD_GRACE));
    if (s && away >= 0 && away <= limit) unlockedFor = email;
    else writeSession(null);
})();

/** Should the lock screen cover the app for `email` (the signed-in account by default)? */
export function isLocked(email = currentEmail()) {
    const e = normEmail(email);
    return !!e && !!readLock(e) && unlockedFor !== e;
}

export const getEpoch = () => epoch;

function markUnlocked(email, how) {
    const now = Date.now();
    unlockedFor = email;
    writeSession({ email, at: now, hidden: false, how, since: now });
    emit();
}

function lockNow() {
    unlockedFor = null;
    epoch += 1;
    writeSession(null); // a reload must not skip it
    emit();
}

/** Unlocked by signing in with the password in this tab, a few minutes ago at most. */
export function signedInWithPasswordRecently(email) {
    const e = normEmail(email);
    const s = readSession(e);
    return unlockedFor === e && !!s && s.how === "password" && Date.now() - s.since < PASSWORD_GRACE;
}

// ------------------------------------------------------------------------------------ WebAuthn

const toB64url = (buf) => {
    let bin = "";
    new Uint8Array(buf).forEach((b) => {
        bin += String.fromCharCode(b);
    });
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromB64url = (s) => {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

const random = (n) => window.crypto.getRandomValues(new Uint8Array(n));

const named = (name, message) => {
    const e = new Error(message);
    e.name = name;
    return e;
};

// Counted so the visibility watcher below can tell the system's fingerprint sheet from leaving.
async function withPrompt(run) {
    prompts += 1;
    try {
        return await run();
    } finally {
        prompts -= 1;
        promptEndedAt = Date.now();
    }
}

/**
 * Can this device do it? "ok", or why not: "insecure" (not https), "unsupported" (no WebAuthn),
 * "no-authenticator" (no fingerprint/face/screen lock the browser can use).
 */
export async function lockSupport() {
    if (!window.isSecureContext) return "insecure";
    const PKC = window.PublicKeyCredential;
    if (!PKC || !navigator.credentials || typeof PKC.isUserVerifyingPlatformAuthenticatorAvailable !== "function") {
        return "unsupported";
    }
    try {
        return (await PKC.isUserVerifyingPlatformAuthenticatorAvailable()) ? "ok" : "no-authenticator";
    } catch (e) {
        return "no-authenticator";
    }
}

/** Turn the lock on for `email` on this device: one fingerprint/face/PIN prompt. */
export async function enableLock({ email, name, delay = DEFAULT_DELAY }) {
    const e = normEmail(email);
    if (!e) throw new Error("Not signed in");
    const cred = await withPrompt(() =>
        navigator.credentials.create({
            publicKey: {
                rp: { id: window.location.hostname, name: "NoteIt" },
                // A random handle, not the account id: nothing ties the key to the server, and a
                // fresh one per setup means it never replaces the key another device synced
                // (iCloud Keychain keeps one passkey per user handle).
                user: { id: random(16), name: e, displayName: name || e },
                challenge: random(32),
                pubKeyCredParams: [
                    { type: "public-key", alg: -7 }, // ES256
                    { type: "public-key", alg: -257 }, // RS256 (Windows Hello)
                ],
                authenticatorSelection: {
                    authenticatorAttachment: "platform",
                    userVerification: "required",
                    residentKey: "discouraged",
                    requireResidentKey: false,
                },
                attestation: "none",
                timeout: PROMPT_TIMEOUT,
            },
        })
    );
    if (!cred) throw new Error("No key was created");
    writeJson("localStorage", KEY_PREFIX + e, { v: 1, credentialId: toB64url(cred.rawId), delay, createdAt: Date.now() });
    markUnlocked(e, "device"); // the prompt just verified the user
}

/** One fingerprint/face/PIN check against this device's key for `email`; rejects if it fails. */
export async function verifyLock(email, { signal } = {}) {
    const lock = readLock(email);
    if (!lock) return;
    const cred = await withPrompt(() =>
        navigator.credentials.get({
            publicKey: {
                rpId: window.location.hostname,
                challenge: random(32),
                allowCredentials: [{ id: fromB64url(lock.credentialId), type: "public-key", transports: ["internal"] }],
                userVerification: "required",
                timeout: PROMPT_TIMEOUT,
            },
            signal,
        })
    );
    // Not a signature check (see the top): only that the answer is for our key, with the
    // authenticator's "user verified" flag (bit 2 of the flags byte after the 32-byte rpIdHash).
    const flags = cred && cred.response && cred.response.authenticatorData ? new Uint8Array(cred.response.authenticatorData)[32] : 0;
    if (!cred || toB64url(cred.rawId) !== lock.credentialId || !(flags & 0x04)) {
        throw named("NotAllowedError", "The device didn't verify you");
    }
}

/** The lock screen's "Unlock". */
export async function unlockApp(email, options) {
    const e = normEmail(email);
    await verifyLock(e, options);
    markUnlocked(e, "device");
}

export function setLockDelay(email, delay) {
    const e = normEmail(email);
    const lock = readLock(e);
    if (!lock || !LOCK_DELAYS.some((d) => d.ms === delay)) return;
    writeJson("localStorage", KEY_PREFIX + e, { ...lock, delay });
    emit();
}

/** Turn the lock off. The caller has checked it's really the user (verifyLock, or a fresh password sign-in). */
export function disableLock(email) {
    const e = normEmail(email);
    const lock = readLock(e);
    writeJson("localStorage", KEY_PREFIX + e, null);
    // Where the browser supports it, tell the password manager the key is no longer used, so a
    // passkey list (iCloud Keychain, Google Password Manager) doesn't keep a dead "NoteIt" entry.
    const PKC = window.PublicKeyCredential;
    if (lock && PKC && typeof PKC.signalUnknownCredential === "function") {
        try {
            PKC.signalUnknownCredential({ rpId: window.location.hostname, credentialId: lock.credentialId }).catch(() => {});
        } catch (err) {
            // Best effort.
        }
    }
    emit();
}

// ------------------------------------------------------------------------------------ watchers

/**
 * Locks when the app comes back after being hidden longer than the delay, and puts a cover over
 * it while it's hidden (COVER_CLASS on <body>) so the app switcher's snapshot doesn't show notes
 * or amounts. Whether the OS snapshot catches the covered frame is up to the platform: best
 * effort. Mounted once, by AppLock. Returns the cleanup.
 */
export function watchAppLock() {
    let hiddenAt = document.visibilityState === "hidden" ? Date.now() : null;
    let hiddenByPrompt = false;
    let unloading = false;
    const cover = (on) => document.body.classList.toggle(COVER_CLASS, on);

    const onHidden = () => {
        const email = currentEmail();
        if (!readLock(email)) return;
        cover(true);
        // Chrome hides the page after pagehide on a reload or navigation; that's not leaving.
        if (unloading) return;
        hiddenAt = Date.now();
        hiddenByPrompt = prompts > 0;
        if (unlockedFor === email && !hiddenByPrompt) touchSession(email, hiddenAt, true);
    };

    const onVisible = () => {
        const email = currentEmail();
        const lock = readLock(email);
        const at = hiddenAt;
        const byPrompt = hiddenByPrompt;
        hiddenAt = null;
        hiddenByPrompt = false;
        if (lock && at !== null) {
            if (unlockedFor === email) {
                // Hidden by the fingerprint sheet: count from when it closed, with some slack.
                const away = byPrompt ? (prompts > 0 ? 0 : Date.now() - promptEndedAt) : Date.now() - at;
                const limit = byPrompt ? Math.max(lock.delay, PROMPT_GRACE) : lock.delay;
                if (away > limit) lockNow();
                else touchSession(email, Date.now(), false);
            } else if (!byPrompt) {
                // Already locked: it shows again, so it may offer the fingerprint again. Not after the
                // sheet itself hid the page, or cancelling it would bring it straight back.
                epoch += 1;
                emit();
            }
        }
        // Last: the lock screen is already rendered (AppLock renders lock changes synchronously).
        cover(false);
    };

    const onVisibility = () => (document.visibilityState === "hidden" ? onHidden() : onVisible());

    // Leaving while on screen (a reload, a notification opening a link here) isn't time away.
    // Chrome sends the hidden event after this one (as the spec orders it), others may send it
    // just before.
    const onPageHide = (e) => {
        unloading = true;
        // Into the back/forward cache: if it comes back (pageshow below), time away counts from here.
        if (e.persisted && hiddenAt === null) hiddenAt = Date.now();
        const email = currentEmail();
        if (!readLock(email) || unlockedFor !== email) return;
        if (document.visibilityState === "visible" || (hiddenAt !== null && !hiddenByPrompt && Date.now() - hiddenAt < 1000)) {
            touchSession(email, Date.now(), false);
        }
    };

    // Back from the back/forward cache: like coming back to the app.
    const onPageShow = (e) => {
        unloading = false;
        if (e.persisted && document.visibilityState === "visible") onVisible();
    };

    // Another tab turned the lock on or off, or signed in or out.
    const onStorage = (e) => {
        if (e.key === null || e.key === "userInfo" || (e.key && e.key.startsWith(KEY_PREFIX))) emit();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("storage", onStorage);
    return () => {
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("pagehide", onPageHide);
        window.removeEventListener("pageshow", onPageShow);
        window.removeEventListener("storage", onStorage);
        cover(false);
    };
}

// Sign-in (POST /api/users/login) and sign-up (POST /api/users) answer with the account.
const SIGN_IN = /\/api\/users(\/login)?\/?$/;

/**
 * Signing in with the password unlocks: it's a stronger check than the fingerprint, and it's
 * where "Use password instead" sends you, so the app mustn't lock again right after. Watched on
 * axios rather than in the sign-in pages so it covers every one of them. Only a password sign-in
 * counts: the cookie alone (the start page skipping the form) still meets the lock. Returns the
 * cleanup.
 */
export function watchSignIns() {
    const id = axios.interceptors.response.use((res) => {
        const config = res.config || {};
        const path = String(config.url || "").split("?")[0];
        if (String(config.method).toLowerCase() === "post" && SIGN_IN.test(path) && res.data && res.data.email) {
            markUnlocked(normEmail(res.data.email), "password");
        }
        return res;
    });
    return () => axios.interceptors.response.eject(id);
}
