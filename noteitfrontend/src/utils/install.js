import { useEffect, useState } from "react";

/* Installing NoteIt as an app: installed, it opens without the browser's bars. */

let prompt = null; // Chrome's install prompt, kept until it is used
const listeners = new Set();
const changed = () => listeners.forEach((fn) => fn(prompt));

/** Called once at start-up: Chrome offers its prompt early, before any screen is up. */
export function listenForInstall() {
    window.addEventListener("beforeinstallprompt", (e) => {
        e.preventDefault(); // Home shows its own card instead of Chrome's banner
        prompt = e;
        changed();
    });
    window.addEventListener("appinstalled", () => {
        prompt = null;
        changed();
    });
}

export const isInstalled = () =>
    window.navigator.standalone === true || !!(window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);

/** iPhones and iPads (which call themselves a Mac): installed by hand, from the Share menu. */
export const isIOS = () =>
    /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/** A function that opens the browser's install prompt, or null when it has none to offer. */
export function useInstallPrompt() {
    const [ready, setReady] = useState(prompt);
    useEffect(() => {
        listeners.add(setReady);
        setReady(prompt);
        return () => listeners.delete(setReady);
    }, []);
    if (!ready) return null;
    return () => {
        ready.prompt(); // can be used once
        prompt = null;
        changed();
    };
}
