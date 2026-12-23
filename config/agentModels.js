/**
 * What AI agents and the user share through NoteIt: rules, memories, the Agent Desk (tasks,
 * questions, activity) and mini apps. Kept apart from config/models.js, and never on User:
 * /api/users/info returns the user document to the browser and `protect` caches it.
 */
const mongoose = require("mongoose");

const owner = { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true };

// ─── Rulebook: one document per user. Only the user edits it; agents read it. ───
const agentRulebookModel = mongoose.Schema({
    user: { ...owner, unique: true },
    rules: [{
        text: { type: String, required: true, trim: true, maxlength: 500 },
        on: { type: Boolean, default: true },
    }],
}, { timestamps: true, collection: "agent_rulebooks" });

// ─── Shared memory ───
const agentMemoryModel = mongoose.Schema({
    user: owner,
    project: { type: String, required: true, default: "General", trim: true, maxlength: 60 },
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    // Who saved it, and who changed it last. null = the user.
    agent: { type: String, default: null },
    editedBy: { type: String, default: null },
}, { timestamps: true, collection: "agent_memories" });
agentMemoryModel.index({ user: 1, updatedAt: -1 });

// ─── Agent Desk ───
const TASK_STATUSES = ["queued", "working", "done", "failed", "cancelled"];

const agentTaskModel = mongoose.Schema({
    user: owner,
    title: { type: String, required: true, trim: true, maxlength: 200 },
    details: { type: String, default: "", maxlength: 8000 },
    project: { type: String, default: "", trim: true, maxlength: 60 },
    note: { type: mongoose.Schema.Types.ObjectId, ref: "Note", default: null },
    status: { type: String, enum: TASK_STATUSES, default: "queued" },
    createdBy: { type: String, default: null }, // agent name; null = the user
    // The agent working on it. `claimKey` is its connection: only that one may report on the task.
    agent: { type: String, default: null },
    claimKey: { type: String, default: null, select: false },
    lastUpdateAt: { type: Date, default: null },
    step: { type: Number, default: null },
    steps: { type: Number, default: null },
    progress: [{ _id: false, text: { type: String, maxlength: 500 }, at: Date }],
    result: { type: String, default: "", maxlength: 20000 },
    finishedAt: { type: Date, default: null },
}, { timestamps: true, collection: "agent_tasks" });
agentTaskModel.index({ user: 1, status: 1, updatedAt: -1 });

const QUESTION_STATUSES = ["open", "answered", "expired", "cancelled"];

const agentQuestionModel = mongoose.Schema({
    user: owner,
    task: { type: mongoose.Schema.Types.ObjectId, ref: "AgentTask", default: null },
    agent: { type: String, required: true },
    question: { type: String, required: true, trim: true, maxlength: 1000 },
    options: { type: [String], default: [] },
    status: { type: String, enum: QUESTION_STATUSES, default: "open" },
    answer: { type: String, default: null, maxlength: 2000 },
    answeredAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
}, { timestamps: true, collection: "agent_questions" });
agentQuestionModel.index({ user: 1, status: 1, createdAt: -1 });

// What agents changed in NoteIt. Written by the MCP server, not by the agent itself.
const agentActivityModel = mongoose.Schema({
    user: owner,
    agent: { type: String, required: true },
    tool: { type: String, required: true, maxlength: 60 },
    summary: { type: String, default: "", maxlength: 240 },
    url: { type: String, default: null, maxlength: 200 },
    at: { type: Date, default: Date.now },
}, { collection: "agent_activity" });
agentActivityModel.index({ user: 1, at: -1 });
agentActivityModel.index({ at: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

// ─── Mini apps ───
// `spec` is the validated layout (functions/miniApps.js cleanSpec). `pending` is a layout an agent
// proposed and the user hasn't approved: a new app has only `pending`; an existing one keeps
// running on `spec` meanwhile.
const miniAppModel = mongoose.Schema({
    user: owner,
    status: { type: String, enum: ["proposed", "active"], required: true },
    name: { type: String, required: true, maxlength: 40 },
    icon: { type: String, default: "🧩", maxlength: 16 },
    spec: { type: mongoose.Schema.Types.Mixed, default: null },
    pending: { type: mongoose.Schema.Types.Mixed, default: null },
    pendingBy: { type: String, default: null },
    pendingNote: { type: String, default: "", maxlength: 500 },
    createdBy: { type: String, default: null },
}, { timestamps: true, collection: "mini_apps", minimize: false });
miniAppModel.index({ user: 1, updatedAt: -1 });

const miniAppEntryModel = mongoose.Schema({
    user: owner,
    app: { type: mongoose.Schema.Types.ObjectId, ref: "MiniApp", required: true },
    form: { type: String, required: true, maxlength: 40 },
    // The day it is about, "YYYY-MM-DD": sortable, and no time zone can move it.
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    values: { type: mongoose.Schema.Types.Mixed, default: {} },
    agent: { type: String, default: null }, // null = the user
}, { timestamps: true, collection: "mini_app_entries", minimize: false });
miniAppEntryModel.index({ app: 1, date: -1, createdAt: -1 });

module.exports = {
    AgentRulebook: mongoose.model("AgentRulebook", agentRulebookModel),
    AgentMemory: mongoose.model("AgentMemory", agentMemoryModel),
    AgentTask: mongoose.model("AgentTask", agentTaskModel),
    AgentQuestion: mongoose.model("AgentQuestion", agentQuestionModel),
    AgentActivity: mongoose.model("AgentActivity", agentActivityModel),
    MiniApp: mongoose.model("MiniApp", miniAppModel),
    MiniAppEntry: mongoose.model("MiniAppEntry", miniAppEntryModel),
    TASK_STATUSES,
};
