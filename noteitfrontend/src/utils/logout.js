import axios from "axios";
import { getSyncState } from "./serviceWorker";

/**
 * Sign out of this device: shared by the header's avatar menu (desktop) and the Profile page
 * (phones, where the header is hidden). Resolves false if the user backed out.
 */
export async function logout(history) {
    // Edits made offline stay queued on this device and are sent at the next sign-in here.
    const { pending } = getSyncState();
    if (pending > 0) {
        const what = pending === 1 ? "A note edit made offline hasn't" : `${pending} note edits made offline haven't`;
        if (!window.confirm(`${what} synced yet. It will be sent the next time you sign in on this device. Log out anyway?`)) return false;
    }
    localStorage.removeItem("userInfo");
    try {
        await axios.get("/api/users/logout", { withCredentials: true });
    } catch (e) {
        // Offline: still leave; the server-side session is ended at the next logout or expiry.
    }
    history.push("/");
    return true;
}
