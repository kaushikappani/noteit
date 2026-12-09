import { useEffect, useRef } from "react";

/**
 * Call `refresh` when the user comes back to the app after being away at least `minAwayMs`
 * (switched tabs or apps, phone locked). On phones the header and its refresh button are hidden,
 * and an installed app can sit in the background for days — this keeps notes added from
 * Telegram or another device, or expenses from Gmail, from looking missing.
 */
export default function useRefreshOnReturn(refresh, minAwayMs = 30000) {
    const latest = useRef(refresh);
    latest.current = refresh;

    useEffect(() => {
        let hiddenAt = document.visibilityState === "hidden" ? Date.now() : null;
        const onChange = () => {
            if (document.visibilityState === "hidden") {
                hiddenAt = Date.now();
                return;
            }
            const away = hiddenAt ? Date.now() - hiddenAt : 0;
            hiddenAt = null;
            // Offline, the service worker would only answer from its cache; wait for a real return.
            if (away >= minAwayMs && navigator.onLine !== false) latest.current();
        };
        document.addEventListener("visibilitychange", onChange);
        return () => document.removeEventListener("visibilitychange", onChange);
    }, [minAwayMs]);
}
