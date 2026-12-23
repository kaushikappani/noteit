const express = require("express");
const mongoose = require("mongoose");
const { Note, User, NoteHistory, NoteAccess, Remainder } = require("../config/models");
const { cancelReminder } = require("../functions/remainderJobs");
const asyncHandler = require("express-async-handler");
const jwt = require("jsonwebtoken");
const { protect, stockProtect } = require("../middleware/protect");
const { agentName } = require("../middleware/agent");
const client = require("../middleware/redis");
const util = require('util');
const {
    GoogleGenerativeAI,
} = require("@google/generative-ai");

const RedisCacheUtil  =  require('node-cache-util');
const cheerio = require("cheerio");
const { generateAiSummary } = require("../functions/generateAiSummary");
const { queryWords, wordRegex, rankNotes, escapeRegex, MAX_QUERY } = require("../functions/noteSearch");

const redisUrl = process.env.REDIS_URL;
const ttl = 600;
const keyFunction = (req) => `cache:${req.user._id}:${req.originalUrl}`;
const redisCacheUtil = new RedisCacheUtil(redisUrl, ttl, keyFunction);
const router = express.Router();

/**
 * Drop the cached note lists after a change. Both lists, because a note moves
 * between them (archive / unarchive) and either can contain a deleted note —
 * clearing only /api/notes left archived and deleted notes showing for up to
 * the cache's 10 minutes.
 */
const invalidateNoteLists = async (userId) => {
    await Promise.all([
        redisCacheUtil.remove(`cache:${userId}:/api/notes`),
        redisCacheUtil.remove(`cache:${userId}:/api/notes/archived`),
    ]);
};

const MAX_LABELS = 10;
const MAX_LABEL_LENGTH = 30;

/**
 * Clean a labels payload: trimmed, inner whitespace collapsed, at most 30 characters each and
 * 10 per note, empties dropped, and duplicates removed ignoring case (the first spelling wins).
 * A comma-separated string is accepted too, for simple clients. Returns null for anything else
 * (the routes answer 400).
 */
const normalizeLabels = (input) => {
    const list = typeof input === "string" ? input.split(",") : input;
    if (!Array.isArray(list)) return null;
    const seen = new Set();
    const labels = [];
    for (const raw of list) {
        if (typeof raw !== "string") continue;
        const label = raw.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL_LENGTH).trim();
        const key = label.toLowerCase();
        if (!label || seen.has(key)) continue;
        seen.add(key);
        labels.push(label);
        if (labels.length === MAX_LABELS) break;
    }
    return labels;
};

const sameLabels = (a = [], b = []) => a.length === b.length && a.every((label, i) => label === b[i]);

/**
 * Checklist progress of note HTML — { done, total } over the items of the checklists Notes v2
 * writes (<ul class="nv2-checklist"><li data-checked="true|false">). Counted here because the
 * list endpoint only sends the first 150 characters of the content. undefined (so the key is
 * left out of the JSON) when the note has no checklist.
 */
const checklistProgress = (html) => {
    if (!html || html.indexOf("nv2-checklist") === -1) return undefined;
    try {
        const $ = cheerio.load(html, null, false);
        const items = $("ul.nv2-checklist > li");
        if (!items.length) return undefined;
        return { done: items.filter('[data-checked="true"]').length, total: items.length };
    } catch (e) {
        return undefined;
    }
};

router.route("/").get(
    protect,redisCacheUtil.cache(),
    asyncHandler(async (req, res) => {
        try {
            // Fetch notes from the database
            // if (req.user.email === "kaushikappani@gmail.com") {
            //     await Promise.all([giftNifty(), getGlobalIndices()]);
            // }
            const notes = await Note.find({
                user: req.user._id,
                archived: false,
            }).sort({ createdAt: -1 });

            // Modify notes by adding view and edit properties
            const modifiedNotes = notes.map(note => ({
                ...note.toObject(),
                content: note.content.substring(0, 150),
                checklist: checklistProgress(note.content),
                view: true,
                edit: true,
                user : ""
            }));


            const user = {
                email: req.user.email,
                name: req.user.name,
            };

            // Send the response
            res.json({ modifiedNotes, user });
        } catch (err) {
            console.error(err);
            res.clearCookie("token");
            res.status(500).json({ message: "Internal Server Error" });
        }
    })
);
router.route("/archived").get(
    protect, redisCacheUtil.cache(),
    asyncHandler(async (req, res) => {
        const notes = await Note.find({ user: req.user._id, archived: true }).sort({
            updatedAt: -1,
        }).select("-user");
        user = req.user;
        user._id = null;
        const modifiedNotes = notes.map((note) => ({
            ...note.toObject(),
            checklist: checklistProgress(note.content),
            view: true,
            edit: true,
        }));
        res.json({ notes: modifiedNotes, user });
    })
);

router.route("/create").post(
    protect,
    asyncHandler(async (req, res) => {
        const { title, content, category } = req.body;
        const labels = req.body.labels == null ? [] : normalizeLabels(req.body.labels);
        if (!content || !title) {
            res.status(400);
            throw new Error("Please fill all the required feilds");
        } else if (labels === null) {
            res.status(400);
            throw new Error("Labels must be a list of text");
        } else {
            if (req.user.verified === true) {
                const note = new Note({ user: req.user._id, title, category, content, labels, lastAgent: agentName(req) });
                const createdNote = await note.save();
                createdNote.user = null;
                await invalidateNoteLists(req.user._id);
                res.status(201).json(createdNote);
            } else {
                res.status(400);
                throw new Error("Please verify your account");
            }
        }
    })
);

router.route("/:id/:history").get(
    protect,
    asyncHandler(async (req, res) => {
        // const getAsync = util.promisify(client.get).bind(client);

        // let note = null;

        // note = await getAsync(`note:${req.params.id}`);
        // if (note !== null) {
        //     console.log("from cache");
        //     note = JSON.parse(note);
        //     delete note.color;
        //     delete note.archived;
        //     delete note.pinned;
        //     client.del(`note:${req.params.id}`); 
        // }
  
        // if (note === null) {
            note = await Note.findById(req.params.id)
                .select("-color")
                .select("-archived")
                .select("-pinned");
            note = note.toObject();
        // }

     
        // const owner = await User.findById(note.user).select("name email -_id");
        const noteUserId = note.user.toString();
        const requestUserId = req.user._id.toString();
        let user = {};
        if (noteUserId !== requestUserId) {
            
            const noteAccess = await NoteAccess.findOne({ note: note._id, user: req.user._id, isActive: true });
            if (noteAccess == null) {
                res.status(401);
                throw new Error("Oops! No Access to View");
            }
            const owner = await User.findById(note.user);
            user = { name: owner.name, email: owner.email };
        }
        let noteHistory = null;


        switch (req.params.history) {
            case "h0":
                break;
            case "h1":
                noteHistory = await NoteHistory.findOne({ note: note._id });
                note.content = noteHistory != null ? noteHistory.h1 : note.content;
                break;
            case "h2":
                noteHistory = await NoteHistory.findOne({ note: note._id });
                note.content = noteHistory != null ? noteHistory.h2 : note.content;
                break;
            case "h3":
                noteHistory = await NoteHistory.findOne({ note: note._id });
                note.content = noteHistory != null ? noteHistory.h3 : note.content;
                break;
        }
        const edit = note.user.toString() === req.user._id.toString();
        const modifiedNote = { ...note, view: true, edit ,user:null};


        if (note) {
            res.json({ note: modifiedNote, user: user });
        } else {
            res.status(400).json({ message: "Note not found" });
        }
    })
);

router.route("/share/:id/:userEmail").post(protect, asyncHandler(async (req, res) => {
    const note = await Note.findById(req.params.id);
    const user = await User.findOne({ email: req.params.userEmail })

    if (!user) {
        res.status(404);
        throw new Error("Oops! User Not Found");
    }


    if (note.user.toString() !== req.user._id.toString()) {
        res.status(401);
        throw new Error("Oops! You cannot share others notes");
    }

    const noteAccess = await NoteAccess.findOne({ note: note._id, user: user._id, isActive: true })

    if (noteAccess) {
        res.status(401);
        throw new Error("Access Already Given");
    }
    if (note) {
        const newNoteAccess = new NoteAccess({ note: req.params.id, user: user._id, isActive: true })
        await newNoteAccess.save();
        res.status(200).json({ message: "Access given to " + req.params.userEmail })
    } else {
        res.status(404);
        throw new Error("Note! User Not Found");
    }
}))

router.route("/shared").get(protect, asyncHandler(async (req, res) => {
    const noteAccess = await NoteAccess.find({ user: req.user._id, isActive: true });
    const notes = [];

    for (const access of noteAccess) {
        const note = await Note.findById(access.note).select("-user");
        if (note != null) {
            notes.push(note);
        }

    }

    const modifiedNotes = notes.map((note) => ({
        ...note.toObject(),
        checklist: checklistProgress(note.content),
        view: true,
        edit: false,
    }));

    res.json({ notes: modifiedNotes });
}))

/**
 * GET /api/notes/search?q=&scope=&label=&color=&pinned=&from=&to=&limit=
 * Full-text search over the user's notes — their own (active and archived) and the ones shared
 * with them — ranked, each with a snippet around the first match (functions/noteSearch.js).
 *   q        words, all of which must appear in the title, the text or the labels
 *   scope    all (default) | notes (own, not archived) | archived | shared
 *   label    only notes carrying this label (case-insensitive)
 *   color    only notes of this colour (as stored, e.g. #5c2b29)
 *   pinned   1 → pinned notes only
 *   from/to  ISO dates: edited within this range (`to` exclusive)
 *   limit    1–50 (default 30)
 * Without q the filters alone pick notes, newest first. Not cached: results change with every edit.
 */
const SEARCH_SCOPES = ["all", "notes", "archived", "shared"];
const SEARCH_CANDIDATES = 400;
const COLOR_RE = /^#[0-9a-f]{3,8}$/i;
// undefined = not given, null = not a date
const parseIsoDate = (v) => {
    if (v === undefined || v === null || v === "") return undefined;
    const d = new Date(String(v));
    return Number.isNaN(d.getTime()) ? null : d;
};

router.route("/search").get(
    protect,
    asyncHandler(async (req, res) => {
        const q = typeof req.query.q === "string" ? req.query.q.slice(0, MAX_QUERY) : "";
        const words = queryWords(q);
        const scope = SEARCH_SCOPES.includes(req.query.scope) ? req.query.scope : "all";
        const label = typeof req.query.label === "string" ? req.query.label.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL_LENGTH) : "";
        const color = typeof req.query.color === "string" && COLOR_RE.test(req.query.color) ? req.query.color : "";
        const pinned = req.query.pinned === "1" || req.query.pinned === "true";
        const from = parseIsoDate(req.query.from);
        const to = parseIsoDate(req.query.to);
        if (from === null || to === null) {
            res.status(400);
            throw new Error("from and to must be dates");
        }
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 30));
        const uid = req.user._id;

        const owners = [];
        if (scope !== "shared") {
            const own = { user: uid };
            if (scope === "notes") own.archived = false;
            if (scope === "archived") own.archived = true;
            owners.push(own);
        }
        if (scope === "all" || scope === "shared") {
            const access = await NoteAccess.find({ user: uid, isActive: true }).select("note").lean();
            if (access.length) owners.push({ _id: { $in: access.map((a) => a.note) } });
        }
        if (!owners.length) {
            res.json({ results: [], total: 0, words });
            return;
        }

        const and = [{ $or: owners }];
        if (label) and.push({ labels: { $regex: `^${escapeRegex(label)}$`, $options: "i" } });
        if (color) and.push({ color: { $regex: `^${escapeRegex(color)}$`, $options: "i" } });
        if (pinned) and.push({ pinned: true });
        if (from || to) and.push({ updatedAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) } });
        // Broad prefilter: every word somewhere in the note. The exact match (text only, no
        // tags) and the ranking happen in rankNotes.
        for (const w of words) {
            const rx = wordRegex(w);
            and.push({ $or: [{ title: rx }, { content: rx }, { labels: rx }] });
        }

        const candidates = await Note.find({ $and: and })
            .sort({ updatedAt: -1 })
            .limit(words.length ? SEARCH_CANDIDATES : limit)
            .select("title content category labels color pinned archived user createdAt updatedAt")
            .lean();
        res.json({ ...rankNotes(candidates, words, { limit, ownerId: uid }), words });
    })
);

router.route("/:id").put(
    protect,
    asyncHandler(async (req, res) => {
        const { title, content, category, color, pinned, archived } = req.body;
        const note = mongoose.Types.ObjectId.isValid(req.params.id) ? await Note.findById(req.params.id) : null;

        if (note) {
            if (note.user.toString() !== req.user._id.toString()) {
                res.status(401);
                throw new Error("You cannot edit other notes");
            }
            // Labels are optional: left out (or null), they stay as they are; [] removes them all.
            const labels = req.body.labels == null ? undefined : normalizeLabels(req.body.labels);
            if (labels === null) {
                res.status(400);
                throw new Error("Labels must be a list of text");
            }
            const labelsChanged = labels !== undefined && !sameLabels(note.labels, labels);
            // A labels change sent along with unchanged text is still a change. It never makes a
            // history version: only a real content change below does.
            if (note.content === content && note.title === title && note.category == category && !labelsChanged) {
                res.status(304);
                throw new Error("No Changes in note");
            } else if (content !== undefined && content !== null && note.content != content) {
                // Only a real content change is a version. Pin / colour / archive
                // send no content, and used to push the current text into history,
                // pushing genuine older versions out of the three slots.
                const noteHistory = await NoteHistory.findOne({ note: note.id });
                if (noteHistory == null) {
                    await new NoteHistory({ note: note.id, h1: note.content, h2: "", h3: "" }).save();
                } else {
                    noteHistory.h3 = noteHistory.h2;
                    noteHistory.h2 = noteHistory.h1;
                    noteHistory.h1 = note.content;
                    await noteHistory.save();
                }
            }
            // Whoever last changed the words; a pin or a colour doesn't count.
            if ((title && title !== note.title) || (content && content !== note.content)) note.lastAgent = agentName(req);
            note.title = title || note.title;
            note.content = content || note.content;
            note.category = category || note.category;
            if (labelsChanged) note.labels = labels;
            if (archived) {
                note.archived = !note.archived;
            }
            if (pinned) {
                note.pinned = !note.pinned;
            }
            if (color && color === note.color) {
                note.color = "#202124";
            } else {
                note.color = color || note.color;
            }

            const updatedNote = await note.save();
            await invalidateNoteLists(req.user._id);

            updatedNote.user = null;
            res.json(updatedNote);
        } else {
            res.status(401);
            throw new Error("Note not found");
        }
    })
);

router.route("/:id").delete(
    protect,
    asyncHandler(async (req, res) => {
        const note = mongoose.Types.ObjectId.isValid(req.params.id) ? await Note.findById(req.params.id) : null;
        if (!note) {
            res.status(401);
            throw new Error("Note not found");
        }
        // Ownership first. This used to delete the note's sharing records before
        // checking, so anyone a note was shared with could strip its sharing.
        if (note.user.toString() !== req.user._id.toString()) {
            res.status(401);
            throw new Error("You cannot edit other notes");
        }

        await NoteAccess.deleteMany({ note: note._id });
        await NoteHistory.deleteMany({ note: note._id });

        // Reminders about this note: the owner's go with it; anyone else's (on a
        // note that was shared with them) stay, just no longer linked.
        const linked = await Remainder.find({ note: note._id }).select("_id user");
        for (const reminder of linked) {
            if (String(reminder.user) === String(req.user._id)) {
                cancelReminder(reminder._id);
                await Remainder.deleteOne({ _id: reminder._id });
            } else {
                await Remainder.updateOne({ _id: reminder._id }, { note: null });
            }
        }

        await note.deleteOne();
        await invalidateNoteLists(req.user._id);
        res.json({ message: "Note removed" });
    })
);

router.route("/:id/genai/summary").get(stockProtect,asyncHandler(async (req, res) => {
        console.log("triggered");
        const note = await Note.findById(req.params.id);
        const apiKey = process.env.GEMINI_API_KEY;
        const genAI = new GoogleGenerativeAI(apiKey);
        await redisCacheUtil.remove(`cache:${req.user._id}:/api/notes`)
        const model = genAI.getGenerativeModel({
            model: "gemini-2.5-flash",
            systemInstruction: "You are a summary button in a notes app you should generate detailed summary output ONLY on HTML",
        });

        const generationConfig = {
            temperature: 0.9,
            topP: 0.9,
            topK: 64,
            maxOutputTokens: 5000,
            responseMimeType: "text/plain",
        };

        async function run() {
            const chatSession = model.startChat({
                generationConfig,
                // safetySettings: Adjust safety settings
                // See https://ai.google.dev/gemini-api/docs/safety-settings
                history: [
                ],
            });

            const result = await chatSession.sendMessage(note.content);

            let content = " <br>======= AI Generated =======​  <br>" + result.response.text().replace('```html', "").replace('```', "") + "  <br> ======= AI Generated =======  <br>​"+ note.content
            note.content = content;
            await note.save();
        }
        await run();

        res.status(200).json({ message: "AI Summary Generated"});
    })
);


module.exports = router;



