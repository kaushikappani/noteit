/**
 * What a connected agent may do.
 *
 *   read   look things up
 *   write  also add and edit
 *   full   also delete, and share with other people
 *
 * The user picks the level when connecting and can change it in NoteIt → Profile. It is checked
 * here, on every tool call: the account token behind the tools never leaves this server, so there
 * is no way around the check. A tool missing from both lists needs "full", so a new one is
 * refused until someone decides what it is.
 */
const RANK = { read: 1, write: 2, full: 3 };

/** Signing in and out, and knowing who you are, always work. */
const ALWAYS = new Set(["start_login", "check_login", "logout", "auth_status", "get_profile"]);

const READ = new Set([
  "get_notes", "get_archived_notes", "get_shared_notes", "get_note",
  "get_expenses", "get_reminders",
  "get_rules", "recall",
  "list_tasks", "get_task", "check_answer",
  "list_apps", "get_app", "list_app_entries",
  "get_discover_brief",
]);

const WRITE = new Set([
  "forgot_password",
  "create_note", "update_note", "generate_ai_summary",
  "add_expense", "add_reminder",
  "remember", "update_memory",
  "add_task", "start_task", "claim_task", "update_task", "finish_task", "ask_user",
  "propose_app", "propose_app_change", "add_app_entry", "update_app_entry",
  "publish_discover_page",
]);

export const isLevel = (level) => Object.hasOwn(RANK, level);

export function levelNeeded(tool) {
  if (ALWAYS.has(tool)) return null;
  return READ.has(tool) ? "read" : WRITE.has(tool) ? "write" : "full";
}

/** null when allowed, otherwise a sentence the agent can pass on to the user. */
export function refusal(tool, level) {
  const needed = levelNeeded(tool);
  if (!needed || (RANK[level] || 0) >= RANK[needed]) return null;
  const may = level === "read" ? "only read" : "add and edit, but not delete or share";
  return (
    `Not allowed: the user lets this connection ${may}. ` +
    "They can change that in NoteIt → Profile → AI apps. Don't try to get the same result another way."
  );
}

/** Hints clients use to decide what to confirm with the user. */
export function annotationsFor(tool) {
  const needed = levelNeeded(tool);
  return { readOnlyHint: needed === "read", destructiveHint: needed === "full" };
}
