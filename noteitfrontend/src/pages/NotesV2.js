import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useHistory, useLocation } from "react-router-dom";
import axios from "axios";
import { useMediaQuery, useTheme } from "@mui/material";
import Snackbar from "@mui/material/Snackbar";
import { Archive, Bell, Journals, PencilSquare, People, PinAngle, Plus, Search, Tag, XLg } from "react-bootstrap-icons";
import Header from "../components/Header";
import NotesV2LeftCard from "../components/NotesV2LeftCard";
import NotesV2Detailed from "../components/NotesV2Detailed";
import ReminderSheet from "../components/notesv2/ReminderSheet";
import RemindersView from "../components/notesv2/RemindersView";
import ColorPopover from "../components/notesv2/ColorPopover";
import Sheet from "../components/notesv2/Sheet";
import usePushSubscription from "../hooks/usePushSubscription";
import {
    NOTE_COLORS,
    byEdited,
    checklistProgress,
    collectLabels,
    deriveTitle,
    errorMessage,
    hasLabel,
    hasText,
    isDefaultColor,
    matchesQuery,
    noteLabels,
    noteTitle,
    sameLabel,
} from "../components/notesv2/noteUtils";
import { announceRemindersChanged, byDue, formatWhen, recentPlaces, reminderWhen, remindersByNote } from "../components/notesv2/reminderUtils";
import ChatPage from "./NoteItChat";
import useRefreshOnReturn from "../utils/useRefreshOnReturn";
import PullToRefresh from "../components/PullToRefresh";
import "./NotesV2.css";

// On phones the open note gets its own history entry, so the system/browser back
// button returns to the list instead of leaving the page.
const NOTE_HASH = "#note";
const SAVE_DELAY = 1000;
const config = { withCredentials: true };

const VIEWS = {
    all: { label: "All notes", icon: Journals },
    pinned: { label: "Pinned", icon: PinAngle },
    reminders: { label: "Reminders", icon: Bell },
    archived: { label: "Archived", icon: Archive },
    shared: { label: "Shared with me", icon: People },
};
const NOTE_VIEWS = ["all", "pinned", "archived", "shared"];

const EMPTY = {
    all: { title: "No notes yet", text: "Capture ideas, lists and anything worth keeping." },
    pinned: { title: "No pinned notes", text: "Pin the notes you use most and they'll stay on top." },
    archived: { title: "Nothing archived", text: "Archive notes you're done with — they'll wait here." },
    shared: { title: "Nothing shared with you yet", text: "When someone shares a note with you, it shows up here." },
};

// The empty list under an active label filter, per view.
const EMPTY_LABEL = {
    all: "No note has this label yet. Add it from a note's label row.",
    pinned: "No pinned note has this label.",
    archived: "No archived note has this label.",
    shared: "No note shared with you has this label.",
};

const sameColor = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();
const sameList = (a = [], b = []) => a.length === b.length && a.every((x, i) => x === b[i]);
const sortByDate = (list) => [...list].sort(byDue);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Server search (GET /api/notes/search): typed text searches the full text of every note, not
// just the previews the list holds. Its filters, as chips under the search box.
const SEARCH_DELAY = 280;
const SEARCH_SCOPES = [
    { id: "all", label: "Everything" },
    { id: "notes", label: "Notes" },
    { id: "archived", label: "Archived" },
    { id: "shared", label: "Shared" },
];
const SEARCH_WHEN = [
    { id: "any", label: "Any time" },
    { id: "today", label: "Today" },
    { id: "week", label: "7 days" },
    { id: "month", label: "30 days" },
    { id: "year", label: "This year" },
];
// The search scope that matches the list being looked at, unless a chip says otherwise.
const scopeForView = (view) => (view === "archived" ? "archived" : view === "shared" ? "shared" : "all");
const whenRange = (when, now = new Date()) => {
    const day = 24 * 60 * 60 * 1000;
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    switch (when) {
        case "today":
            return { from: startOfToday };
        case "week":
            return { from: new Date(now.getTime() - 7 * day) };
        case "month":
            return { from: new Date(now.getTime() - 30 * day) };
        case "year":
            return { from: new Date(now.getFullYear(), 0, 1) };
        default:
            return null;
    }
};

const CardSkeleton = () => (
    <div className="nv2-card skeleton" aria-hidden="true">
        <span className="nv2-skel line" style={{ width: "55%" }} />
        <span className="nv2-skel line" />
        <span className="nv2-skel line" style={{ width: "80%" }} />
        <span className="nv2-skel line short" />
    </div>
);

const NotesV2 = () => {
    const history = useHistory();
    const location = useLocation();
    const theme = useTheme();
    // Below md (900px) the panes would only stack, so show the list OR the open note.
    const isCompact = useMediaQuery(theme.breakpoints.down("md"), { noSsr: true });
    // Touch screens can't hover, so card actions are shown inline there.
    const noHover = useMediaQuery("(hover: none)", { noSsr: true });

    const [user, setUser] = useState({});
    const [busy, setBusy] = useState(0);
    const [notes, setNotes] = useState([]);
    const [notesState, setNotesState] = useState({ loading: true, error: null, loaded: false });
    const [archived, setArchived] = useState({ items: [], loading: false, error: null, loaded: false });
    const [shared, setShared] = useState({ items: [], loading: false, error: null, loaded: false });
    const [reminders, setReminders] = useState([]);
    const [remState, setRemState] = useState({ loading: true, error: null });
    const [past, setPast] = useState({ items: [], loading: false, error: null, loaded: false });
    const [view, setView] = useState("all");
    const [colorFilter, setColorFilter] = useState(null);
    const [labelFilter, setLabelFilter] = useState(null);
    const [query, setQuery] = useState("");
    const [searchFilters, setSearchFilters] = useState({ scope: null, when: "any" }); // scope null = follow the view
    const [search, setSearch] = useState({ key: "", results: null, total: 0, loading: false, error: null });
    const [now, setNow] = useState(() => new Date());
    const [toast, setToast] = useState(null);
    const [openNote, setOpenNote] = useState(null);
    const [saveInfo, setSaveInfo] = useState({});
    const [reminderSheet, setReminderSheet] = useState({ open: false, reminder: null, note: null });
    const [colorTarget, setColorTarget] = useState(null);
    const [confirmDelete, setConfirmDelete] = useState(null);
    const [deleting, setDeleting] = useState(false);

    const [mobileView, setMobileView] = useState("list"); // "list" | "note" (compact only)
    const showList = !isCompact || mobileView === "list";
    const showDetail = !isCompact || mobileView === "note";
    const listScrollY = useRef(0);
    const [navHeight, setNavHeight] = useState(0);

    const push = usePushSubscription(user);

    // ---- refs used by saving (stable across renders) ----
    const mounted = useRef(true);
    const openRef = useRef(null);
    openRef.current = openNote;
    const draftSeq = useRef(0);
    const serverIds = useRef({}); // open-note key -> note _id (drafts get one when created)
    const lastSaved = useRef({}); // key -> { title, content, saved } as the server has it
    const pendingSave = useRef(null); // { key, title, content } waiting for the debounce
    const saveTimer = useRef(null);
    const saveChain = useRef(Promise.resolve());
    const persisting = useRef(new Set()); // note ids with a save on the way
    const labelSaves = useRef({}); // note id -> { seq, pending, confirmed, chain } (label saves, one at a time)
    const draftLabels = useRef({}); // open-note key -> labels of a note not created yet (sent with the create)
    const failedSave = useRef(null);
    const pendingLink = useRef(null); // ?note= waiting for the lists to load
    const pendingAction = useRef(null); // ?new=1 (a note, or a reminder with ?view=reminders): once the page is up
    const lastNotesView = useRef("all");
    const flushRef = useRef(() => Promise.resolve());

    const setLoading = useCallback((on) => setBusy((c) => Math.max(0, c + (on ? 1 : -1))), []);
    const showToast = useCallback((t) => setToast({ id: Date.now(), ...t }), []);
    const showError = useCallback((e, fallback) => showToast({ message: errorMessage(e, fallback), type: "error" }), [showToast]);

    // ---------------------------------------------------------------- phone layout / history
    const openDetail = () => {
        if (!isCompact) return;
        if (mobileView !== "note") listScrollY.current = window.scrollY;
        setMobileView("note");
        if (history.location.hash !== NOTE_HASH) {
            history.push({ pathname: history.location.pathname, search: history.location.search, hash: NOTE_HASH });
        }
    };

    const closeDetail = () => {
        if (history.location.hash === NOTE_HASH) history.goBack(); // the listener below shows the list
        else setMobileView("list");
    };

    useEffect(() => {
        // A reload on /notesv2#note has no list entry behind it, so drop the hash.
        if (history.location.hash === NOTE_HASH) {
            history.replace({ pathname: history.location.pathname, search: history.location.search });
        }
        return history.listen((loc) => {
            if (loc.hash !== NOTE_HASH) {
                setMobileView("list");
                flushRef.current(); // back to the list: save now rather than after the pause
            }
        });
    }, [history]);

    useEffect(() => {
        if (!isCompact) return;
        // Open a note at its top; going back returns to where the list was.
        window.scrollTo({ top: mobileView === "note" ? 0 : listScrollY.current, left: 0, behavior: "instant" });
    }, [mobileView, isCompact]);

    useEffect(() => {
        // The editor toolbar and the search bar stick just below the fixed navbar.
        const measure = () => {
            const nav = document.querySelector(".navbar.fixed-top");
            setNavHeight(nav ? nav.offsetHeight : 0);
        };
        measure();
        window.addEventListener("resize", measure);
        return () => window.removeEventListener("resize", measure);
    }, []);

    // ---------------------------------------------------------------- loading
    const fetchUser = async () => {
        try {
            const { data } = await axios.get("/api/users/info", config);
            setUser(data);
        } catch (e) {
            showError(e, "Please sign in again.");
            history.push("/");
        }
    };

    const fetchNotes = useCallback(async () => {
        setNotesState((s) => ({ ...s, loading: true, error: null }));
        setLoading(true);
        try {
            const { data } = await axios.get("/api/notes", config);
            if (!mounted.current) return;
            const fresh = (data.modifiedNotes || []);
            // Keep what's typed in a note that is still being saved, and labels still being saved.
            const pendingId = pendingSave.current && serverIds.current[pendingSave.current.key];
            const dirty = (id) => persisting.current.has(id) || id === pendingId;
            const labelsDirty = (id) => !!labelSaves.current[id] && labelSaves.current[id].pending > 0;
            setNotes((prev) => {
                const local = Object.fromEntries(prev.filter((n) => dirty(n._id) || labelsDirty(n._id)).map((n) => [n._id, n]));
                return fresh.map((n) => {
                    const mine = local[n._id];
                    if (!mine) return n;
                    const text = dirty(n._id) ? { title: mine.title, content: mine.content, checklist: mine.checklist } : null;
                    return { ...n, ...text, ...(labelsDirty(n._id) ? { labels: mine.labels } : null) };
                });
            });
            setNotesState({ loading: false, error: null, loaded: true });
        } catch (e) {
            if (e.response && e.response.status === 401) {
                // The session is gone — back to sign in.
                localStorage.removeItem("userInfo");
                history.push("/");
                return;
            }
            // Anything else (a 5xx while the server restarts during a deploy, say) is worth a retry,
            // not a sign-out: wiping userInfo here while the cookie stayed valid is what left
            // MarketDesk asking a signed-in user to sign in.
            setNotesState((s) => ({ loading: false, error: errorMessage(e, "Couldn't load your notes."), loaded: s.loaded }));
        } finally {
            setLoading(false);
        }
    }, [history, setLoading]);

    const fetchArchived = useCallback(async () => {
        setArchived((a) => ({ ...a, loading: true, error: null }));
        try {
            const { data } = await axios.get("/api/notes/archived", config);
            if (!mounted.current) return;
            setArchived({ items: (data.notes || []).map((n) => ({ ...n, archived: true })), loading: false, error: null, loaded: true });
        } catch (e) {
            setArchived((a) => ({ ...a, loading: false, error: errorMessage(e, "Couldn't load archived notes.") }));
        }
    }, []);

    const fetchShared = useCallback(async () => {
        setShared((s) => ({ ...s, loading: true, error: null }));
        try {
            const { data } = await axios.get("/api/notes/shared", config);
            if (!mounted.current) return;
            setShared({ items: (data.notes || []).map((n) => ({ ...n, edit: false, shared: true })), loading: false, error: null, loaded: true });
        } catch (e) {
            setShared((s) => ({ ...s, loading: false, error: errorMessage(e, "Couldn't load notes shared with you.") }));
        }
    }, []);

    const fetchReminders = useCallback(async () => {
        setRemState((s) => ({ ...s, loading: true, error: null }));
        try {
            const { data } = await axios.get("/api/remainders", config);
            if (!mounted.current) return;
            setReminders(sortByDate(Array.isArray(data) ? data : []));
            setRemState({ loading: false, error: null });
        } catch (e) {
            setRemState({ loading: false, error: errorMessage(e, "Couldn't load reminders.") });
        }
    }, []);

    const fetchPast = useCallback(async () => {
        setPast((p) => ({ ...p, loading: true, error: null }));
        try {
            const { data } = await axios.get("/api/remainders?scope=past", config);
            if (!mounted.current) return;
            setPast({ items: Array.isArray(data) ? data : [], loading: false, error: null, loaded: true });
        } catch (e) {
            setPast((p) => ({ ...p, loading: false, error: errorMessage(e, "Couldn't load earlier reminders.") }));
        }
    }, []);

    const reloadAll = () => {
        fetchNotes();
        fetchShared();
        fetchReminders();
        if (archived.loaded) fetchArchived();
        if (past.loaded) fetchPast();
    };

    // Back in the app after a while: pick up notes saved elsewhere (Telegram, another device).
    // Reminders already refetch on every return (above), so only the note lists here.
    useRefreshOnReturn(() => {
        fetchNotes();
        fetchShared();
        if (archived.loaded) fetchArchived();
    });

    useEffect(() => {
        mounted.current = true;
        fetchUser();
        fetchNotes();
        fetchShared();
        fetchReminders();
        return () => {
            mounted.current = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (view === "archived" && !archived.loaded && !archived.loading && !archived.error) fetchArchived();
    }, [view, archived, fetchArchived]);

    // Relative times ("in 5 min", "Edited 2 min ago") stay current.
    useEffect(() => {
        const t = setInterval(() => setNow(new Date()), 30 * 1000);
        return () => clearInterval(t);
    }, []);

    // A reminder that comes due fires on the server and leaves the pending list: refresh then.
    useEffect(() => {
        const upcoming = reminders.map((r) => new Date(r.date).getTime()).filter((t) => t > Date.now());
        if (!upcoming.length) return undefined;
        const delay = Math.min(...upcoming) - Date.now() + 5000;
        if (delay > 2147483647) return undefined;
        const t = setTimeout(() => {
            fetchReminders();
            if (past.loaded) fetchPast();
        }, delay);
        return () => clearTimeout(t);
    }, [reminders, past.loaded, fetchReminders, fetchPast]);

    useEffect(() => {
        const onVisible = () => {
            if (document.visibilityState === "visible") fetchReminders();
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => document.removeEventListener("visibilitychange", onVisible);
    }, [fetchReminders]);

    // ---------------------------------------------------------------- saving
    // extra.offline: the service worker queued the edit (no network); it syncs when back online.
    const setSave = (key, status, error = null, extra = {}) => {
        if (!mounted.current) return;
        setSaveInfo((s) => ({ ...s, [key]: { status, error, ...extra } }));
    };

    const updateNoteEverywhere = (id, patch) => {
        const apply = (list) => list.map((n) => (n._id === id ? { ...n, ...(typeof patch === "function" ? patch(n) : patch) } : n));
        setNotes(apply);
        setArchived((a) => ({ ...a, items: apply(a.items) }));
        setSearch((s) => (s.results ? { ...s, results: apply(s.results) } : s));
    };
    const dropFromResults = (id) => setSearch((s) => (s.results ? { ...s, results: s.results.filter((n) => n._id !== id) } : s));

    const persist = async (snap) => {
        const { key } = snap;
        const base = lastSaved.current[key];
        if (base && base.title === snap.title && base.content === snap.content) {
            setSave(key, base.saved ? "saved" : "idle");
            return;
        }
        let id = serverIds.current[key];
        if (!id && !snap.title.trim() && !hasText(snap.content) && !/<(img|table|hr)\b/i.test(snap.content || "")) {
            setSave(key, "idle"); // an empty new note isn't created
            return;
        }
        // The server needs a title and some content; an untitled note is named after its first words.
        const title = snap.title.trim() || deriveTitle(snap.content) || "Untitled";
        const content = snap.content || "<p><br></p>";
        setSave(key, "saving");
        if (id) persisting.current.add(id);
        let queued = false;
        try {
            if (!id) {
                const labels = draftLabels.current[key] || [];
                const body = labels.length ? { title, content, labels } : { title, content };
                const { data } = await axios.post("/api/notes/create", body, config);
                id = data._id;
                serverIds.current[key] = id;
                const created = noteLabels(data);
                if (mounted.current) {
                    setNotes((list) => [
                        { ...data, content, checklist: checklistProgress(content), view: true, edit: true, user: "" },
                        ...list.filter((n) => n._id !== id),
                    ]);
                    setOpenNote((o) => (o && o.key === key ? { ...o, _id: id } : o));
                }
                // Labels changed while the note was being created: save them now that it exists.
                const latest = draftLabels.current[key];
                delete draftLabels.current[key];
                if (latest && !sameList(latest, created)) saveLabels(id, latest, created);
            } else {
                let updatedAt = new Date().toISOString();
                try {
                    const { data } = await axios.put(`/api/notes/${id}`, { title, content }, config);
                    if (data && data.updatedAt) updatedAt = data.updatedAt;
                    queued = !!(data && data.queued);
                } catch (e) {
                    if (!(e.response && e.response.status === 304)) throw e; // 304: nothing changed
                }
                if (mounted.current) updateNoteEverywhere(id, { title, content, updatedAt });
            }
            lastSaved.current[key] = { title: snap.title, content: snap.content, saved: true };
            failedSave.current = null;
            setSave(key, "saved", null, { offline: queued });
        } catch (e) {
            failedSave.current = snap;
            setSave(key, "error", errorMessage(e, "Couldn't save"));
        } finally {
            if (id) persisting.current.delete(id);
        }
    };

    /** Save whatever is waiting right away; resolves when every save so far has finished. */
    const flushSave = () => {
        clearTimeout(saveTimer.current);
        const snap = pendingSave.current;
        pendingSave.current = null;
        if (snap) {
            saveChain.current = saveChain.current.then(() => persist(snap)).catch(() => {});
        }
        return saveChain.current;
    };

    const queueSave = (snap) => {
        if (pendingSave.current && pendingSave.current.key !== snap.key) flushSave();
        pendingSave.current = snap;
        setSave(snap.key, "pending");
        clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(flushSave, SAVE_DELAY);
    };

    flushRef.current = flushSave;
    useEffect(() => {
        const flush = () => flushRef.current();
        const onHide = () => {
            if (document.visibilityState === "hidden") flush();
        };
        document.addEventListener("visibilitychange", onHide);
        window.addEventListener("pagehide", flush);
        return () => {
            document.removeEventListener("visibilitychange", onHide);
            window.removeEventListener("pagehide", flush);
            flush(); // leaving the page (e.g. via the navbar) still saves
        };
    }, []);

    const handleEdit = (key, { title, content }) => {
        const id = serverIds.current[key];
        if (id) {
            // The list shows the change straight away; the save follows after a pause in typing.
            // The list now holds the full text, so checklist progress is counted here.
            updateNoteEverywhere(id, {
                title: title.trim() || deriveTitle(content) || "Untitled",
                content,
                checklist: checklistProgress(content),
            });
        }
        queueSave({ key, title, content });
    };

    /**
     * Save a note's labels: shown at once, sent one request at a time per note (so the server
     * applies them in order); only the latest change's answer is applied, so a slow earlier one
     * can't undo a newer change. A failure goes back to the last labels the server accepted.
     */
    const saveLabels = (id, labels, before) => {
        const entry = labelSaves.current[id] || (labelSaves.current[id] = { seq: 0, pending: 0, confirmed: before, chain: Promise.resolve() });
        const seq = ++entry.seq;
        entry.pending += 1;
        updateNoteEverywhere(id, { labels });
        entry.chain = entry.chain.then(async () => {
            try {
                const { data } = await axios.put(`/api/notes/${id}`, { labels }, config);
                entry.confirmed = noteLabels(data);
                if (seq === entry.seq && mounted.current) updateNoteEverywhere(id, { labels: entry.confirmed, updatedAt: data.updatedAt });
            } catch (e) {
                if (seq === entry.seq && mounted.current) {
                    updateNoteEverywhere(id, { labels: entry.confirmed });
                    showError(e, "Couldn't save the labels.");
                }
            } finally {
                entry.pending -= 1;
            }
        });
    };

    const setNoteLabels = (meta, labels) => {
        const id = meta._id || serverIds.current[meta.key];
        if (id) {
            saveLabels(id, labels, noteLabels(findLoaded(id) || meta));
            return;
        }
        // Not created yet (nothing typed): keep them for the create.
        draftLabels.current[meta.key] = labels;
        setOpenNote((o) => (o && o.key === meta.key ? { ...o, labels } : o));
    };

    const handleLoaded = (key, { title, content }) => {
        const prev = lastSaved.current[key];
        lastSaved.current[key] = { title, content, saved: prev ? prev.saved : false };
    };

    const retrySave = () => {
        if (!failedSave.current) return;
        queueSave(failedSave.current);
        flushSave();
    };

    // ---------------------------------------------------------------- opening notes
    const openNoteObject = (n) => {
        const current = openRef.current;
        const currentId = current && (current._id || serverIds.current[current.key]);
        if (current && n._id && currentId === n._id) {
            openDetail(); // already open (e.g. a new note that has just been created)
            return;
        }
        flushSave();
        const key = n._id || `draft-${++draftSeq.current}`;
        if (n._id) serverIds.current[key] = n._id;
        setOpenNote({
            key,
            _id: n._id || null,
            title: n.title || "",
            color: n.color,
            pinned: !!n.pinned,
            archived: !!n.archived,
            edit: n.edit !== false,
            updatedAt: n.updatedAt,
            labels: noteLabels(n),
        });
        openDetail();
    };

    const closeOpenNote = () => {
        flushSave();
        setOpenNote(null);
        if (isCompact && mobileView === "note") closeDetail();
    };

    const handleNewNote = () => {
        if (!["all", "pinned"].includes(view)) setView("all");
        setQuery("");
        openNoteObject({});
    };

    const findLoaded = (id) =>
        notes.find((n) => n._id === id) || shared.items.find((n) => n._id === id) || archived.items.find((n) => n._id === id);

    /** Open a note that may not be in the loaded lists (a reminder's note, a notification link). */
    const openNoteById = async (id) => {
        const loaded = findLoaded(id);
        if (loaded) {
            openNoteObject(loaded);
            return;
        }
        setLoading(true);
        try {
            const [{ data }, arch] = await Promise.all([
                axios.get(`/api/notes/${id}/h0`, config),
                archived.loaded ? Promise.resolve(null) : axios.get("/api/notes/archived", config).catch(() => null),
            ]);
            let archivedItems = archived.items;
            if (arch && arch.data) {
                archivedItems = (arch.data.notes || []).map((n) => ({ ...n, archived: true }));
                setArchived({ items: archivedItems, loading: false, error: null, loaded: true });
            }
            const inArchive = archivedItems.find((n) => n._id === id);
            const n = data.note || {};
            openNoteObject(inArchive || { _id: n._id || id, title: n.title, updatedAt: n.updatedAt, edit: n.edit !== false, labels: n.labels });
        } catch (e) {
            showToast({ message: "That note isn't available any more.", type: "error" });
        } finally {
            setLoading(false);
        }
    };

    // Deep links from notifications and app shortcuts: /notesv2?note=<id>, /notesv2?view=reminders,
    // /notesv2?new=1 (a new note) and /notesv2?view=reminders&new=1 (a new reminder).
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        const noteId = params.get("note");
        const wanted = params.get("view");
        const create = params.get("new");
        if (!noteId && !wanted && !create) return;
        // Clean the address first, so the list is the entry the phone's back button returns to.
        history.replace({ pathname: location.pathname, search: "", hash: "" });
        if (wanted && VIEWS[wanted]) setView(wanted);
        if (noteId) pendingLink.current = noteId;
        else if (create) pendingAction.current = wanted === "reminders" ? "reminder" : "note";
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [location.search]);

    useEffect(() => {
        if (!pendingAction.current || !notesState.loaded) return;
        const action = pendingAction.current;
        pendingAction.current = null;
        if (action === "reminder") openReminderSheet({});
        else handleNewNote();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [notesState.loaded, location.search]);

    useEffect(() => {
        if (!pendingLink.current || !notesState.loaded || !(shared.loaded || shared.error)) return;
        const id = pendingLink.current;
        pendingLink.current = null;
        openNoteById(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [notesState.loaded, shared.loaded, shared.error, location.search]);

    // ---------------------------------------------------------------- note actions
    const togglePin = async (note) => {
        const id = note._id;
        updateNoteEverywhere(id, (n) => ({ pinned: !n.pinned }));
        try {
            const { data } = await axios.put(`/api/notes/${id}`, { pinned: true }, config); // the API toggles
            updateNoteEverywhere(id, { pinned: !!data.pinned, updatedAt: data.updatedAt });
        } catch (e) {
            updateNoteEverywhere(id, (n) => ({ pinned: !n.pinned }));
            showError(e, "Couldn't change the pin.");
        }
    };

    const setColor = async (note, code) => {
        const id = note._id;
        const before = note.color;
        updateNoteEverywhere(id, { color: code });
        try {
            const { data } = await axios.put(`/api/notes/${id}`, { color: code }, config);
            updateNoteEverywhere(id, { color: data.color, updatedAt: data.updatedAt });
        } catch (e) {
            updateNoteEverywhere(id, { color: before });
            showError(e, "Couldn't change the colour.");
        }
    };

    const isOpen = (id) => {
        const o = openRef.current;
        return !!o && (o._id || serverIds.current[o.key]) === id;
    };

    const unarchiveNote = async (note, { silent = false } = {}) => {
        const id = note._id;
        const moved = { ...note, archived: false };
        setArchived((a) => ({ ...a, items: a.items.filter((n) => n._id !== id) }));
        setNotes((list) => [moved, ...list.filter((n) => n._id !== id)]);
        if (isOpen(id)) setOpenNote((o) => ({ ...o, archived: false }));
        updateNoteEverywhere(id, { archived: false });
        try {
            await axios.put(`/api/notes/${id}`, { archived: true }, config); // toggles back
            if (!silent) showToast({ message: "Moved back to your notes" });
        } catch (e) {
            setNotes((list) => list.filter((n) => n._id !== id));
            setArchived((a) => ({ ...a, items: [note, ...a.items] }));
            updateNoteEverywhere(id, { archived: true });
            showError(e, "Couldn't unarchive the note.");
        }
    };

    const archiveNote = async (note) => {
        const id = note._id;
        if (isOpen(id)) {
            await flushSave();
            closeOpenNote();
        }
        const moved = { ...note, archived: true, pinned: note.pinned };
        setNotes((list) => list.filter((n) => n._id !== id));
        setArchived((a) => (a.loaded ? { ...a, items: [moved, ...a.items.filter((n) => n._id !== id)] } : a));
        updateNoteEverywhere(id, { archived: true });
        try {
            await axios.put(`/api/notes/${id}`, { archived: true }, config);
            showToast({ message: "Note archived", action: { label: "Undo", run: () => unarchiveNote(moved, { silent: true }) } });
        } catch (e) {
            setNotes((list) => [note, ...list]);
            setArchived((a) => ({ ...a, items: a.items.filter((n) => n._id !== id) }));
            updateNoteEverywhere(id, { archived: false });
            showError(e, "Couldn't archive the note.");
        }
    };

    const deleteNote = async (note) => {
        const id = note._id;
        setDeleting(true);
        try {
            // Edits waiting for a note that is being deleted don't matter any more.
            if (pendingSave.current && serverIds.current[pendingSave.current.key] === id) {
                clearTimeout(saveTimer.current);
                pendingSave.current = null;
            }
            await saveChain.current;
            await axios.delete(`/api/notes/${id}`, config);
            setReminders((list) => list.filter((r) => !(r.note && r.note._id === id)));
            announceRemindersChanged();
            setNotes((list) => list.filter((n) => n._id !== id));
            setArchived((a) => ({ ...a, items: a.items.filter((n) => n._id !== id) }));
            dropFromResults(id);
            if (isOpen(id)) {
                setOpenNote(null);
                if (isCompact && mobileView === "note") closeDetail();
            }
            setConfirmDelete(null);
            showToast({ message: "Note deleted" });
        } catch (e) {
            showError(e, "Couldn't delete the note.");
        } finally {
            setDeleting(false);
        }
    };

    // ---------------------------------------------------------------- reminders
    const upsertReminder = (r) => {
        if (r.expired) {
            setReminders((list) => list.filter((x) => x._id !== r._id));
            setPast((p) => ({ ...p, items: [r, ...p.items.filter((x) => x._id !== r._id)] }));
        } else {
            setReminders((list) => sortByDate([...list.filter((x) => x._id !== r._id), r]));
            setPast((p) => ({ ...p, items: p.items.filter((x) => x._id !== r._id) }));
        }
        announceRemindersChanged(); // the place watcher (LocationReminders) reloads
    };

    const submitReminder = async (payload, existing) => {
        const { data } = existing
            ? await axios.put(`/api/remainders/${existing._id}`, payload, config)
            : await axios.post("/api/remainders/add", payload, config);
        const r = data.reminder;
        upsertReminder(r);
        showToast({ message: r.location ? `Reminder set for when you're at ${r.location.name}` : `Reminder set for ${reminderWhen(r)}` });
    };

    const snoozeReminder = async (r, date, { silent = false } = {}) => {
        try {
            const { data } = await axios.put(`/api/remainders/${r._id}`, { date: date.toISOString() }, config);
            upsertReminder(data.reminder);
            if (!silent) showToast({ message: `Snoozed until ${formatWhen(date)}` });
        } catch (e) {
            showError(e, "Couldn't snooze the reminder.");
        }
    };

    const doneReminder = async (r) => {
        setReminders((list) => list.filter((x) => x._id !== r._id));
        try {
            const { data } = await axios.post(`/api/remainders/${r._id}/done`, {}, config);
            upsertReminder(data.reminder);
            const due = new Date(r.date);
            showToast({
                message: "Reminder done",
                action: due > new Date() ? { label: "Undo", run: () => snoozeReminder(r, due, { silent: true }) } : null,
            });
        } catch (e) {
            setReminders((list) => sortByDate([...list.filter((x) => x._id !== r._id), r]));
            showError(e, "Couldn't complete the reminder.");
        }
    };

    const deleteReminder = async (r) => {
        try {
            await axios.delete(`/api/remainders/${r._id}`, config);
            setReminders((list) => list.filter((x) => x._id !== r._id));
            setPast((p) => ({ ...p, items: p.items.filter((x) => x._id !== r._id) }));
            announceRemindersChanged();
            showToast({ message: "Reminder deleted" });
        } catch (e) {
            showError(e, "Couldn't delete the reminder.");
        }
    };

    const openReminderSheet = (opts) => setReminderSheet({ open: true, reminder: null, note: null, ...opts });

    // ---------------------------------------------------------------- derived data
    const byNote = useMemo(() => remindersByNote(reminders), [reminders]);

    const openMeta = useMemo(() => {
        if (!openNote) return null;
        const id = openNote._id || serverIds.current[openNote.key] || null;
        const live =
            id &&
            (notes.find((n) => n._id === id) || archived.items.find((n) => n._id === id) || shared.items.find((n) => n._id === id));
        if (!live) return { ...openNote, _id: id };
        return {
            ...openNote,
            _id: id,
            title: live.title,
            color: live.color,
            pinned: !!live.pinned,
            archived: archived.items.some((n) => n._id === id) || (!notes.some((n) => n._id === id) && openNote.archived),
            updatedAt: live.updatedAt || openNote.updatedAt,
            edit: live.edit !== false,
            labels: noteLabels(live),
        };
    }, [openNote, notes, archived.items, shared.items]);

    const openId = openMeta && openMeta._id;

    // The user's own labels (shared notes carry their owner's), with how many notes have each.
    const allLabels = useMemo(() => collectLabels(notes, archived.items), [notes, archived.items]);
    const labelNames = useMemo(() => allLabels.map((l) => l.label), [allLabels]);

    useEffect(() => {
        // The last note with the filtered label lost it (or was deleted): show everything again.
        if (labelFilter && !allLabels.some((l) => sameLabel(l.label, labelFilter))) setLabelFilter(null);
    }, [allLabels, labelFilter]);

    const usedColors = useMemo(
        () => NOTE_COLORS.filter((c) => !isDefaultColor(c.code) && notes.some((n) => sameColor(n.color, c.code))),
        [notes]
    );

    useEffect(() => {
        if (colorFilter && !usedColors.some((c) => sameColor(c.code, colorFilter))) setColorFilter(null);
    }, [usedColors, colorFilter]);

    const counts = {
        all: notes.length,
        pinned: notes.filter((n) => n.pinned).length,
        reminders: reminders.length,
        archived: archived.loaded ? archived.items.length : null,
        shared: shared.loaded ? shared.items.length : null,
    };

    const noteView = NOTE_VIEWS.includes(view) ? view : null;
    const listState = view === "archived" ? archived : view === "shared" ? shared : notesState;
    const source = view === "archived" ? archived.items : view === "shared" ? shared.items : notes;
    const colorApplies = colorFilter && (view === "all" || view === "pinned");
    const labelApplies = !!labelFilter && !!noteView;
    const inView = source.filter((n) => view !== "pinned" || n.pinned);
    const visible = inView
        .filter((n) => !colorApplies || sameColor(n.color, colorFilter))
        .filter((n) => !labelApplies || hasLabel(n, labelFilter))
        .filter((n) => matchesQuery(n, query.trim()))
        .sort(byEdited);
    // ---------------------------------------------------------------- server search
    // Typed text goes to the server, which reads every note in full (the list only has 150-char
    // previews) across own, archived and shared notes, and ranks the matches. The local matches
    // show instantly and the server's answer replaces them a moment later.
    const trimmedQuery = query.trim();
    const searching = trimmedQuery.length > 0 && !!noteView;
    const searchScope = searchFilters.scope || scopeForView(view);
    useEffect(() => {
        if (!searching) {
            setSearch({ key: "", results: null, total: 0, loading: false, error: null });
            return undefined;
        }
        const params = { q: trimmedQuery, scope: searchScope, limit: 50 };
        if (view === "pinned") params.pinned = 1;
        if (labelApplies) params.label = labelFilter;
        if (colorApplies) params.color = colorFilter;
        const range = whenRange(searchFilters.when);
        if (range) params.from = range.from.toISOString();
        const key = JSON.stringify(params);
        setSearch((s) => ({ ...s, key, loading: true, error: null }));
        const timer = setTimeout(async () => {
            try {
                const { data } = await axios.get("/api/notes/search", { ...config, params });
                if (!mounted.current) return;
                setSearch((s) => (s.key === key ? { key, results: data.results || [], total: data.total || 0, loading: false, error: null } : s));
            } catch (e) {
                if (!mounted.current) return;
                setSearch((s) => (s.key === key ? { ...s, loading: false, error: errorMessage(e, "Search isn't available right now.") } : s));
            }
        }, SEARCH_DELAY);
        return () => clearTimeout(timer);
    }, [searching, trimmedQuery, searchScope, searchFilters.when, view, labelApplies, labelFilter, colorApplies, colorFilter]);

    const serverResults = searching && search.results ? search.results : null;
    const shown = serverResults || visible;
    const sections = serverResults
        ? [{ id: "search", label: null, items: serverResults }]
        : view === "all"
            ? [
                  { id: "pinned", label: "Pinned", items: visible.filter((n) => n.pinned) },
                  { id: "others", label: visible.some((n) => n.pinned) ? "Others" : null, items: visible.filter((n) => !n.pinned) },
              ].filter((s) => s.items.length)
            : [{ id: view, label: null, items: visible }];

    const selectView = (v) => {
        setView(v);
        if (NOTE_VIEWS.includes(v)) lastNotesView.current = v;
        if (v === "reminders" || v === "archived" || v === "shared") setColorFilter(null);
    };

    /** Filter by a label (again: off). It narrows whichever notes view is showing. */
    const toggleLabelFilter = (label) => {
        const off = sameLabel(labelFilter, label) && !!noteView;
        setLabelFilter(off ? null : label);
        if (!noteView) selectView(lastNotesView.current); // from Reminders: back to the notes
    };

    const clearFilters = () => {
        setColorFilter(null);
        setLabelFilter(null);
    };

    const inlineActions = isCompact || noHover;

    // ---------------------------------------------------------------- render pieces
    const renderCard = (note) => (
        <NotesV2LeftCard
            key={note._id}
            note={note}
            now={now}
            variant={
                serverResults
                    ? note.shared ? "shared" : note.archived ? "archived" : "active"
                    : view === "archived" ? "archived" : view === "shared" ? "shared" : "active"
            }
            result={!!serverResults}
            selected={!isCompact && openId === note._id}
            reminder={(byNote[note._id] || [])[0] || null}
            inlineActions={inlineActions}
            onOpen={openNoteObject}
            onTogglePin={togglePin}
            onColor={(n, el) => setColorTarget({ note: n, el })}
            onArchive={archiveNote}
            onUnarchive={(n) => unarchiveNote(n)}
            onDelete={(n) => setConfirmDelete(n)}
            onRemind={(n) => openReminderSheet({ note: { _id: n._id, title: n.title } })}
        />
    );

    const renderNotesList = () => {
        if (listState.loading && !source.length) {
            return (
                <div className="nv2-cards" aria-busy="true" aria-label="Loading notes">
                    {[0, 1, 2, 3].map((i) => (
                        <CardSkeleton key={i} />
                    ))}
                </div>
            );
        }
        if (listState.error && !source.length) {
            return (
                <div className="nv2-error" role="alert">
                    <span>{listState.error}</span>
                    <button
                        type="button"
                        className="nv2-btn"
                        onClick={view === "archived" ? fetchArchived : view === "shared" ? fetchShared : fetchNotes}
                    >
                        Retry
                    </button>
                </div>
            );
        }
        if (searching && search.loading && !shown.length) {
            return (
                <div className="nv2-cards" aria-busy="true" aria-label="Searching">
                    {[0, 1].map((i) => (
                        <CardSkeleton key={i} />
                    ))}
                </div>
            );
        }
        if (!shown.length) {
            const where = serverResults ? SEARCH_SCOPES.find((s) => s.id === searchScope).label.toLowerCase() : view === "all" ? "" : `in ${VIEWS[view].label} `;
            const labelled = labelApplies ? `labelled “${labelFilter}” ` : "";
            const empty = searching
                ? { title: "No matching notes", text: `Nothing ${serverResults ? `in ${where} ` : where}${labelled}matches “${trimmedQuery}”.` }
                : colorApplies
                    ? {
                          title: "No notes in this colour",
                          text: labelApplies
                              ? `No note ${labelled}has this colour. Pick another, or clear the filters.`
                              : "Pick another colour, or clear the filter.",
                      }
                    : labelApplies
                        ? { title: `Nothing labelled “${labelFilter}”`, text: EMPTY_LABEL[view] }
                        : EMPTY[view];
            const Icon = searching ? Search : labelApplies && !colorApplies ? Tag : VIEWS[view].icon;
            return (
                <div className="nv2-empty">
                    <div className="nv2-empty-art" aria-hidden="true">
                        <Icon size={28} />
                    </div>
                    <h2>{empty.title}</h2>
                    <p>{empty.text}</p>
                    {searching ? (
                        <button type="button" className="nv2-btn" onClick={() => setQuery("")}>
                            Clear search
                        </button>
                    ) : colorApplies || labelApplies ? (
                        <button type="button" className="nv2-btn" onClick={clearFilters}>
                            {colorApplies && labelApplies ? "Clear filters" : "Clear filter"}
                        </button>
                    ) : (
                        (view === "all" || view === "pinned") &&
                        !isCompact && (
                            <button type="button" className="nv2-btn primary" onClick={handleNewNote}>
                                <Plus size={20} aria-hidden="true" /> New note
                            </button>
                        )
                    )}
                </div>
            );
        }
        return sections.map((s) => (
            <div key={s.id} className="nv2-section">
                {s.label && (
                    <h2 className="nv2-section-label">
                        {s.label}
                        <span className="nv2-section-count">{s.items.length}</span>
                    </h2>
                )}
                <div className="nv2-cards">{s.items.map(renderCard)}</div>
            </div>
        ));
    };

    const colorDots = (extraClass = "") =>
        usedColors.length > 0 &&
        (view === "all" || view === "pinned") && (
            <div className={`nv2-color-filter ${extraClass}`} role="group" aria-label="Filter by colour">
                {usedColors.map((c) => {
                    const active = sameColor(colorFilter, c.code);
                    return (
                        <button
                            key={c.code}
                            type="button"
                            className={`nv2-color-dot ${active ? "active" : ""}`}
                            aria-pressed={active}
                            aria-label={`${c.name} notes`}
                            title={`${c.name} notes`}
                            onClick={() => setColorFilter(active ? null : c.code)}
                        >
                            <span style={{ backgroundColor: c.code }} />
                        </button>
                    );
                })}
            </div>
        );

    /** Label filter as a scrolling chip row: phones, and the narrow (icons-only) rail on desktop. */
    const labelChips = (extraClass = "") =>
        allLabels.length > 0 && (
            <div className={`nv2-chips nv2-label-row ${extraClass}`} role="group" aria-label="Filter by label">
                {allLabels.map(({ label }) => {
                    const active = labelApplies && sameLabel(labelFilter, label);
                    return (
                        <button
                            key={label.toLowerCase()}
                            type="button"
                            className={`nv2-chip nv2-label-filter ${active ? "active" : ""}`}
                            aria-pressed={active}
                            title={label}
                            onClick={() => toggleLabelFilter(label)}
                        >
                            <Tag aria-hidden="true" />
                            <span className="nv2-label-filter-text">{label}</span>
                        </button>
                    );
                })}
            </div>
        );

    /** Search mode: where to look and how recent, as chips; the label / colour filters apply too. */
    const searchChips = searching && (
        <div className="nv2-chips nv2-search-filters" role="group" aria-label="Search filters">
            {SEARCH_SCOPES.map((s) => (
                <button
                    key={s.id}
                    type="button"
                    className={`nv2-chip ${searchScope === s.id ? "active" : ""}`}
                    aria-pressed={searchScope === s.id}
                    onClick={() => setSearchFilters((f) => ({ ...f, scope: s.id }))}
                >
                    {s.label}
                </button>
            ))}
            <span className="nv2-chip-gap" aria-hidden="true" />
            {SEARCH_WHEN.map((w) => (
                <button
                    key={w.id}
                    type="button"
                    className={`nv2-chip ${searchFilters.when === w.id ? "active" : ""}`}
                    aria-pressed={searchFilters.when === w.id}
                    onClick={() => setSearchFilters((f) => ({ ...f, when: w.id }))}
                >
                    {w.label}
                </button>
            ))}
        </div>
    );

    const searchStatus = searching && (
        <p className="nv2-search-status" aria-live="polite">
            {search.error
                ? search.error
                : search.loading
                    ? "Searching all your notes…"
                    : serverResults
                        ? `${plural(search.total, "result")}${search.total > serverResults.length ? ` · showing ${serverResults.length}` : ""} · searched the full text`
                        : ""}
        </p>
    );

    const searchBox = (
        <div className="nv2-search">
            <Search className="nv2-search-icon" aria-hidden="true" />
            <input
                type="search"
                className="nv2-search-input notesv2-search"
                placeholder={view === "all" ? "Search all notes" : `Search ${VIEWS[view].label.toLowerCase()}`}
                aria-label="Search notes"
                value={query}
                enterKeyHint="search"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === "Escape") setQuery("");
                }}
            />
            {query && (
                <button type="button" className="nv2-search-clear" onClick={() => setQuery("")} aria-label="Clear search">
                    <XLg aria-hidden="true" />
                </button>
            )}
        </div>
    );

    const remindersView = (
        <RemindersView
            reminders={reminders}
            status={remState}
            onRetry={fetchReminders}
            past={past}
            onLoadPast={fetchPast}
            now={now}
            compact={isCompact}
            push={push}
            onAdd={() => openReminderSheet({})}
            onDone={doneReminder}
            onSnooze={snoozeReminder}
            onEdit={(r) => openReminderSheet({ reminder: r })}
            onDelete={deleteReminder}
            onOpenNote={(id) => openNoteById(id)}
        />
    );

    const listPane = (
        <section className="nv2-list-pane" aria-label={VIEWS[view].label}>
            {isCompact && (
                <div className="nv2-seg nv2-tabs" role="tablist" aria-label="Notes or reminders">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={view !== "reminders"}
                        className={`nv2-seg-btn ${view !== "reminders" ? "active" : ""}`}
                        onClick={() => selectView(lastNotesView.current)}
                    >
                        <Journals aria-hidden="true" /> Notes
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={view === "reminders"}
                        className={`nv2-seg-btn ${view === "reminders" ? "active" : ""}`}
                        onClick={() => selectView("reminders")}
                    >
                        <Bell aria-hidden="true" /> Reminders
                        {reminders.length > 0 && <span className="nv2-seg-badge">{reminders.length}</span>}
                    </button>
                </div>
            )}

            {view === "reminders" ? (
                remindersView
            ) : (
                <>
                    {!isCompact && (
                        <div className="nv2-pane-head">
                            <div>
                                <h1 className="nv2-pane-title">{VIEWS[view].label}</h1>
                                <p className="nv2-pane-sub">
                                    {listState.loading && !source.length
                                        ? "Loading…"
                                        : query.trim() || colorApplies || labelApplies
                                            ? `${plural(shown.length, "note")} ${labelApplies ? `labelled “${labelFilter}”` : "found"}`
                                            : plural(inView.length, "note")}
                                </p>
                            </div>
                            {(view === "all" || view === "pinned") && (
                                <button type="button" className="nv2-icon-btn" onClick={handleNewNote} aria-label="New note" title="New note">
                                    <PencilSquare aria-hidden="true" />
                                </button>
                            )}
                        </div>
                    )}
                    <div className="nv2-search-wrap">{searchBox}</div>
                    {searchChips}
                    {searchStatus}
                    {isCompact && !searching && (
                        <div className="nv2-chips" role="group" aria-label="Show">
                            {NOTE_VIEWS.map((v) => (
                                <button
                                    key={v}
                                    type="button"
                                    className={`nv2-chip ${view === v ? "active" : ""}`}
                                    aria-pressed={view === v}
                                    onClick={() => selectView(v)}
                                >
                                    {v === "all" ? "All" : v === "shared" ? "Shared" : VIEWS[v].label}
                                    {counts[v] != null && counts[v] > 0 && <span className="nv2-chip-count">{counts[v]}</span>}
                                </button>
                            ))}
                            {colorDots("in-chips")}
                        </div>
                    )}
                    {/* wide: shown only while the rail is icons-only (CSS), where its label list isn't */}
                    {labelChips(isCompact ? "" : "in-pane")}
                    {listState.error && source.length > 0 && (
                        <div className="nv2-error" role="alert">
                            <span>{listState.error}</span>
                            <button type="button" className="nv2-btn" onClick={view === "archived" ? fetchArchived : view === "shared" ? fetchShared : fetchNotes}>
                                Retry
                            </button>
                        </div>
                    )}
                    <div className="nv2-list-body notesv2-list">{renderNotesList()}</div>
                </>
            )}
        </section>
    );

    const detailPane = (
        <section className="nv2-detail-pane notesv2-detail" aria-label={openMeta ? "Note" : "No note open"}>
            {openMeta ? (
                <NotesV2Detailed
                    key={openMeta.key}
                    note={openMeta}
                    compact={isCompact}
                    onBack={closeOpenNote}
                    now={now}
                    save={saveInfo[openMeta.key]}
                    onRetrySave={retrySave}
                    onEdit={(fields) => handleEdit(openMeta.key, fields)}
                    onLoaded={(fields) => handleLoaded(openMeta.key, fields)}
                    flushSave={flushSave}
                    onServerContent={({ title, content }) => {
                        lastSaved.current[openMeta.key] = { title, content, saved: true };
                        if (openMeta._id) {
                            updateNoteEverywhere(openMeta._id, { content, checklist: checklistProgress(content), updatedAt: new Date().toISOString() });
                        }
                    }}
                    allLabels={labelNames}
                    onLabels={(labels) => setNoteLabels(openMeta, labels)}
                    reminders={(openMeta._id && byNote[openMeta._id]) || []}
                    onRemind={() => openReminderSheet({ note: { _id: openMeta._id, title: openMeta.title } })}
                    onEditReminder={(r) => openReminderSheet({ reminder: r, note: { _id: openMeta._id, title: openMeta.title } })}
                    onTogglePin={() => togglePin(openMeta)}
                    onColor={(code) => setColor(openMeta, code)}
                    onArchive={() => archiveNote(findLoaded(openMeta._id) || openMeta)}
                    onUnarchive={() => unarchiveNote(findLoaded(openMeta._id) || openMeta)}
                    onDelete={() => setConfirmDelete(findLoaded(openMeta._id) || openMeta)}
                    onToast={showToast}
                    setLoading={setLoading}
                />
            ) : (
                !isCompact && (
                    <div className="nv2-empty nv2-detail-empty">
                        <div className="nv2-empty-art" aria-hidden="true">
                            <PencilSquare size={28} />
                        </div>
                        <h2>{notes.length ? "Pick a note" : "Your notes live here"}</h2>
                        <p>{notes.length ? "Choose a note on the left, or start a new one." : "Start your first note — it saves as you type."}</p>
                        <button type="button" className="nv2-btn primary" onClick={handleNewNote}>
                            <Plus size={20} aria-hidden="true" /> New note
                        </button>
                    </div>
                )
            )}
        </section>
    );

    const sheetNoteId = reminderSheet.note && reminderSheet.note._id;
    const confirmLinked = confirmDelete ? (byNote[confirmDelete._id] || []).length : 0;
    const knownPlaces = useMemo(() => recentPlaces(reminders, past.items), [reminders, past.items]);

    return (
        <div
            className={`notesv2-page nv2 ${isCompact ? `notesv2-compact notesv2-compact--${mobileView}` : "nv2-wide"}`}
            style={navHeight ? { "--notesv2-nav-h": `${navHeight}px` } : undefined}
        >
            {/* The floating chat button would sit on top of the note text on a phone; it stays on the list view. */}
            <ChatPage reload={fetchNotes} hideLauncher={isCompact && mobileView === "note"} />
            {/* Phones: pull down on the list to refresh (the header's refresh button is hidden there). */}
            <PullToRefresh
                disabled={!isCompact || mobileView === "note"}
                onRefresh={() => Promise.all([fetchNotes(), fetchShared(), fetchReminders()])}
            />

            <Header page="notes" fetchNotes={reloadAll} user={user} loading={busy > 0} />

            <div className="nv2-shell">
                {!isCompact && (
                    <nav className="nv2-rail" aria-label="Notes">
                        <button type="button" className="nv2-new-btn" onClick={handleNewNote}>
                            <PencilSquare aria-hidden="true" />
                            <span className="nv2-rail-label">New note</span>
                        </button>
                        <ul className="nv2-nav">
                            {Object.entries(VIEWS).map(([id, v]) => {
                                const Icon = v.icon;
                                const count = counts[id];
                                return (
                                    <li key={id}>
                                        <button
                                            type="button"
                                            className={`nv2-nav-item ${view === id ? "active" : ""}`}
                                            aria-current={view === id ? "page" : undefined}
                                            title={v.label}
                                            onClick={() => selectView(id)}
                                        >
                                            <Icon aria-hidden="true" className="nv2-nav-icon" />
                                            <span className="nv2-rail-label">{v.label}</span>
                                            {count != null && count > 0 && <span className="nv2-nav-count">{count}</span>}
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                        {allLabels.length > 0 && (
                            <div className="nv2-rail-section nv2-rail-labels">
                                <p className="nv2-rail-heading nv2-rail-label">Labels</p>
                                <ul className="nv2-nav" aria-label="Filter by label">
                                    {allLabels.map(({ label }) => {
                                        const active = labelApplies && sameLabel(labelFilter, label);
                                        const count = inView.filter((n) => hasLabel(n, label)).length;
                                        return (
                                            <li key={label.toLowerCase()}>
                                                <button
                                                    type="button"
                                                    className={`nv2-nav-item ${active ? "active" : ""}`}
                                                    aria-pressed={active}
                                                    title={label}
                                                    onClick={() => toggleLabelFilter(label)}
                                                >
                                                    <Tag aria-hidden="true" className="nv2-nav-icon" />
                                                    <span className="nv2-rail-label">{label}</span>
                                                    {noteView && count > 0 && <span className="nv2-nav-count">{count}</span>}
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        )}
                        {usedColors.length > 0 && noteView && (view === "all" || view === "pinned") && (
                            <div className="nv2-rail-section">
                                <p className="nv2-rail-heading nv2-rail-label">Colours</p>
                                {colorDots()}
                            </div>
                        )}
                    </nav>
                )}
                {showList && listPane}
                {showDetail && detailPane}
            </div>

            {isCompact && mobileView === "list" && (
                <button
                    type="button"
                    className="nv2-fab"
                    onClick={view === "reminders" ? () => openReminderSheet({}) : handleNewNote}
                    aria-label={view === "reminders" ? "New reminder" : "New note"}
                    title={view === "reminders" ? "New reminder" : "New note"}
                >
                    <Plus aria-hidden="true" />
                </button>
            )}

            <ReminderSheet
                open={reminderSheet.open}
                reminder={reminderSheet.reminder}
                note={reminderSheet.reminder ? null : reminderSheet.note}
                noteReminders={sheetNoteId ? byNote[sheetNoteId] || [] : []}
                recentPlaces={knownPlaces}
                onClose={() => setReminderSheet((s) => ({ ...s, open: false }))}
                onSubmit={submitReminder}
                onEditOther={(r) => setReminderSheet({ open: true, reminder: r, note: reminderSheet.note })}
                onDeleteOther={deleteReminder}
            />

            <ColorPopover
                anchorEl={colorTarget && colorTarget.el}
                onClose={() => setColorTarget(null)}
                value={colorTarget && colorTarget.note.color}
                onPick={(code) => colorTarget && setColor(colorTarget.note, code)}
            />

            <Sheet
                open={!!confirmDelete}
                onClose={() => setConfirmDelete(null)}
                busy={deleting}
                title="Delete this note?"
                footer={
                    <>
                        <button type="button" className="nv2-sheet-btn" onClick={() => setConfirmDelete(null)} disabled={deleting}>
                            Cancel
                        </button>
                        <button type="button" className="nv2-sheet-btn danger" onClick={() => deleteNote(confirmDelete)} disabled={deleting}>
                            {deleting ? "Deleting…" : "Delete"}
                        </button>
                    </>
                }
            >
                {confirmDelete && (
                    <p className="nv2-confirm-text">
                        “{noteTitle(confirmDelete)}” and its version history will be deleted for good
                        {confirmLinked ? `, along with its ${plural(confirmLinked, "reminder")}` : ""}. This can't be undone.
                    </p>
                )}
            </Sheet>

            <Snackbar
                key={toast && toast.id}
                open={!!toast}
                autoHideDuration={toast && toast.action ? 6000 : 3500}
                onClose={(e, reason) => {
                    if (reason !== "clickaway") setToast(null);
                }}
                anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
                className={`nv2-toast-wrap ${isCompact && mobileView === "list" ? "above-fab" : ""}`}
                ContentProps={{ className: `nv2-toast ${toast && toast.type === "error" ? "error" : ""}` }}
                message={toast && toast.message}
                action={
                    toast && toast.action ? (
                        <button
                            type="button"
                            className="nv2-toast-action"
                            onClick={() => {
                                const run = toast.action.run;
                                setToast(null);
                                run();
                            }}
                        >
                            {toast.action.label}
                        </button>
                    ) : null
                }
            />
        </div>
    );
};

export default NotesV2;
