import React, { useCallback, useEffect, useRef, useState } from "react";
import { useHistory } from "react-router-dom";
import Header from "../components/Header";
import Notification from "../components/Notification";
import axios from "axios";
import { Grid, Paper, useMediaQuery, useTheme } from "@mui/material";
import { Button } from "react-bootstrap";
import NotesV2LeftCard from "../components/NotesV2LeftCard";
import NotesV2Detailed from "../components/NotesV2Detailed";
import ChatPage from "./NoteItChat";
import "./NotesV2.css";

// On phones the open note gets its own history entry, so the system/browser back
// button returns to the list instead of leaving the page.
const NOTE_HASH = "#note";

const NotesV2 = () => {
    const history = useHistory();
    const [notes, setNotes] = useState([]);
    const [user, setUser] = useState({});
    const [loading, setLoading] = useState(false);
    const [alert, setAlert] = useState({ open: false, type: "", message: "" });
    const [selectedNote, setSelectedNote] = useState({ _id: null, title: "", content: "" });
    const [originalNote, setOriginalNote] = useState(null);
    const [searchTerm, setSearchTerm] = useState("");
    const [filteredNoteIds, setFilteredNoteIds] = useState(null); // null = show all

    const theme = useTheme();
    // Below md (900px) the two panes would only stack, so show the list OR the open note.
    const isCompact = useMediaQuery(theme.breakpoints.down("md"), { noSsr: true });
    // Touch screens can't hover, so card actions are shown inline there.
    const noHover = useMediaQuery("(hover: none)", { noSsr: true });
    const [mobileView, setMobileView] = useState("list"); // "list" | "note" (compact only)
    const showList = !isCompact || mobileView === "list";
    const showDetail = !isCompact || mobileView === "note";
    const listScrollY = useRef(0);
    const [navHeight, setNavHeight] = useState(0);

    const editorRef = useRef();

    const openDetail = () => {
        if (!isCompact) return;
        listScrollY.current = window.scrollY;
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
        return history.listen((location) => {
            if (location.hash !== NOTE_HASH) setMobileView("list");
        });
    }, [history]);

    useEffect(() => {
        if (!isCompact) return;
        // Open a note at its top; going back returns to where the list was.
        window.scrollTo({ top: mobileView === "note" ? 0 : listScrollY.current, left: 0, behavior: "instant" });
    }, [mobileView, isCompact]);

    useEffect(() => {
        // The editor toolbar sticks just below the fixed navbar.
        const measure = () => {
            const nav = document.querySelector(".navbar.fixed-top");
            setNavHeight(nav ? nav.offsetHeight : 0);
        };
        measure();
        window.addEventListener("resize", measure);
        return () => window.removeEventListener("resize", measure);
    }, []);

    const fetchUser = async () => {
        try {
            const config = { withCredentials: true };
            const { data } = await axios.get("/api/users/info", config);
            setUser(data);
        } catch (e) {
            setAlert({
                open: true,
                type: "warning",
                message: e.response ? e.response.data.message : e.message,
            });
            history.push("/");
        }
    };

    const fetchNotes = async () => {
        setLoading(true);
        try {
            const config = { withCredentials: true };
            const { data } = await axios.get("/api/notes", config);
            console.log(data.modifiedNotes);
            setNotes(data.modifiedNotes);
        } catch (e) {
            localStorage.clear();
            history.push("/");
        } finally {
            setLoading(false);
        }
    };

    const handleNewNote = () => {
        setSelectedNote({ _id: null, title: "", content: "" });
        setOriginalNote(null);
        openDetail();
    };

    const handleNoteClick = (note) => {
        setSelectedNote(note);
        setOriginalNote(note);
        openDetail();
    };

    const handleSave = async (noteToSave) => {
        if (!noteToSave || !noteToSave.title || !noteToSave.content) return;
        if (!noteToSave._id && (noteToSave.title === "" || noteToSave.content === "")) return;

        setLoading(true);
        try {
            const config = { withCredentials: true };
            const payload = {
                title: noteToSave.title,
                content: noteToSave.content,
            };

            let updatedNote;
            if (noteToSave._id) {
                await axios.put(`/api/notes/${noteToSave._id}`, payload, config);
                updatedNote = { ...noteToSave, ...payload };
            } else {
                const { data } = await axios.post(`/api/notes/create`, payload, config);
                updatedNote = data;
                await fetchNotes();
            }
            console.log(updatedNote);
            console.log(notes);
            // setNotes((prevNotes) => ({
            //     ...prevNotes,
            //     [updatedNote._id]: updatedNote,
            // }));

            // The save is debounced: if another note was opened meanwhile (e.g. back to the
            // list and a different note on a phone), don't jump back to this one.
            const isStillOpen = (prev) => !prev || (noteToSave._id ? prev._id === noteToSave._id : !prev._id);
            setSelectedNote((prev) => (isStillOpen(prev) ? updatedNote : prev));
            setOriginalNote((prev) => (isStillOpen(prev) ? updatedNote : prev));
        } catch (err) {
            console.error(err);
        } finally {
            setLoading(false);
        }
    };

    function debounce(fn, delay) {
        let timer;
        return function (...args) {
            clearTimeout(timer);
            timer = setTimeout(() => fn(...args), delay);
        };
    }

    const debouncedSave = useRef(debounce(handleSave, 1000)).current;

    const changeEditor = (text) => {
        setSelectedNote((prev) => {
            if (!prev || prev.content === text) return prev;
            const updated = { ...prev, content: text };

            if (updated._id) {
                if (text !== originalNote?.content) {
                    debouncedSave(updated);
                    setNotes((prevNotes) =>
                        prevNotes.map((note) =>
                            note._id === updated._id ? { ...note, content: text } : note
                        )
                    );
                }
            } else {
                debouncedSave(updated);
            }

            return updated;
        });
    };


    const changeTitle = (text) => {
        setSelectedNote((prev) => {
            if (!prev || prev.title === text) return prev;
            const updated = { ...prev, title: text };

            if (updated._id) {
                if (text !== originalNote?.title) {
                    debouncedSave(updated);
                    setNotes((prevNotes) =>
                        prevNotes.map((note) =>
                            note._id === updated._id ? { ...note, title: text } : note
                        )
                    );
                }
            } else {
                debouncedSave(updated);
            }

            return updated;
        });
    };

    const handleSearch = (term) => {
        if (!term || notes.length === 0) {
            setFilteredNoteIds(null);
            return;
        }

        const lowerTerm = term.toLowerCase();
        const matchedIds = notes
            .filter(n =>
                n.title.toLowerCase().includes(lowerTerm) ||
                n.content.toLowerCase().includes(lowerTerm)
            )
            .map(n => n._id);

        setFilteredNoteIds(matchedIds);
    };




    useEffect(() => {
        fetchUser();
        fetchNotes();
    }, []);


    return (
        <div
            className={`notesv2-page${isCompact ? ` notesv2-compact notesv2-compact--${mobileView}` : ""}`}
            style={navHeight ? { "--notesv2-nav-h": `${navHeight}px` } : undefined}
        >
            {/* The floating chat button would sit on top of the note text on a phone; it stays on the list view. */}
            <ChatPage reload={fetchNotes} hideLauncher={isCompact && mobileView === "note"} />

            <Header page="notes" fetchNotes={fetchNotes} user={user} loading={loading} />
            <Notification alert={alert} setAlert={setAlert} />

            <Grid container spacing={2} style={{ padding: 10 }}>
                {showList && (
                    <Grid item xs={12} md={4}>
                        <Paper
                            className="notesv2-list"
                            style={{
                                padding: 1,
                                height: isCompact ? "auto" : "80vh",
                                overflowY: isCompact ? "visible" : "auto",
                                backgroundColor: "#1e1e1e",
                                color: "#e8eaed"
                            }}
                        >
                            <div className="d-flex justify-content-between align-items-center mb-2">
                                <h5>Your Notes</h5>
                                <Button className="notesv2-new-btn" variant="primary" size="sm" onClick={handleNewNote}>
                                    + New
                                </Button>
                            </div>
                            <input
                                type="text"
                                className="form-control mb-3 notesv2-search"
                                placeholder="Search notes..."
                                aria-label="Search notes"
                                onChange={(e) => handleSearch(e.target.value)}
                                style={{ backgroundColor: "#2b2b2b", color: "#e8eaed", border: "none" }}
                            />


                            <p>PINNED</p>
                            {notes
                                .filter((v) => v.pinned && v.view && (!filteredNoteIds || filteredNoteIds.includes(v._id)))
                                .map((note) => (
                                <NotesV2LeftCard
                                    key={note._id}
                                    note={note}
                                    selectedNote={selectedNote}
                                    handleNoteClick={handleNoteClick}
                                    fetchNotes={fetchNotes}
                                    setLoading={setLoading}
                                    setNotes={setNotes}
                                    inlineActions={isCompact || noHover}
                                />
                            ))}

                            <p>OTHERS</p>
                            {notes
                                .filter((v) => !v.pinned && v.view && (!filteredNoteIds || filteredNoteIds.includes(v._id)))
                                .map((note) => (
                                <NotesV2LeftCard
                                    key={note._id}
                                    note={note}
                                    selectedNote={selectedNote}
                                    handleNoteClick={handleNoteClick}
                                    fetchNotes={fetchNotes}
                                    setLoading={setLoading}
                                    setNotes={setNotes}
                                    inlineActions={isCompact || noHover}
                                />
                            ))}
                        </Paper>
                    </Grid>
                )}

                {showDetail && (
                    <Grid item xs={12} md={8}>
                        <Paper
                            className="notesv2-detail"
                            style={{
                                padding: isCompact ? "12px 10px" : 16,
                                height: isCompact ? "auto" : "80vh",
                                backgroundColor: "#1e1e1e",
                                color: "#e8eaed",
                                display: "flex",
                                flexDirection: "column",
                            }}
                        >
                            {selectedNote && (
                                <NotesV2Detailed
                                    key={selectedNote._id || "new"}
                                    id={selectedNote._id || null}
                                    changeEditor={changeEditor}
                                    changeTitle={changeTitle}
                                    editorRef={editorRef}
                                    setLoading={setLoading}
                                    compact={isCompact}
                                    onBack={closeDetail}
                                />
                            )}

                        </Paper>
                    </Grid>
                )}
            </Grid>
        </div>
    );
};

export default NotesV2;