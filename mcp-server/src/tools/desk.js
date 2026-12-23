import { ok, err, requireAuth } from "../api-client.js";

// Clients give up on a call after about a minute, so a wait stays well under that.
const MAX_WAIT_S = 45;
const POLL_MS = 3000;

const TASK_ID = { type: "string", description: "The task's id" };

export const deskTools = [
  {
    name: "list_tasks",
    description:
      "The user's Agent Desk: tasks waiting for an agent, and ones being worked on. When the user says 'do my NoteIt tasks', list them, claim one, do it, report with finish_task, then take the next.",
    inputSchema: {
      type: "object",
      properties: { status: { type: "string", enum: ["queued", "working", "done", "failed", "cancelled"], description: "Only these. Leave out for everything open." } },
    },
  },
  {
    name: "get_task",
    description: "One task in full: details, progress, result and the questions asked about it.",
    inputSchema: { type: "object", properties: { id: TASK_ID }, required: ["id"] },
  },
  {
    name: "add_task",
    description: "Add a task to the queue for later, for any agent to pick up. To begin working on something now, use start_task.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "What to do, in one line" },
        details: { type: "string", description: "Everything an agent without this conversation would need" },
        project: { type: "string", description: "Project it belongs to (optional)" },
      },
      required: ["title"],
    },
  },
  {
    name: "claim_task",
    description: "Take a waiting task before starting on it, so no other agent does. Returns its details and the user's rules.",
    inputSchema: { type: "object", properties: { id: TASK_ID }, required: ["id"] },
  },
  {
    name: "start_task",
    description:
      "Put a longer job you are starting now (one the user gave you here, not one from the queue) on the Agent Desk, so they can follow it from their phone. Not for quick answers.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "What you are doing, in one line" },
        details: { type: "string", description: "The goal and anything agreed (optional)" },
        project: { type: "string", description: "Project it belongs to (optional)" },
      },
      required: ["title"],
    },
  },
  {
    name: "update_task",
    description: "Report progress on your task at each milestone. A task without an update for two hours can be taken over. If the reply says the user stopped it, stop.",
    inputSchema: {
      type: "object",
      properties: {
        id: TASK_ID,
        text: { type: "string", description: "What just got done or is happening now, in a sentence" },
        step: { type: "integer", description: "Steps finished so far (optional)" },
        steps: { type: "integer", description: "Steps in all (optional)" },
      },
      required: ["id"],
    },
  },
  {
    name: "finish_task",
    description: "End your task with its outcome. The user is notified. Say what was done, where to find it and anything left open; use status 'failed' with the reason when it couldn't be done.",
    inputSchema: {
      type: "object",
      properties: {
        id: TASK_ID,
        result: { type: "string", description: "The outcome, in plain text" },
        status: { type: "string", enum: ["done", "failed"], description: "Default 'done'" },
      },
      required: ["id", "result"],
    },
  },
  {
    name: "ask_user",
    description:
      "Ask the user something on their phone when you need a decision or approval and they may not be at the computer. Then call check_answer. Only their answer counts: no reply, or an expired question, never means yes.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The question with enough context to answer it from a phone" },
        options: { type: "array", items: { type: "string" }, description: "Up to 4 short answers to tap, e.g. ['Yes', 'No']. They can always type instead." },
        task_id: { type: "string", description: "Your task this is about (optional)" },
        expires_in_hours: { type: "number", description: "How long it stays open (default 24, max 168)" },
      },
      required: ["question"],
    },
  },
  {
    name: "check_answer",
    description: "The user's answer to a question from ask_user. Can wait a little for it; if there is none yet, do other work or call again later.",
    inputSchema: {
      type: "object",
      properties: {
        question_id: { type: "string", description: "The id ask_user returned" },
        wait_seconds: { type: "integer", description: `Wait up to this long for an answer (0-${MAX_WAIT_S}, default 0)` },
      },
      required: ["question_id"],
    },
  },
];

const view = (t) => ({
  id: t._id,
  title: t.title,
  status: t.status,
  ...(t.project ? { project: t.project } : {}),
  ...(t.details ? { details: t.details } : {}),
  // get_note opens it
  ...(t.note ? { note: { id: t.note._id, title: t.note.title } } : {}),
  ...(t.agent ? { agent: t.agent } : {}),
  ...(t.stale ? { stale: "No update for over two hours: it can be claimed." } : {}),
  ...(t.createdBy ? { addedBy: t.createdBy } : {}),
  createdAt: t.createdAt,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function describeAnswer(q) {
  if (q.status === "answered") return ok(`The user answered: ${q.answer}`);
  if (q.status === "expired") return ok("The question expired without an answer. That is not a yes: don't go ahead with what needed approval.");
  if (q.status === "cancelled") return ok("The question was closed because its task ended.");
  return ok("No answer yet. That is not a yes: don't go ahead with what needs approval. Check again later.");
}

export async function handleDeskTool(name, args, api) {
  const task = (suffix = "") => `/api/agent/tasks/${encodeURIComponent(args.id)}${suffix}`;
  try {
    requireAuth(api);
    switch (name) {
      case "list_tasks": {
        const { tasks } = await api.request("GET", `/api/agent/tasks${args.status ? `?status=${encodeURIComponent(args.status)}` : ""}`);
        return tasks.length ? ok(tasks.map(view)) : ok(args.status ? `No ${args.status} tasks.` : "No open tasks.");
      }
      case "get_task": {
        const { task: t, questions } = await api.request("GET", task());
        return ok({
          ...view(t),
          progress: (t.progress || []).map((p) => p.text),
          ...(t.result ? { result: t.result } : {}),
          questions: questions.map((q) => ({ id: q._id, question: q.question, status: q.status, answer: q.answer })),
        });
      }
      case "add_task":
      case "start_task": {
        const start = name === "start_task";
        const { task: t } = await api.request("POST", "/api/agent/tasks", { title: args.title, details: args.details, project: args.project, start });
        return ok(start ? `On the Agent Desk (id ${t._id}). Report with update_task and end with finish_task.` : `Added to the queue (id ${t._id}).`);
      }
      case "claim_task": {
        const { task: t } = await api.request("POST", task("/claim"), {});
        const { rules } = await api.request("GET", "/api/agent/rules");
        return ok({ claimed: view(t), userRules: rules.map((r) => r.text) });
      }
      case "update_task": {
        await api.request("POST", task("/progress"), { text: args.text, step: args.step, steps: args.steps });
        return ok("Progress saved.");
      }
      case "finish_task": {
        const { task: t } = await api.request("POST", task("/finish"), { result: args.result, status: args.status });
        return ok(`Task marked ${t.status}. The user has been told.`);
      }
      case "ask_user": {
        const { question: q } = await api.request("POST", "/api/agent/questions", {
          question: args.question, options: args.options, task: args.task_id, expiresInHours: args.expires_in_hours,
        });
        return ok(`Asked (question id ${q._id}). Call check_answer for the reply. Don't go ahead with what needs approval until the user has answered.`);
      }
      case "check_answer": {
        const until = Date.now() + Math.min(Math.max(Number(args.wait_seconds) || 0, 0), MAX_WAIT_S) * 1000;
        for (;;) {
          const { question: q } = await api.request("GET", `/api/agent/questions/${encodeURIComponent(args.question_id)}`);
          if (q.status !== "open" || Date.now() + POLL_MS > until) return describeAnswer(q);
          await sleep(POLL_MS);
        }
      }
      default:
        throw new Error(`Unknown desk tool: ${name}`);
    }
  } catch (e) {
    return err(e);
  }
}
