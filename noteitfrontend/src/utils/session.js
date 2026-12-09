import axios from "axios";

/**
 * The "userInfo" localStorage entry: written by the login form, read by the client-side gates
 * (MarketDesk's AdminGate, the tab bar). The real session is the httpOnly cookie, and that can
 * outlive the entry — opening the app with a live cookie skips the login form, the installed app
 * has its own storage, and storage can be cleared — which left MarketDesk saying "Sign in
 * required" to someone who was signed in. ensureUserInfo() puts the entry back from the session.
 */
export function readUserInfo() {
    try {
        return JSON.parse(localStorage.getItem("userInfo")) || null;
    } catch (e) {
        return null;
    }
}

let pending = null;

/** Resolves to the userInfo entry (restored from the cookie session if missing), or null if signed out. */
export function ensureUserInfo() {
    const existing = readUserInfo();
    if (existing) return Promise.resolve(existing);
    if (!pending) {
        pending = axios
            .get("/api/users/info", { withCredentials: true })
            .then(({ data }) => {
                if (!data || !data.email) return null;
                const info = { name: data.name, email: data.email, pic: data.pic, verified: data.verified };
                try {
                    localStorage.setItem("userInfo", JSON.stringify(info));
                } catch (e) {
                    // Storage full or blocked: still signed in for this page.
                }
                return info;
            })
            .catch(() => null)
            .finally(() => {
                pending = null;
            });
    }
    return pending;
}
