import React, { useCallback, useEffect, useRef, useState } from "react";
import { useHistory, useLocation } from "react-router-dom";
import axios from "axios";
import Snackbar from "@mui/material/Snackbar";
import { REMINDERS_CHANGED, announceRemindersChanged, distanceMetres, isPlace } from "./notesv2/reminderUtils";
import { readUserInfo } from "../utils/session";

/*
 * Rings place reminders. Mounted once in App.js, on every signed-in screen.
 *
 * A web app can't watch a phone's position in the background (neither iOS nor Android allows
 * it), so a location reminder here means: while NoteIt is open — and the moment it comes back
 * to the front — the app checks where the phone is, and when it is within a reminder's radius it
 * tells the server (POST /api/remainders/:id/arrive), which checks the distance again, sends the
 * push / Telegram notification and closes the reminder. A small in-app notice shows too.
 *
 * Position is only watched while there is at least one pending place reminder and location
 * access has been granted (the reminder sheet asks for it when a place is set from "my current
 * location"; otherwise the first check asks once). Nothing about the position is sent anywhere
 * until the phone is inside a reminder's area.
 */

const config = { withCredentials: true };
const jsonConfig = { withCredentials: true, headers: { "Content-Type": "application/json" } };
// A reminder made moments ago, by someone standing at the place, shouldn't ring at once.
const JUST_MADE_MS = 10 * 60 * 1000;
// Pending reminders are re-read at most this often by themselves (changes announce themselves).
const REFRESH_MS = 10 * 60 * 1000;
// How much of a fix's reported accuracy still counts as "there"; leaving needs this much margin.
const ACCURACY_ALLOWANCE_M = 150;
const LEAVE_FACTOR = 1.5;
const NO_WATCH = [/^\/$/, /^\/register\/?$/, /^\/forgotpassword\/?$/, /^\/passwordreset\//, /^\/confirm\//, /^\/mcp-login\/?$/];

const watchOptions = { enableHighAccuracy: false, maximumAge: 30000, timeout: 60000 };

const LocationReminders = () => {
    const history = useHistory();
    const { pathname } = useLocation();
    const [reminders, setReminders] = useState([]);
    const [notice, setNotice] = useState(null);
    const inside = useRef(new Set()); // reminder ids the phone is currently within
    const firing = useRef(new Set());
    const firstFix = useRef(true);
    const watchId = useRef(null);
    const lastLoad = useRef(0);
    const remindersRef = useRef(reminders);
    remindersRef.current = reminders;

    const appScreen = !NO_WATCH.some((re) => re.test(pathname)) && !!readUserInfo();

    const load = useCallback(async () => {
        lastLoad.current = Date.now();
        try {
            const { data } = await axios.get("/api/remainders", config);
            setReminders((Array.isArray(data) ? data : []).filter(isPlace));
        } catch (e) {
            // signed out or offline: keep what we have (nothing rings without the server anyway)
        }
    }, []);

    // Load when a signed-in screen opens, when a page changes reminders, and on returning to the app.
    useEffect(() => {
        if (!appScreen) {
            setReminders([]);
            return undefined;
        }
        load();
        const onChanged = () => load();
        const onVisible = () => {
            if (document.visibilityState !== "visible") return;
            firstFix.current = true; // a fresh look at where we are now
            if (Date.now() - lastLoad.current > REFRESH_MS) load();
        };
        window.addEventListener(REMINDERS_CHANGED, onChanged);
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            window.removeEventListener(REMINDERS_CHANGED, onChanged);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [appScreen, load]);

    const arrive = useCallback(
        async (reminder, pos) => {
            if (firing.current.has(reminder._id)) return;
            firing.current.add(reminder._id);
            try {
                const { data } = await axios.post(
                    `/api/remainders/${encodeURIComponent(reminder._id)}/arrive`,
                    { lat: pos.lat, lng: pos.lng, accuracy: pos.accuracy },
                    jsonConfig
                );
                if (data && data.rang) {
                    const r = data.reminder || reminder;
                    setNotice({
                        id: Date.now(),
                        text: `${r.description || "Reminder"} — you're near ${reminder.location.name}`,
                        noteId: r.note && r.note._id,
                    });
                }
                announceRemindersChanged();
                load();
            } catch (e) {
                // 409 (already rang / not there by the server's reckoning) or offline: nothing to show
                if (e.response && (e.response.status === 404 || e.response.status === 409)) load();
            } finally {
                firing.current.delete(reminder._id);
            }
        },
        [load]
    );

    const onPosition = useCallback(
        (position) => {
            const pos = { lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy || 0 };
            const allowance = Math.min(pos.accuracy, ACCURACY_ALLOWANCE_M);
            const first = firstFix.current;
            firstFix.current = false;
            const now = Date.now();
            remindersRef.current.forEach((r) => {
                const l = r.location;
                const d = distanceMetres(pos.lat, pos.lng, l.lat, l.lng);
                const wasInside = inside.current.has(r._id);
                if (wasInside) {
                    if (d > l.radius * LEAVE_FACTOR + allowance) inside.current.delete(r._id);
                    return;
                }
                if (d > l.radius + allowance) return;
                inside.current.add(r._id);
                // Opening the app at the place rings it — unless the reminder was set here just now.
                if (first && r.createdAt && now - new Date(r.createdAt).getTime() < JUST_MADE_MS) return;
                arrive(r, pos);
            });
        },
        [arrive]
    );

    // Watch the position only while there are place reminders and the screen is in front.
    useEffect(() => {
        const geo = typeof navigator !== "undefined" ? navigator.geolocation : null;
        if (!geo || !appScreen || !reminders.length) return undefined;
        let stopped = false;

        const stop = () => {
            if (watchId.current !== null) {
                geo.clearWatch(watchId.current);
                watchId.current = null;
            }
        };
        const start = () => {
            if (stopped || watchId.current !== null || document.visibilityState === "hidden") return;
            firstFix.current = true;
            watchId.current = geo.watchPosition(onPosition, () => stop(), watchOptions);
        };
        const startIfAllowed = async () => {
            if (!navigator.permissions || !navigator.permissions.query) {
                start();
                return;
            }
            try {
                const status = await navigator.permissions.query({ name: "geolocation" });
                if (stopped) return;
                // "prompt": the watch itself asks, once; a refusal turns it to "denied" and it stays quiet.
                if (status.state !== "denied") start();
                status.onchange = () => {
                    if (status.state === "granted") start();
                    else stop();
                };
            } catch (e) {
                start();
            }
        };
        const onVisibility = () => {
            if (document.visibilityState === "visible") startIfAllowed();
            else stop();
        };

        startIfAllowed();
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            stopped = true;
            document.removeEventListener("visibilitychange", onVisibility);
            stop();
        };
    }, [appScreen, reminders.length, onPosition]);

    // Forget "inside" for reminders that are gone, so a re-created one can ring again.
    useEffect(() => {
        const ids = new Set(reminders.map((r) => r._id));
        inside.current.forEach((id) => {
            if (!ids.has(id)) inside.current.delete(id);
        });
    }, [reminders]);

    return (
        <Snackbar
            key={notice ? notice.id : "none"}
            open={!!notice}
            autoHideDuration={8000}
            onClose={(e, reason) => {
                if (reason !== "clickaway") setNotice(null);
            }}
            anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
            className="nit-place-toast"
            message={notice ? `📍 ${notice.text}` : ""}
            action={
                notice ? (
                    <button
                        type="button"
                        className="nit-place-toast-action"
                        onClick={() => {
                            const target = notice.noteId ? `/notesv2?note=${encodeURIComponent(notice.noteId)}` : "/notesv2?view=reminders";
                            setNotice(null);
                            history.push(target);
                        }}
                    >
                        Open
                    </button>
                ) : null
            }
        />
    );
};

export default LocationReminders;
