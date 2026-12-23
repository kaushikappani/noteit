/**
 * /api/agent — what the user and their connected AI agents share.
 *
 *   rules      GET /rules                        everyone          PUT /rules { rules: [{ text, on }] }   user only
 *   memory     GET /memories?q=&project=         everyone          POST, PUT /:id, DELETE /:id            everyone
 *   desk       GET /desk                         the page and the Home card
 *   tasks      GET /tasks?status=, GET /tasks/:id, POST /tasks     everyone (start: true = an agent claims it too)
 *              POST /tasks/:id/claim | progress | finish           agents, and only the one that claimed it
 *              PUT /tasks/:id, DELETE, POST /:id/requeue | cancel  user only
 *   questions  POST /questions, GET /questions/:id                 agents
 *              POST /questions/:id/answer { option | text }        user only
 *   activity   GET /activity                     everyone          POST /activity                         MCP server
 *
 * "User only" is browserOnly: a request from an agent's session is refused there, so an agent can
 * neither rewrite the rules nor answer its own question. What an agent may do on the open routes
 * depends on its connection's access level, enforced in mcp-server/src/access.js.
 */
const express = require("express");
const mongoose = require("mongoose");
const { Note, NoteAccess } = require("../config/models");
const { AgentRulebook, AgentMemory, AgentTask, AgentQuestion, AgentActivity, TASK_STATUSES } = require("../config/agentModels");
const { protect } = require("../middleware/protect");
const { browserOnly, rejectCrossSite, requireJson, userRateLimit } = require("../middleware/browserSession");
const { isAgent, agentName, claimKey, agentOnly } = require("../middleware/agent");
const { findSecret } = require("../functions/secretScan");
const desk = require("../functions/agentDesk");

const router = express.Router();

const MAX_RULES = 50;
const MAX_MEMORIES = 1000;
const MAX_OPEN_TASKS = 200;
const MAX_OPEN_QUESTIONS = 10;
const MAX_PROGRESS = 50;
// A task with no word from its agent for this long can be picked up by another.
const STALE_MS = 2 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

router.use(protect, rejectCrossSite, requireJson);
router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});
const writes = userRateLimit({ name: "agent_write", max: 240, windowSeconds: 60 });

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isId = (id) => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id);
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const bad = (res, message, status = 400) => res.status(status).json({ message });

/** Async handler: anything unexpected is logged and answered as a plain 500. */
const h = (fn) => async (req, res) => {
    try {
        await fn(req, res);
    } catch (e) {
        console.error(`[agents] ${req.method} ${req.path} failed:`, e);
        if (!res.headersSent) res.status(500).json({ message: "Something went wrong. Try again." });
    }
};
router.param("id", (req, res, next, id) => (isId(id) ? next() : bad(res, "Not found", 404)));

const secretMessage = (what) => `This looks like it contains ${what}. Every connected agent can read this, so it wasn't saved.`;

// ─── Rules ─────────────────────────────────────────────────────────────────

router.get("/rules", h(async (req, res) => {
    const book = await AgentRulebook.findOne({ user: req.user._id }).lean();
    const rules = (book && book.rules) || [];
    res.json({ rules: isAgent(req) ? rules.filter((r) => r.on) : rules, updatedAt: book ? book.updatedAt : null });
}));

router.put("/rules", ...browserOnly, writes, h(async (req, res) => {
    const input = req.body && req.body.rules;
    if (!Array.isArray(input)) return bad(res, "rules must be a list");
    if (input.length > MAX_RULES) return bad(res, `You can have at most ${MAX_RULES} rules`);
    const rules = [];
    for (const r of input) {
        const text = str(typeof r === "string" ? r : r && r.text, 500);
        if (!text) continue;
        const secret = findSecret(text);
        if (secret) return bad(res, secretMessage(secret));
        rules.push({ ...(isId(r._id) ? { _id: r._id } : {}), text, on: r.on !== false });
    }
    const book = await AgentRulebook.findOneAndUpdate({ user: req.user._id }, { $set: { rules } }, { new: true, upsert: true }).lean();
    res.json({ rules: book.rules, updatedAt: book.updatedAt });
}));

// ─── Memory ────────────────────────────────────────────────────────────────

router.get("/memories", h(async (req, res) => {
    const filter = { user: req.user._id };
    const project = str(req.query.project, 60);
    if (project) filter.project = new RegExp(`^${escapeRegex(project)}$`, "i");
    const words = [...new Set(str(req.query.q, 200).toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);
    if (words.length) {
        // Any word may match (an agent's query is a guess); the best matches come first.
        filter.$or = words.flatMap((w) => [{ text: new RegExp(escapeRegex(w), "i") }, { project: new RegExp(escapeRegex(w), "i") }]);
    }
    let memories = await AgentMemory.find(filter).sort({ updatedAt: -1 }).limit(MAX_MEMORIES).select("-user").lean();
    if (words.length) {
        const score = (m) => words.filter((w) => `${m.text} ${m.project}`.toLowerCase().includes(w)).length;
        memories = memories.map((m) => [score(m), m]).sort((a, b) => b[0] - a[0]).map(([, m]) => m);
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || MAX_MEMORIES, 1), MAX_MEMORIES);
    res.json({ memories: memories.slice(0, limit), total: memories.length });
}));

function memoryFields(body) {
    const text = str(body && body.text, 2000);
    if (!text) return { error: "Write what should be remembered" };
    const secret = findSecret(text);
    if (secret) return { error: secretMessage(secret) };
    return { text, project: str(body.project, 60).replace(/\s+/g, " ") || "General" };
}

router.post("/memories", writes, h(async (req, res) => {
    const { error, ...fields } = memoryFields(req.body);
    if (error) return bad(res, error);
    // The same fact twice is one memory.
    const same = await AgentMemory.findOne({ user: req.user._id, text: fields.text, project: fields.project }).select("-user").lean();
    if (same) return res.json({ memory: same, existed: true });
    if ((await AgentMemory.countDocuments({ user: req.user._id })) >= MAX_MEMORIES) {
        return bad(res, `Memory is full (${MAX_MEMORIES}). Delete some first.`, 409);
    }
    const memory = (await AgentMemory.create({ user: req.user._id, ...fields, agent: agentName(req) })).toObject();
    delete memory.user;
    res.status(201).json({ memory });
}));

router.put("/memories/:id", writes, h(async (req, res) => {
    const { error, ...fields } = memoryFields(req.body);
    if (error) return bad(res, error);
    if (!req.body.project) delete fields.project;
    const memory = await AgentMemory.findOneAndUpdate(
        { _id: req.params.id, user: req.user._id },
        { $set: { ...fields, editedBy: agentName(req) } },
        { new: true }
    ).select("-user").lean();
    return memory ? res.json({ memory }) : bad(res, "That memory no longer exists", 404);
}));

router.delete("/memories/:id", writes, h(async (req, res) => {
    const { deletedCount } = await AgentMemory.deleteOne({ _id: req.params.id, user: req.user._id });
    return deletedCount ? res.json({ message: "Memory deleted" }) : bad(res, "That memory no longer exists", 404);
}));

// ─── Tasks ─────────────────────────────────────────────────────────────────

const isStale = (t) => t.status === "working" && Date.now() - new Date(t.lastUpdateAt || t.updatedAt).getTime() > STALE_MS;
const present = (task) => {
    const t = task.toObject ? task.toObject() : task;
    const { user, claimKey: _key, ...rest } = t;
    return { ...rest, stale: isStale(t) };
};
const findTask = (req) => AgentTask.findOne({ _id: req.params.id, user: req.user._id }).populate("note", "title");

router.get("/desk", h(async (req, res) => {
    const user = req.user._id;
    await desk.expireQuestions(user);
    const [questions, open, done] = await Promise.all([
        AgentQuestion.find({ user, status: "open" }).sort({ createdAt: 1 }).populate("task", "title").select("-user").lean(),
        AgentTask.find({ user, status: { $in: ["queued", "working"] } }).sort({ createdAt: 1 }).limit(MAX_OPEN_TASKS).populate("note", "title").select("-result").lean(),
        AgentTask.find({ user, status: { $in: ["done", "failed", "cancelled"] } }).sort({ finishedAt: -1 }).limit(30).populate("note", "title").select("-result -progress").lean(),
    ]);
    const tasks = open.map(present);
    res.json({
        questions,
        working: tasks.filter((t) => t.status === "working"),
        queued: tasks.filter((t) => t.status === "queued"),
        done: done.map(present),
    });
}));

router.get("/tasks", h(async (req, res) => {
    const status = TASK_STATUSES.includes(req.query.status) ? req.query.status : { $in: ["queued", "working"] };
    const tasks = await AgentTask.find({ user: req.user._id, status }).sort({ createdAt: 1 }).limit(100).populate("note", "title").select("-result").lean();
    res.json({ tasks: tasks.map(present) });
}));

router.get("/tasks/:id", h(async (req, res) => {
    const task = await findTask(req);
    if (!task) return bad(res, "That task no longer exists", 404);
    await desk.expireQuestions(req.user._id);
    const questions = await AgentQuestion.find({ user: req.user._id, task: task._id }).sort({ createdAt: 1 }).select("-user").lean();
    res.json({ task: present(task), questions });
}));

/** Only a note the user can open may be attached. undefined: not sent; null: none. */
async function noteFor(req) {
    const id = req.body.note;
    if (id === undefined) return { value: undefined };
    if (!id) return { value: null };
    const note = isId(id) ? await Note.findById(id).select("user").lean() : null;
    const allowed = note && (String(note.user) === String(req.user._id) || (await NoteAccess.exists({ note: note._id, user: req.user._id, isActive: true })));
    return allowed ? { value: note._id } : { error: "That note isn't available" };
}

router.post("/tasks", writes, h(async (req, res) => {
    const body = req.body || {};
    const title = str(body.title, 200);
    if (!title) return bad(res, "Give the task a title");
    const note = await noteFor(req);
    if (note.error) return bad(res, note.error);
    if ((await AgentTask.countDocuments({ user: req.user._id, status: { $in: ["queued", "working"] } })) >= MAX_OPEN_TASKS) {
        return bad(res, "There are too many open tasks. Finish or remove some first.", 409);
    }
    const start = isAgent(req) && body.start === true;
    const task = await AgentTask.create({
        user: req.user._id,
        title,
        details: str(body.details, 8000),
        project: str(body.project, 60),
        note: note.value || null,
        createdBy: agentName(req),
        ...(start ? { status: "working", agent: agentName(req), claimKey: claimKey(req), lastUpdateAt: new Date() } : {}),
    });
    await task.populate("note", "title");
    res.status(201).json({ task: present(task) });
}));

router.put("/tasks/:id", ...browserOnly, writes, h(async (req, res) => {
    const title = str(req.body.title, 200);
    if (!title) return bad(res, "Give the task a title");
    const task = await AgentTask.findOneAndUpdate(
        { _id: req.params.id, user: req.user._id, status: "queued" },
        { $set: { title, details: str(req.body.details, 8000), project: str(req.body.project, 60) } },
        { new: true }
    ).populate("note", "title");
    return task ? res.json({ task: present(task) }) : bad(res, "Only a waiting task can be edited", 409);
}));

router.post("/tasks/:id/claim", agentOnly, writes, h(async (req, res) => {
    const now = new Date();
    const working = { status: "working", agent: agentName(req), claimKey: claimKey(req), lastUpdateAt: now, finishedAt: null };
    // One atomic step, so two agents asking at once can't both get it.
    const task = await AgentTask.findOneAndUpdate(
        {
            _id: req.params.id,
            user: req.user._id,
            $or: [{ status: "queued" }, { status: "working", lastUpdateAt: { $lt: new Date(now - STALE_MS) } }],
        },
        { $set: working },
        { new: true }
    ).populate("note", "title");
    if (task) return res.json({ task: present(task) });
    const current = await findTask(req);
    if (!current) return bad(res, "That task no longer exists", 404);
    return bad(res, current.status === "working" ? `${current.agent} is already working on this task` : `This task is ${current.status}`, 409);
}));

/** The task, if this agent holds it; otherwise answers the request and returns null. */
async function heldTask(req, res) {
    const task = await AgentTask.findOne({ _id: req.params.id, user: req.user._id }).select("+claimKey");
    if (!task) bad(res, "That task no longer exists", 404);
    else if (task.status !== "working") bad(res, task.status === "cancelled" ? "The user cancelled this task. Stop working on it." : `This task is ${task.status}, not in progress`, 409);
    else if (task.claimKey !== claimKey(req)) bad(res, `${task.agent} is working on this task, not you`, 409);
    else return task;
    return null;
}

const count = (v) => (Number.isInteger(v) && v >= 0 && v <= 1000 ? v : undefined);

router.post("/tasks/:id/progress", agentOnly, writes, h(async (req, res) => {
    const held = await heldTask(req, res);
    if (!held) return;
    const text = str(req.body.text, 500);
    const set = { lastUpdateAt: new Date() };
    if (count(req.body.step) !== undefined) set.step = count(req.body.step);
    if (count(req.body.steps)) set.steps = count(req.body.steps);
    const update = { $set: set };
    if (text) update.$push = { progress: { $each: [{ text, at: new Date() }], $slice: -MAX_PROGRESS } };
    // Conditioned on still holding it: the user may have cancelled in between.
    const task = await AgentTask.findOneAndUpdate({ _id: held._id, status: "working", claimKey: held.claimKey }, update, { new: true });
    return task ? res.json({ task: present(task) }) : bad(res, "The user stopped this task", 409);
}));

router.post("/tasks/:id/finish", agentOnly, writes, h(async (req, res) => {
    const held = await heldTask(req, res);
    if (!held) return;
    const status = req.body.status === "failed" ? "failed" : "done";
    const now = new Date();
    const task = await AgentTask.findOneAndUpdate(
        { _id: held._id, status: "working", claimKey: held.claimKey },
        { $set: { status, result: str(req.body.result, 20000), finishedAt: now, lastUpdateAt: now } },
        { new: true }
    );
    if (!task) return bad(res, "The user stopped this task", 409);
    await desk.closeQuestions(req.user._id, task._id);
    desk.notifyFinished(task);
    res.json({ task: present(task) });
}));

router.post("/tasks/:id/requeue", ...browserOnly, writes, h(async (req, res) => {
    const task = await AgentTask.findOneAndUpdate(
        { _id: req.params.id, user: req.user._id, status: { $ne: "queued" } },
        { $set: { status: "queued", agent: null, claimKey: null, step: null, steps: null, finishedAt: null, lastUpdateAt: null, result: "", progress: [] } },
        { new: true }
    ).populate("note", "title");
    if (!task) return bad(res, "That task is already waiting", 409);
    await desk.closeQuestions(req.user._id, task._id);
    res.json({ task: present(task) });
}));

router.post("/tasks/:id/cancel", ...browserOnly, writes, h(async (req, res) => {
    const task = await AgentTask.findOneAndUpdate(
        { _id: req.params.id, user: req.user._id, status: { $in: ["queued", "working"] } },
        { $set: { status: "cancelled", finishedAt: new Date() } },
        { new: true }
    ).populate("note", "title");
    if (!task) return bad(res, "That task has already ended", 409);
    await desk.closeQuestions(req.user._id, task._id);
    res.json({ task: present(task) });
}));

router.delete("/tasks/:id", ...browserOnly, writes, h(async (req, res) => {
    const { deletedCount } = await AgentTask.deleteOne({ _id: req.params.id, user: req.user._id });
    await AgentQuestion.deleteMany({ task: req.params.id, user: req.user._id });
    return deletedCount ? res.json({ message: "Task deleted" }) : bad(res, "That task no longer exists", 404);
}));

// ─── Questions ─────────────────────────────────────────────────────────────

router.post("/questions", agentOnly, userRateLimit({ name: "agent_ask", max: 30, windowSeconds: 600 }), h(async (req, res) => {
    const question = str(req.body.question, 1000);
    if (!question) return bad(res, "Write the question");
    const options = [...new Set((Array.isArray(req.body.options) ? req.body.options : []).map((o) => str(o, 40)).filter(Boolean))];
    if (options.length > 4) return bad(res, "Give at most 4 options");
    let task = null;
    if (req.body.task) {
        if (!isId(req.body.task)) return bad(res, "Unknown task");
        req.params.id = req.body.task;
        task = await heldTask(req, res);
        if (!task) return;
        await AgentTask.updateOne({ _id: task._id }, { $set: { lastUpdateAt: new Date() } });
    }
    await desk.expireQuestions(req.user._id);
    if ((await AgentQuestion.countDocuments({ user: req.user._id, status: "open" })) >= MAX_OPEN_QUESTIONS) {
        return bad(res, "The user already has too many open questions. Wait for answers first.", 409);
    }
    const hours = Math.min(Math.max(Number(req.body.expiresInHours) || 24, 0.25), 7 * 24);
    const q = await AgentQuestion.create({
        user: req.user._id, task: task ? task._id : null, agent: agentName(req), question, options, expiresAt: new Date(Date.now() + hours * HOUR),
    });
    desk.notifyQuestion(q);
    const out = q.toObject();
    delete out.user;
    res.status(201).json({ question: out });
}));

router.get("/questions/:id", h(async (req, res) => {
    await desk.expireQuestions(req.user._id);
    const question = await AgentQuestion.findOne({ _id: req.params.id, user: req.user._id }).populate("task", "title").select("-user").lean();
    return question ? res.json({ question }) : bad(res, "That question no longer exists", 404);
}));

router.post("/questions/:id/answer", ...browserOnly, writes, h(async (req, res) => {
    const { question, error, status } = await desk.answerQuestion(req.user._id, req.params.id, req.body || {});
    return error ? bad(res, error, status) : res.json({ question });
}));

// ─── Activity ──────────────────────────────────────────────────────────────

router.get("/activity", h(async (req, res) => {
    const items = await AgentActivity.find({ user: req.user._id }).sort({ at: -1 }).limit(100).select("-user").lean();
    res.json({ items });
}));

router.post("/activity", agentOnly, writes, h(async (req, res) => {
    const tool = str(req.body.tool, 60);
    if (!tool) return bad(res, "tool is required");
    const url = str(req.body.url, 200);
    await AgentActivity.create({
        user: req.user._id, agent: agentName(req), tool, summary: str(req.body.summary, 240),
        url: /^\/[a-z0-9]/i.test(url) ? url : null, // a path inside the app, nothing else
    });
    res.status(201).json({ ok: true });
}));

module.exports = router;
