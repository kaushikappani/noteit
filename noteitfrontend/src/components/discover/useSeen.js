import { useEffect, useRef } from "react";
import { markSeen } from "../agents/agentsApi";

const LOOK_MS = 2000; // on screen this long counts as seen
const SEND_MS = 1200; // then a few are sent together
const BARS = "0px 0px -64px 0px"; // the phone's tab bar covers the bottom of the page

/**
 * Notices which stories (elements with data-story inside `rootRef`) the user has had on screen for
 * two seconds and tells the server. Nothing counts while the app is in the background or `paused`
 * (something is open on top of the page).
 *
 * @param {{ _id: string, seenAt?: string }[]} stories  everything on the page
 * @param {(ids: string[]) => void} onSeen
 */
export default function useSeen(rootRef, stories, paused, onSeen) {
    const latest = useRef(onSeen);
    latest.current = onSeen;
    const unseen = useRef(new Set());
    unseen.current = new Set(stories.filter((s) => !s.seenAt).map((s) => s._id));
    const queue = useRef({ ids: new Set(), timer: null });

    // Sending is on its own, so that what was seen is still sent when the page is left.
    useEffect(() => {
        const q = queue.current;
        const send = () => {
            clearTimeout(q.timer);
            const ids = [...q.ids];
            q.ids.clear();
            if (ids.length) markSeen(ids).catch(() => ids.forEach((id) => q.ids.add(id))); // goes along next time
        };
        q.send = send;
        const onHide = () => document.visibilityState === "hidden" && send();
        document.addEventListener("visibilitychange", onHide);
        return () => {
            document.removeEventListener("visibilitychange", onHide);
            send();
        };
    }, []);

    // Only another set of stories starts the watching again: one being seen must not reset the rest.
    const key = stories.map((s) => s._id).join();
    useEffect(() => {
        if (paused || !key || !rootRef.current || typeof IntersectionObserver !== "function") return undefined;
        const timers = new Map();
        const stop = (id) => {
            clearTimeout(timers.get(id));
            timers.delete(id);
        };
        const seen = (id) => {
            timers.delete(id);
            if (!unseen.current.has(id)) return;
            const q = queue.current;
            q.ids.add(id);
            clearTimeout(q.timer);
            q.timer = setTimeout(q.send, SEND_MS);
            latest.current([id]);
        };
        const observer = new IntersectionObserver(
            (entries) =>
                entries.forEach((e) => {
                    const id = e.target.dataset.story;
                    // Most of the story, or most of the screen when the story is taller than that.
                    const enough = e.intersectionRatio >= 0.6 || (e.rootBounds && e.intersectionRect.height >= e.rootBounds.height * 0.6);
                    if (!enough) stop(id);
                    else if (!timers.has(id) && unseen.current.has(id)) timers.set(id, setTimeout(() => seen(id), LOOK_MS));
                }),
            { threshold: [0, 0.2, 0.4, 0.6, 0.8, 1], rootMargin: BARS }
        );
        const watch = () => {
            observer.disconnect();
            [...timers.keys()].forEach(stop);
            if (document.visibilityState === "hidden") return;
            rootRef.current.querySelectorAll("[data-story]").forEach((el) => observer.observe(el));
        };
        watch();
        document.addEventListener("visibilitychange", watch);
        return () => {
            document.removeEventListener("visibilitychange", watch);
            observer.disconnect();
            [...timers.keys()].forEach(stop);
        };
    }, [rootRef, key, paused]);
}
