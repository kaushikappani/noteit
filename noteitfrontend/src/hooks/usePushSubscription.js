import { useCallback, useEffect, useRef, useState } from "react";
import { isMobile } from "react-device-detect";

/*
 * Web-push subscription, shared by the notes pages (moved here from pages/Notes.js so the
 * default page, Notes v2, subscribes too). Reminders and the other server notifications
 * reach the browser through this subscription.
 */

export const VAPID_PUBLIC_KEY =
    "BMW33keysXHJ-xrCQrBsCWZscmQK02RehvanDFhipdeq1ImmDOblKRbAU3_LJQkJXtXdfhZV3wS4cKmjhW-qSeY";

export function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");

    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);

    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

export function sendSubscriptionToServer(subscription, user) {
    return fetch("/api/webpush/subscribe", {
        method: "POST",
        body: JSON.stringify({ subscription, user, subscriptionType: isMobile ? "mobile" : "web" }),
        headers: {
            "Content-Type": "application/json",
        },
    })
        .then(function (response) {
            if (!response.ok) {
                throw new Error("Failed to send subscription to server");
            }
            return response.json();
        })
        .catch(function (error) {
            console.error("Error sending subscription to server:", error);
        });
}

/** Subscribe this browser to push and register the subscription with the server. */
export function subscribeUser(user) {
    if (!("serviceWorker" in navigator)) return Promise.resolve();
    return navigator.serviceWorker.ready.then(function (registration) {
        if (!registration.pushManager) {
            console.log("Push manager unavailable.");
            return undefined;
        }

        return registration.pushManager
            .subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
            })
            .then(function (subscription) {
                console.log("User is subscribed:", subscription);
                return sendSubscriptionToServer(subscription, user); // Send this subscription object to your server
            })
            .catch(function (err) {
                console.log("Failed to subscribe the user: ", err);
            });
    });
}

const readPermission = () =>
    typeof window !== "undefined" && "Notification" in window ? window.Notification.permission : "unsupported";

/**
 * Subscribes once the signed-in user has loaded (what pages/Notes.js always did), and
 * exposes the notification permission plus `enable()` for an explicit "turn on" button.
 *
 * @param user the /api/users/info object; `{}` (not loaded yet) is ignored.
 * @returns {{ permission: "default"|"granted"|"denied"|"unsupported", supported: boolean, enable: () => Promise<string> }}
 */
export default function usePushSubscription(user) {
    const [permission, setPermission] = useState(readPermission);
    const userRef = useRef(user);
    userRef.current = user;
    const loaded = !!(user && (user.email || user.name));

    useEffect(() => {
        if (loaded) subscribeUser(userRef.current);
    }, [loaded]);

    // Follow changes made in the browser's site settings or another tab.
    useEffect(() => {
        if (!navigator.permissions || !navigator.permissions.query) return undefined;
        let status = null;
        let cancelled = false;
        const onChange = () => setPermission(readPermission());
        navigator.permissions
            .query({ name: "notifications" })
            .then((s) => {
                if (cancelled) return;
                status = s;
                s.addEventListener("change", onChange);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
            if (status) status.removeEventListener("change", onChange);
        };
    }, []);

    const enable = useCallback(async () => {
        if (!("Notification" in window)) return "unsupported";
        let result = window.Notification.permission;
        if (result !== "granted") {
            result = await new Promise((resolve) => {
                // Older Safari only supports the callback form.
                const p = window.Notification.requestPermission(resolve);
                if (p && typeof p.then === "function") p.then(resolve, () => resolve(window.Notification.permission));
            });
        }
        setPermission(result);
        if (result === "granted") subscribeUser(userRef.current);
        return result;
    }, []);

    const supported =
        permission !== "unsupported" &&
        typeof navigator !== "undefined" &&
        "serviceWorker" in navigator &&
        typeof window !== "undefined" &&
        "PushManager" in window;

    return { permission, supported, enable };
}
