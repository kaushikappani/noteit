/**
 * Agent Desk logic shared by routes/agent.js and the Telegram bot: asking the user a question,
 * answering it, and telling them when work is finished.
 *
 * The one rule everything here keeps: silence is never consent. A question that runs out of time
 * becomes "expired" with no answer, and only the user (the app, the website or their own linked
 * Telegram chat) can answer.
 */
const { User } = require("../config/models");
const { AgentQuestion } = require("../config/agentModels");

const DESK_URL = "/agents";

/** Push + Telegram, best effort: a notification problem never fails the request. */
async function tell(userId, { title, body, url, data = {}, actions = [], buttons }) {
    try {
        const user = await User.findById(userId).select("-password");
        if (user) {
            const { triggerNotifications } = require("../middleware/StockScheduler");
            await triggerNotifications({ title, body, data: { url, ...data }, actions }, user, { dedupe: false });
        }
    } catch (e) {
        console.error("[agents] push failed:", e && e.message);
    }
    require("../services/telegram/notify")
        .notifyUser(userId, `${title}\n${body}`, buttons ? { buttons } : {})
        .catch(() => {});
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function notifyQuestion(q) {
    const id = String(q._id);
    return tell(q.user, {
        title: `🙋 ${q.agent} needs you`,
        body: clip(q.question, 300),
        url: `${DESK_URL}?q=${id}`,
        data: { questionId: id, options: q.options.slice(0, 2) },
        // Phones show two buttons at most; with more choices, a tap opens the question instead.
        actions: q.options.length && q.options.length <= 2 ? q.options.map((title, i) => ({ action: `answer${i}`, title })) : [],
        buttons: q.options.length ? q.options.map((text, i) => [{ text, data: `q:${id}:${i}` }]) : undefined,
    });
}

function notifyFinished(task) {
    return tell(task.user, {
        title: task.status === "failed" ? `⚠️ ${task.agent} couldn't finish` : `✅ ${task.agent} finished`,
        body: clip(task.title, 200),
        url: `${DESK_URL}?task=${task._id}`,
    });
}

/** Mark a user's overdue questions expired. Run before reading them. */
const expireQuestions = (userId) =>
    AgentQuestion.updateMany({ user: userId, status: "open", expiresAt: { $lte: new Date() } }, { $set: { status: "expired" } });

/**
 * Answer an open question. Conditioned on it still being open and in time, so the phone, the
 * website and Telegram can't answer it twice.
 * @returns {{ question } | { error, status }}
 */
async function answerQuestion(userId, id, { option, text } = {}) {
    const q = await AgentQuestion.findOne({ _id: id, user: userId });
    if (!q) return { status: 404, error: "That question no longer exists." };
    let answer = typeof text === "string" ? text.trim().slice(0, 2000) : "";
    if (Number.isInteger(option)) answer = q.options[option] || "";
    if (!answer) return { status: 400, error: "Choose an answer or type one." };
    const now = new Date();
    const question = await AgentQuestion.findOneAndUpdate(
        { _id: id, user: userId, status: "open", expiresAt: { $gt: now } },
        { $set: { status: "answered", answer, answeredAt: now } },
        { new: true }
    );
    if (question) return { question };
    await expireQuestions(userId);
    return {
        status: 409,
        error: q.status === "answered" ? "You've already answered this." : q.status === "cancelled" ? "The agent no longer needs this." : "This question has expired.",
    };
}

/** Questions of a task that has ended no longer need an answer. */
const closeQuestions = (userId, taskId) =>
    AgentQuestion.updateMany({ user: userId, task: taskId, status: "open" }, { $set: { status: "cancelled" } });

module.exports = { notifyQuestion, notifyFinished, expireQuestions, answerQuestion, closeQuestions };
