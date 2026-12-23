import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import axios from "axios";
import SunEditor from "suneditor-react";
import sunEditorPlugins from "suneditor/src/plugins";
import "suneditor/dist/css/suneditor.min.css";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import {
    Archive,
    ArrowLeft,
    Bell,
    BellFill,
    BoxArrowUp,
    CheckLg,
    ClockHistory,
    ExclamationCircle,
    Palette,
    PeopleFill,
    PersonPlus,
    PinAngle,
    PinAngleFill,
    Robot,
    Stars,
    ThreeDotsVertical,
    Trash,
    Window,
    Bookmark,
} from "react-bootstrap-icons";
import GeminiLogo from "./GeminiLogo";
import ColorPopover from "./notesv2/ColorPopover";
import ShareSheet from "./notesv2/ShareSheet";
import HistorySheet from "./notesv2/HistorySheet";
import LabelEditor from "./notesv2/LabelEditor";
import checklistPlugin, { checklistEditorOptions } from "./notesv2/checklistPlugin";
import MobileFormatBar from "./notesv2/MobileFormatBar";
import useNoteScreen from "../hooks/useNoteScreen";
import useBackClose from "../hooks/useBackClose";
import ErrorBoundary from "./ErrorBoundary";
import TaskSheet from "./agents/TaskSheet";
import MemorySheet from "./agents/MemorySheet";
import { colorName, editedLabel, errorMessage, fullDate, isDefaultColor, noteLabels, plainText } from "./notesv2/noteUtils";
import { isPlace, reminderWhen } from "./notesv2/reminderUtils";
import { GeoAltFill } from "react-bootstrap-icons";

const editorOptions = {
    // Passing plugins replaces suneditor-react's default (all of SunEditor's), so list them all.
    plugins: { ...sunEditorPlugins, checklist: checklistPlugin },
    // Keeps the checklist class / data-checked when SunEditor cleans the HTML it saves.
    ...checklistEditorOptions,
    // On phones this toolbar is hidden and MobileFormatBar drives the same plugins, so every
    // plugin it needs has to be listed here.
    buttonList: [
        ["formatBlock", "bold", "underline", "italic", "strike", "fontSize"],
        ["fontColor", "hiliteColor"],
        ["align", "blockquote", "horizontalRule", "list", "checklist"],
        ["table", "link"],
    ],
    formats: ["p", "h1", "h2", "h3"],
    fontSize: [12, 13, 14, 16, 18, 20],
    // SunEditor's own sticky toolbar pins at top:0, under the fixed navbar; NotesV2.css makes
    // the toolbar stick below the navbar (phones) or at the top of the editor pane (desktop).
    stickyToolbar: -1,
    colorList: [
        [
            "#828282", "#FF5400", "#676464", "#F1F2F4",
            "#FF9B00", "#F00", "#fa6e30", "#000",
            "rgba(255, 153, 0, 0.1)", "#FF6600", "#0099FF",
            "#74CC6D", "#FF9900", "#CCCCCC",
        ],
    ],
    defaultStyle: "font-size: 17px;",
    placeholder: "Start writing…",
    resizingBar: false,
};

/** Grow a textarea with its text (the title wraps instead of scrolling sideways). */
const fitHeight = (el) => {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
};

const SaveStatus = ({ save, onRetry }) => {
    if (!save) return null;
    if (save.status === "pending" || save.status === "saving") {
        return (
            <span className="nv2-save saving" aria-live="polite">
                <span className="nv2-dot-pulse" aria-hidden="true" /> Saving…
            </span>
        );
    }
    if (save.status === "saved") {
        return (
            <span className="nv2-save saved" aria-live="polite">
                <CheckLg aria-hidden="true" /> {save.offline ? "Saved offline" : "Saved"}
            </span>
        );
    }
    if (save.status === "error") {
        return (
            <span className="nv2-save error" role="alert">
                <ExclamationCircle aria-hidden="true" /> {save.error || "Couldn't save"}
                <button type="button" className="nv2-link-btn" onClick={onRetry}>
                    Retry
                </button>
            </span>
        );
    }
    return null;
};

/**
 * The open note: title, actions, the note's reminders and the SunEditor. The page keys this
 * component by the opened note, so it mounts once per opening; it loads the full text itself
 * (the list API truncates content) and reports edits with onEdit({ title, content }) and label
 * changes with onLabels(labels) — the page owns saving.
 */
const NotesV2Detailed = ({
    note,
    compact,
    onBack,
    save,
    onRetrySave,
    onEdit,
    onLoaded,
    flushSave,
    onServerContent,
    allLabels = [],
    onLabels,
    reminders = [],
    onRemind,
    onEditReminder,
    onTogglePin,
    onColor,
    onArchive,
    onUnarchive,
    onDelete,
    onToast,
    setLoading,
    now,
}) => {
    const id = note._id;
    const readOnly = note.edit === false;
    const [loadState, setLoadState] = useState(id ? "loading" : "ready");
    const [loadError, setLoadError] = useState(null);
    const [initialContent, setInitialContent] = useState("");
    const [title, setTitle] = useState(note.title || "");
    const [owner, setOwner] = useState(null);
    const [aiLoading, setAiLoading] = useState(false);
    const [menuEl, setMenuEl] = useState(null);
    const [colorEl, setColorEl] = useState(null);
    const [shareOpen, setShareOpen] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [taskSheet, setTaskSheet] = useState({ open: false, preset: null });
    const [memorySheet, setMemorySheet] = useState({ open: false, preset: null });
    const [lastAgent, setLastAgent] = useState(null); // the agent that wrote the text as it was opened
    const selected = useRef(""); // text selected in the note when the menu was opened
    // The SunEditor instance, as state too: the phone formatting bar mounts once it exists.
    const [editorInst, setEditorInst] = useState(null);
    // Phones: the note is a screen of its own that ends at the keyboard; `typing.field` says what is
    // being typed in ("text", "field" for the title and labels, or null while just reading).
    const screenRef = useRef(null);
    const scrollRef = useRef(null);
    const typing = useNoteScreen(screenRef, scrollRef, compact);
    const [historySlot, setHistorySlot] = useState(null); // undo and redo go here, in the app bar
    useBackClose(!!menuEl, () => setMenuEl(null));

    const titleRef = useRef(note.title || "");
    const contentRef = useRef("");
    const instRef = useRef(null);
    const settingRef = useRef(false);
    const titleEl = useRef(null);
    const handlers = useRef({});

    const emit = () => onEdit({ title: titleRef.current, content: contentRef.current });
    const loadStateRef = useRef(loadState);
    loadStateRef.current = loadState;

    /**
     * SunEditor reports typing ~400ms late (its undo-stack delay), so text typed just before
     * leaving the note would be lost: read the editor itself whenever we're about to leave.
     */
    const syncFromEditor = () => {
        const inst = instRef.current;
        if (!inst || readOnly || loadStateRef.current !== "ready") return;
        try {
            const html = inst.getContents(true);
            if (html !== contentRef.current) {
                contentRef.current = html;
                handlers.current.emit();
            }
        } catch (e) {
            // editor already torn down
        }
    };

    // SunEditor binds its callbacks once, at creation: route them through a ref so they always
    // see the current props.
    handlers.current = {
        emit,
        change: (html) => {
            if (settingRef.current || readOnly) return;
            contentRef.current = html;
            emit();
        },
        load: () => {
            const inst = instRef.current;
            if (!inst) return;
            // Baseline = the editor's normalised HTML, so opening a note never counts as an edit.
            contentRef.current = inst.getContents(true);
            onLoaded({ title: titleRef.current, content: contentRef.current });
        },
    };

    const load = async () => {
        if (!id) return;
        setLoadState("loading");
        setLoadError(null);
        setLoading && setLoading(true);
        try {
            await flushSave(); // a save still on its way for this note must land before reading it back
            const { data } = await axios.get(`/api/notes/${id}/h0`, { withCredentials: true });
            const n = data.note || {};
            titleRef.current = n.title || "";
            contentRef.current = n.content || "";
            setTitle(n.title || "");
            setInitialContent(n.content || "");
            setOwner(data.user && data.user.email ? data.user : null);
            setLastAgent(n.lastAgent || null);
            setLoadState("ready");
        } catch (e) {
            setLoadError(errorMessage(e, "Couldn't open this note."));
            setLoadState("error");
        } finally {
            setLoading && setLoading(false);
        }
    };

    useEffect(() => {
        load();
        // mounts once per opened note (the page keys this component)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // A new note starts in its title. A layout effect, so the focus happens inside the tap that opened
    // the note: iPhones only raise the keyboard then.
    useLayoutEffect(() => {
        if (!id && titleEl.current) titleEl.current.focus({ preventScroll: compact });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useLayoutEffect(() => {
        fitHeight(titleEl.current);
    }, [title, loadState, compact]);

    useEffect(() => {
        const onResize = () => fitHeight(titleEl.current);
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);

    // Leaving the note (back, another note, another page) or the tab: hand over the last keystrokes.
    // A layout-effect cleanup runs before SunEditor (a child) destroys itself.
    const syncRef = useRef(syncFromEditor);
    syncRef.current = syncFromEditor;
    const flushRef = useRef(flushSave);
    flushRef.current = flushSave;
    useLayoutEffect(() => {
        const leave = () => {
            syncRef.current();
            flushRef.current(); // the tab may be frozen before the save's timer runs
        };
        const onVisibility = () => {
            if (document.visibilityState === "hidden") leave();
        };
        document.addEventListener("visibilitychange", onVisibility);
        window.addEventListener("pagehide", leave);
        return () => {
            document.removeEventListener("visibilitychange", onVisibility);
            window.removeEventListener("pagehide", leave);
            syncRef.current();
        };
    }, []);

    /** Put HTML into the editor. asEdit: it's the user's change (restore) and gets saved. */
    const replaceContent = (html, asEdit) => {
        const inst = instRef.current;
        if (!inst) return;
        settingRef.current = !asEdit;
        try {
            inst.setContents(html);
        } finally {
            settingRef.current = false;
        }
        contentRef.current = inst.getContents(true);
        if (asEdit) emit();
        else onLoaded({ title: titleRef.current, content: contentRef.current });
    };

    const generateAiSummary = async () => {
        if (!id || aiLoading) return;
        setAiLoading(true);
        try {
            syncFromEditor();
            await flushSave(); // summarise what's on screen, not the last autosave
            const { data } = await axios.get(`/api/notes/${id}/genai/summary`, { withCredentials: true });
            const fresh = await axios.get(`/api/notes/${id}/h0`, { withCredentials: true });
            const content = (fresh.data && fresh.data.note && fresh.data.note.content) || "";
            replaceContent(content, false);
            onServerContent({ title: titleRef.current, content });
            onToast({ message: (data && data.message) || "AI summary added to the top of the note" });
        } catch (e) {
            onToast({ message: errorMessage(e, "Couldn't generate a summary."), type: "error" });
        } finally {
            setAiLoading(false);
        }
    };

    const hasId = !!id;
    const owned = !readOnly;
    const editedBy = lastAgent && !save ? ` by ${lastAgent}` : ""; // once you type, it's yours again
    const metaTime = note.updatedAt ? `Edited ${editedLabel(note.updatedAt, now)}${editedBy}` : hasId ? "" : "New note";

    /** Before the menu takes the selection away. */
    const rememberSelection = () => {
        const sel = window.getSelection();
        const root = instRef.current && instRef.current.core && instRef.current.core.context.element.wysiwyg;
        selected.current = sel && root && root.contains(sel.anchorNode) ? sel.toString().trim() : "";
    };
    const giveToAgent = (preset) => {
        syncFromEditor();
        flushSave(); // the agent opens the saved note, so save what's on screen
        setTaskSheet({ open: true, preset: { ...preset, note: { _id: id, title: titleRef.current } } });
    };

    // Action definitions shared by the desktop bar and the phone overflow menu.
    const actions = {
        pin: {
            label: note.pinned ? "Unpin" : "Pin",
            icon: note.pinned ? <PinAngleFill aria-hidden="true" /> : <PinAngle aria-hidden="true" />,
            on: note.pinned,
            show: owned && !note.archived,
            run: () => onTogglePin(),
        },
        remind: {
            label: reminders.length ? `Reminders (${reminders.length})` : "Remind me",
            icon: reminders.length ? <BellFill aria-hidden="true" /> : <Bell aria-hidden="true" />,
            on: reminders.length > 0,
            show: true,
            run: () => onRemind(),
        },
        color: {
            label: `Colour: ${colorName(note.color)}`,
            icon: <Palette aria-hidden="true" />,
            show: owned,
            run: (el) => setColorEl(el),
        },
        share: { label: "Share", icon: <PersonPlus aria-hidden="true" />, show: owned, run: () => setShareOpen(true) },
        history: { label: "Version history", icon: <ClockHistory aria-hidden="true" />, show: true, run: () => setHistoryOpen(true) },
        ai: { label: "AI summary", icon: <Stars aria-hidden="true" />, show: owned, run: () => generateAiSummary() },
        agent: {
            label: "Give to an agent",
            icon: <Robot aria-hidden="true" />,
            show: owned,
            run: () => giveToAgent({ title: titleRef.current ? `Work on “${titleRef.current.slice(0, 150)}”` : "", details: selected.current }),
        },
        memory: {
            label: "Save to agent memory",
            icon: <Bookmark aria-hidden="true" />,
            show: owned,
            run: () => {
                syncFromEditor();
                setMemorySheet({ open: true, preset: { text: selected.current || [titleRef.current, plainText(contentRef.current)].filter(Boolean).join(": ") } });
            },
        },
        miniApp: {
            label: "Turn into a mini app",
            icon: <Window aria-hidden="true" />,
            show: owned,
            run: () =>
                giveToAgent({
                    title: `Make a mini app from “${(titleRef.current || "this note").slice(0, 150)}”`,
                    details: "Read the attached note, design a NoteIt mini app that tracks what it's about, and suggest it with propose_app.",
                }),
        },
        archive: note.archived
            ? { label: "Unarchive", icon: <BoxArrowUp aria-hidden="true" />, show: owned, run: () => onUnarchive() }
            : { label: "Archive", icon: <Archive aria-hidden="true" />, show: owned, run: () => onArchive() },
        del: { label: "Delete", icon: <Trash aria-hidden="true" />, show: owned, danger: true, run: () => onDelete() },
    };
    const disabled = !hasId || loadState !== "ready" || aiLoading;

    const iconButton = (key, extraClass = "") => {
        const a = actions[key];
        if (!a.show) return null;
        return (
            <button
                key={key}
                type="button"
                className={`nv2-icon-btn ${a.on ? "on" : ""} ${a.danger ? "danger" : ""} ${extraClass}`}
                aria-label={a.label}
                title={a.label}
                aria-pressed={key === "pin" ? !!a.on : undefined}
                disabled={disabled}
                onClick={(e) => a.run(e.currentTarget)}
            >
                {a.icon}
            </button>
        );
    };

    /**
     * Phones: a tap on the empty part of the note writes at its end, as in any notes app. (Left to
     * itself the browser puts the caret in the middle of the last line, above the finger.)
     */
    const writeAtEnd = (e) => {
        const inst = instRef.current;
        if (!compact || readOnly || loadState !== "ready" || !inst || !inst.core) return;
        const root = inst.core.context.element.wysiwyg;
        const last = root.lastElementChild;
        if (e.target !== e.currentTarget && e.target !== root) return;
        if (!last || inst.core.util.isComponent(last) || e.clientY <= last.getBoundingClientRect().bottom) return;
        inst.core.focusEdge(last);
    };
    const doneTyping = () => {
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    };

    const agentKeys = ["agent", "memory", "miniApp"];
    const menuKeys = (compact ? ["color", "share", "history", "ai", ...agentKeys, "archive", "del"] : agentKeys).filter((k) => actions[k].show);
    const menuButton = menuKeys.length > 0 && (
        <button
            key="more"
            type="button"
            className="nv2-icon-btn"
            aria-label="More actions"
            aria-haspopup="menu"
            title="More"
            disabled={disabled}
            onPointerDown={rememberSelection}
            onClick={(e) => setMenuEl(e.currentTarget)}
        >
            <ThreeDotsVertical aria-hidden="true" />
        </button>
    );

    return (
        <div
            ref={screenRef}
            className={`nv2-doc-wrap ${compact ? "nv2-screen" : ""} ${typing.field ? "is-typing" : ""} ${typing.keyboard ? "kb-up" : ""} ${isDefaultColor(note.color) ? "" : "colored"}`}
            style={isDefaultColor(note.color) ? undefined : { "--nv2-note": note.color }}
        >
            {compact ? (
                <div className="nv2-appbar">
                    <button type="button" className="nv2-icon-btn nv2-back" onClick={onBack} aria-label="Back to notes">
                        <ArrowLeft aria-hidden="true" />
                    </button>
                    <span className="nv2-appbar-status">{save && save.status !== "error" && <SaveStatus save={save} />}</span>
                    <span className="nv2-appbar-history" ref={setHistorySlot} />
                    {!typing.field && iconButton("pin")}
                    {!typing.field && iconButton("remind")}
                    {menuButton}
                    {typing.field && (
                        <button key="done" type="button" className="nv2-done" onClick={doneTyping}>
                            Done
                        </button>
                    )}
                </div>
            ) : (
                <div className="nv2-editor-bar">
                    <div className="nv2-editor-meta">
                        {metaTime && (
                            <span title={note.updatedAt ? fullDate(note.updatedAt) : undefined}>{metaTime}</span>
                        )}
                        <SaveStatus save={save} onRetry={onRetrySave} />
                    </div>
                    <div className="nv2-editor-actions" role="toolbar" aria-label="Note actions">
                        {iconButton("pin")}
                        {iconButton("remind")}
                        {iconButton("color")}
                        {iconButton("share")}
                        {iconButton("history")}
                        {actions.ai.show && (
                            <button type="button" className="nv2-ai-btn" onClick={generateAiSummary} disabled={disabled} title="Add an AI summary to the top of the note">
                                <Stars aria-hidden="true" /> {aiLoading ? "Summarising…" : "AI summary"}
                            </button>
                        )}
                        {iconButton("archive")}
                        {iconButton("del")}
                        {menuButton}
                    </div>
                </div>
            )}

            {/* Phones: a failed save stays in view, wherever the note is scrolled to. */}
            {compact && save && save.status === "error" && (
                <div className="nv2-save-strip">
                    <SaveStatus save={save} onRetry={onRetrySave} />
                </div>
            )}

            {/* The tap that writes at the end is a shortcut: the text itself takes focus and typing. */}
            {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
            <div className="nv2-doc" ref={scrollRef} onClick={writeAtEnd}>
                {compact && metaTime && (
                    <div className="nv2-editor-meta">
                        <span>{metaTime}</span>
                    </div>
                )}

                {readOnly && (
                    <div className="nv2-banner" role="note">
                        <PeopleFill aria-hidden="true" />
                        <span>
                            Shared with you{owner ? ` by ${owner.name || owner.email}` : ""} · read-only
                        </span>
                    </div>
                )}
                {note.archived && owned && (
                    <div className="nv2-banner" role="note">
                        <Archive aria-hidden="true" />
                        <span>This note is archived.</span>
                        <button type="button" className="nv2-link-btn" onClick={() => onUnarchive()} disabled={disabled}>
                            Unarchive
                        </button>
                    </div>
                )}

                <textarea
                    ref={titleEl}
                    className="nv2-title-input"
                    rows={1}
                    placeholder="Title"
                    aria-label="Title"
                    value={title}
                    readOnly={readOnly || loadState === "error"}
                    maxLength={300}
                    enterKeyHint="next"
                    autoCapitalize="sentences"
                    onChange={(e) => {
                        const value = e.target.value.replace(/\n/g, " ");
                        setTitle(value);
                        titleRef.current = value;
                        if (loadState === "ready" && !readOnly) emit();
                    }}
                    onKeyDown={(e) => {
                        // Enter moves on to the text instead of adding a line (or submitting anything).
                        if (e.key === "Enter") {
                            e.preventDefault();
                            const inst = instRef.current;
                            if (inst && inst.core) inst.core.focus();
                        }
                    }}
                />

                <LabelEditor
                    labels={noteLabels(note)}
                    suggestions={allLabels}
                    onChange={(labels) => onLabels(labels)}
                    readOnly={readOnly}
                    disabled={loadState === "error"}
                />

                {reminders.length > 0 && (
                    <div className="nv2-doc-chips">
                        {reminders.slice(0, 3).map((r) => (
                            <button key={r._id} type="button" className="nv2-bell-chip" onClick={() => onEditReminder(r)} title="Edit reminder">
                                {isPlace(r) ? <GeoAltFill aria-hidden="true" /> : <BellFill aria-hidden="true" />}
                                {reminderWhen(r, now)}
                            </button>
                        ))}
                        {reminders.length > 3 && (
                            <button type="button" className="nv2-bell-chip more" onClick={() => onRemind()}>
                                +{reminders.length - 3} more
                            </button>
                        )}
                    </div>
                )}

                <div className="nv2-editor-area">
                    <GeminiLogo aiLoading={aiLoading} />
                    {loadState === "loading" && (
                        <div className="nv2-doc-skeleton" aria-label="Loading note">
                            <span className="nv2-skel bar" />
                            <span className="nv2-skel line" style={{ width: "92%" }} />
                            <span className="nv2-skel line" style={{ width: "84%" }} />
                            <span className="nv2-skel line" style={{ width: "60%" }} />
                        </div>
                    )}
                    {loadState === "error" && (
                        <div className="nv2-error" role="alert">
                            <span>{loadError}</span>
                            <button type="button" className="nv2-btn" onClick={load}>
                                Retry
                            </button>
                        </div>
                    )}
                    {loadState === "ready" && (
                        <div className={`notesv2-editor nv2-editor ${readOnly ? "read-only" : ""}`}>
                            <SunEditor
                                defaultValue={initialContent}
                                height="auto"
                                setOptions={editorOptions}
                                readOnly={readOnly}
                                hideToolbar={readOnly}
                                getSunEditorInstance={(inst) => {
                                    instRef.current = inst;
                                    setEditorInst(inst);
                                }}
                                onLoad={() => handlers.current.load()}
                                onChange={(html) => handlers.current.change(html)}
                            />
                        </div>
                    )}
                </div>

            </div>

            {/* Phones: the formatting bar, on the keyboard while the text is being typed in. A browser it
                can't run in loses the bar, never the note. */}
            {compact && !readOnly && loadState === "ready" && editorInst && (
                <ErrorBoundary fallback={null}>
                    <MobileFormatBar editor={editorInst} disabled={aiLoading} visible={typing.field === "text"} historySlot={historySlot} />
                </ErrorBoundary>
            )}

            <Menu
                anchorEl={menuEl}
                open={!!menuEl}
                onClose={() => setMenuEl(null)}
                PaperProps={{ className: "nv2-menu" }}
                anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
                transformOrigin={{ vertical: "top", horizontal: "right" }}
            >
                {menuKeys.map((k) => (
                    <MenuItem
                        key={k}
                        className={actions[k].danger ? "nv2-menu-danger" : ""}
                        onClick={() => {
                            const anchor = menuEl;
                            setMenuEl(null);
                            actions[k].run(anchor);
                        }}
                    >
                        <span className="nv2-menu-icon">{actions[k].icon}</span>
                        {actions[k].label}
                    </MenuItem>
                ))}
            </Menu>

            <ColorPopover anchorEl={colorEl} onClose={() => setColorEl(null)} value={note.color} onPick={(code) => onColor(code)} />
            <TaskSheet
                open={taskSheet.open}
                preset={taskSheet.preset}
                onClose={() => setTaskSheet((s) => ({ ...s, open: false }))}
                onSaved={() => {
                    setTaskSheet((s) => ({ ...s, open: false }));
                    onToast({ message: "Added to the Agent Desk" });
                }}
            />
            <MemorySheet
                open={memorySheet.open}
                preset={memorySheet.preset}
                onClose={() => setMemorySheet((s) => ({ ...s, open: false }))}
                onSaved={() => {
                    setMemorySheet((s) => ({ ...s, open: false }));
                    onToast({ message: "Saved. Your agents can recall it now." });
                }}
            />
            {hasId && <ShareSheet open={shareOpen} onClose={() => setShareOpen(false)} note={{ _id: id, title: title || note.title }} onToast={onToast} />}
            {hasId && (
                <HistorySheet
                    open={historyOpen}
                    onClose={() => setHistoryOpen(false)}
                    noteId={id}
                    readOnly={readOnly}
                    currentContent={contentRef.current}
                    onRestore={(html) => {
                        replaceContent(html, true);
                        onToast({ message: "Version restored" });
                    }}
                />
            )}
        </div>
    );
};

export default NotesV2Detailed;
