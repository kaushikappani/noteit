/**
 * Page side of public/sw.js. Registers the worker and turns what it reports — the offline
 * note-edit queue, network trouble, a new version — into a small store that the offline
 * banner and the header read.
 *
 * Messages from the worker carry `source: "noteit-sw"`:
 *   queued        an edit was saved on the device ({ pending })
 *   drained       every queued edit reached the server ({ synced })
 *   replay-failed a queued edit was refused ({ reason: "auth" | "rejected", message, pending })
 *   network       requests started / stopped failing ({ online })
 *   status        the queue size ({ pending })
 *   app-updated   a newer build was loaded in another tab
 */

const SOURCE = "noteit-sw";

let state = {
    pending: 0, // note edits waiting on this device
    networkDown: false, // the worker's requests fail although the browser says it's online
    syncedAt: null, // when the queue last drained
    syncError: null, // { reason, message } of the last refused replay
    updateReady: false, // a newer version is running / available: offer a reload
};
const listeners = new Set();

const setState = (patch) => {
    state = { ...state, ...patch };
    listeners.forEach((fn) => fn(state));
};

export const getSyncState = () => state;

export function subscribeSync(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

const post = (message) => {
    const sw = "serviceWorker" in navigator ? navigator.serviceWorker.controller : null;
    if (sw) sw.postMessage(message);
};

/** Ask the worker to send queued edits now (it also tries on its own). */
export const syncNow = () => post({ type: "online" });
export const dismissSyncError = () => setState({ syncError: null });
export const dismissUpdate = () => setState({ updateReady: false });

function onMessage(event) {
    const msg = event.data;
    if (!msg || msg.source !== SOURCE) return;
    switch (msg.type) {
        case "queued":
        case "status":
            setState({ pending: msg.pending || 0 });
            break;
        case "drained":
            setState({ pending: 0, networkDown: false, syncError: null, syncedAt: Date.now() });
            break;
        case "replay-failed":
            setState({ pending: msg.pending || 0, syncError: { reason: msg.reason, message: msg.message } });
            break;
        case "network":
            setState({ networkDown: !msg.online });
            break;
        case "app-updated":
            setState({ updateReady: true });
            break;
        default:
    }
}

export function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    const sw = navigator.serviceWorker;
    // The first install also fires controllerchange (clients.claim); that isn't an update.
    let hadController = !!sw.controller;

    sw.addEventListener("message", onMessage);
    sw.addEventListener("controllerchange", () => {
        if (hadController) setState({ updateReady: true });
        hadController = true;
        post({ type: "status" });
    });
    if (sw.startMessages) sw.startMessages();

    window.addEventListener("online", () => {
        setState({ networkDown: false });
        syncNow();
    });
    // Phones suspend the worker in the background; coming back is a good moment to retry.
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && navigator.onLine && state.pending > 0) syncNow();
    });

    sw.register("/sw.js")
        .then((registration) => {
            console.log("Service Worker registered with scope:", registration.scope);
            post({ type: "status" });
        })
        .catch((error) => {
            console.error("Service Worker registration failed:", error);
        });
}
