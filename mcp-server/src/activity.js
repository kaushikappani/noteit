/**
 * One line for NoteIt's activity list per change an agent makes. Written here by the server, from
 * the call itself, so an agent can't leave it out or word it differently. Desk tools aren't
 * listed: tasks and questions have their own page.
 */
const cut = (v, n = 80) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const noteUrl = (id) => (id ? `/notesv2?note=${id}` : null);
const appUrl = (id) => (id ? `/apps/${id}` : null);
const idIn = (result) => /\b[a-f0-9]{24}\b/.exec(result?.content?.[0]?.text || "")?.[0];

const DESCRIBE = {
  create_note: (a, r) => [`Created the note “${cut(a.title)}”`, noteUrl(idIn(r))],
  update_note: (a) => [
    a.title || a.content ? `Edited ${a.title ? `the note “${cut(a.title)}”` : "a note"}` : a.archived ? "Archived or restored a note" : a.pinned ? "Pinned or unpinned a note" : "Changed a note's labels or colour",
    noteUrl(a.id),
  ],
  delete_note: () => ["Deleted a note"],
  share_note: (a) => [`Shared a note with ${cut(a.userEmail)}`, noteUrl(a.id)],
  generate_ai_summary: (a) => ["Added an AI summary to a note", noteUrl(a.id)],
  add_expense: (a) => [`Added the expense “${cut(a.description)}” (₹${cut(a.cost, 15)})`, "/expensetracker"],
  delete_expense: () => ["Deleted an expense", "/expensetracker"],
  add_reminder: (a) => [`Set the reminder “${cut(a.description)}”`, "/notesv2?view=reminders"],
  remember: (a) => [`Remembered “${cut(a.text)}”`, "/agents?tab=memory"],
  update_memory: (a) => [`Changed a memory to “${cut(a.text)}”`, "/agents?tab=memory"],
  delete_memory: () => ["Deleted a memory", "/agents?tab=memory"],
  propose_app: (a, r) => [`Proposed the mini app “${cut(a.name)}”`, appUrl(idIn(r))],
  propose_app_change: (a) => ["Proposed a change to a mini app", appUrl(a.id)],
  add_app_entry: (a) => ["Added an entry to a mini app", appUrl(a.id)],
  update_app_entry: (a) => ["Changed an entry in a mini app", appUrl(a.id)],
  publish_discover_page: (a) => [`Wrote a Discover page${a.title ? `: “${cut(a.title)}”` : ""}`, "/discover"],
  delete_app_entry: (a) => ["Deleted an entry from a mini app", appUrl(a.id)],
};

/** Never throws and never delays the tool's answer. */
export function recordActivity(api, tool, args, result) {
  const describe = DESCRIBE[tool];
  if (!describe || result?.isError || !api.isAuthenticated()) return;
  const [summary, url] = describe(args, result);
  api.request("POST", "/api/agent/activity", { tool, summary, url: url || undefined }).catch(() => {});
}
