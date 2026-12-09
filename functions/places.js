/**
 * Places for location reminders, through OpenStreetMap's Nominatim (routes/remainder.js
 * GET /api/remainders/places). Proxied here so the browser never talks to a third party, so the
 * app identifies itself with one User-Agent as Nominatim's usage policy asks, so calls are
 * spaced out (their limit is one a second, process-wide) and so answers are cached a day in
 * Redis. What leaves the server is the search text, or a lat/lng pair — never who asked.
 *
 *   searchPlaces(q, { near })  → [{ name, address, lat, lng }]   at most MAX_RESULTS
 *   reversePlace(lat, lng)     → { name, address, lat, lng } | null
 *   distanceMetres(lat1, lng1, lat2, lng2)
 */
const client = require("../middleware/redis");

const BASE = process.env.PLACES_API_BASE || "https://nominatim.openstreetmap.org";
const USER_AGENT = process.env.PLACES_USER_AGENT || "NoteIt/1.0 (location reminders; https://github.com/kaushikappani/noteit)";
const CACHE_SECONDS = 24 * 60 * 60;
const SPACING_MS = 1100;
const TIMEOUT_MS = 8000;
const MAX_RESULTS = 6;
// Searches are biased to a box this wide (in degrees, ≈ 55 km) around the user's position.
const NEAR_BOX = 0.5;

const round6 = (n) => Math.round(n * 1e6) / 1e6;

let queue = Promise.resolve();
let lastAt = 0;
/** Run `fn` after the previous call, at least SPACING_MS after it started. */
function spaced(fn) {
    const run = queue.then(async () => {
        const wait = lastAt + SPACING_MS - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        lastAt = Date.now();
        return fn();
    });
    queue = run.catch(() => {});
    return run;
}

async function getJson(path, params) {
    const url = new URL(path, BASE);
    Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        const res = await fetch(url, {
            headers: { "User-Agent": USER_AGENT, Accept: "application/json", "Accept-Language": "en" },
            signal: controller.signal,
        });
        if (!res.ok) throw new Error(`places: HTTP ${res.status}`);
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

async function cached(key, compute) {
    try {
        const hit = await client.v4.get(key);
        if (hit) return JSON.parse(hit);
    } catch (e) {
        // Redis trouble: just ask Nominatim
    }
    const value = await compute();
    try {
        await client.v4.set(key, JSON.stringify(value), { EX: CACHE_SECONDS });
    } catch (e) {
        // not cached this time
    }
    return value;
}

/** One Nominatim row as the app's place shape, or null when it has no name or position. */
function shape(row) {
    if (!row || typeof row !== "object") return null;
    const display = String(row.display_name || "");
    const parts = display.split(",").map((s) => s.trim()).filter(Boolean);
    const name = String(row.name || parts[0] || "").trim();
    const lat = Number(row.lat);
    const lng = Number(row.lon);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    const rest = parts[0] && parts[0].toLowerCase() === name.toLowerCase() ? parts.slice(1) : parts;
    return {
        name: name.slice(0, 120),
        address: rest.slice(0, 4).join(", ").slice(0, 160),
        lat: round6(lat),
        lng: round6(lng),
    };
}

async function searchPlaces(q, { near = null } = {}) {
    const text = String(q || "").trim().slice(0, 120);
    if (text.length < 2) return [];
    const nearKey = near ? `${near.lat.toFixed(2)},${near.lng.toFixed(2)}` : "";
    return cached(`places:q:${nearKey}:${text.toLowerCase()}`, async () => {
        const params = { q: text, format: "jsonv2", limit: MAX_RESULTS, addressdetails: 0 };
        if (near) {
            params.viewbox = [near.lng - NEAR_BOX, near.lat + NEAR_BOX, near.lng + NEAR_BOX, near.lat - NEAR_BOX].map((n) => n.toFixed(3)).join(",");
            params.bounded = 0;
        }
        const rows = await spaced(() => getJson("/search", params));
        return (Array.isArray(rows) ? rows : []).map(shape).filter(Boolean).slice(0, MAX_RESULTS);
    });
}

async function reversePlace(lat, lng) {
    return cached(`places:r:${lat.toFixed(4)},${lng.toFixed(4)}`, async () => {
        const row = await spaced(() => getJson("/reverse", { lat: lat.toFixed(6), lon: lng.toFixed(6), format: "jsonv2", zoom: 17 }));
        const place = shape(row);
        return place ? { ...place, lat: round6(lat), lng: round6(lng) } : null;
    });
}

/** Great-circle distance in metres (haversine). */
function distanceMetres(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

module.exports = { searchPlaces, reversePlace, distanceMetres, MAX_RESULTS };
