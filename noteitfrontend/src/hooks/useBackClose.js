import { useEffect, useRef } from "react";

/**
 * Android's back gesture closes what is open on top (a sheet, a menu) before it leaves the screen,
 * as in native apps. Uses the browser's CloseWatcher, so nothing is added to the history; browsers
 * without it (iPhone, which has no back button) keep working as before.
 */
export default function useBackClose(open, onClose) {
    const latest = useRef(onClose);
    latest.current = onClose;
    useEffect(() => {
        if (!open || typeof window.CloseWatcher !== "function") return undefined;
        let watcher;
        try {
            watcher = new window.CloseWatcher();
        } catch (e) {
            return undefined;
        }
        watcher.onclose = () => latest.current();
        return () => {
            watcher.onclose = null;
            watcher.destroy();
        };
    }, [open]);
}
