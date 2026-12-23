import { ok, err, requireAuth } from "../api-client.js";

const FIELD = {
  type: "object",
  properties: {
    key: { type: "string", description: "Stable id, lower_case. Keep it when renaming a field; never reuse it for another kind of value." },
    label: { type: "string", description: "What the user sees (max 40 characters)" },
    type: { type: "string", enum: ["text", "longtext", "number", "rating", "date", "select", "checkbox"] },
    unit: { type: "string", description: "For numbers, e.g. ₹, kg, km" },
    options: { type: "array", items: { type: "string" }, description: "For select: the choices" },
    required: { type: "boolean" },
  },
  required: ["key", "label", "type"],
};

const SPEC = {
  type: "object",
  description:
    "The layout. Every entry already has its own date, so don't add a field for when it happened. Keep forms short: they are filled in on a phone.",
  properties: {
    forms: {
      type: "array",
      description: "1-4 kinds of entry, each a button with a quick form (e.g. Fuel and Service)",
      items: {
        type: "object",
        properties: { key: { type: "string" }, label: { type: "string", description: "Max 30 characters" }, fields: { type: "array", items: FIELD, description: "1-12 fields" } },
        required: ["key", "label", "fields"],
      },
    },
    stats: {
      type: "array",
      description: "Up to 6 totals shown at the top",
      items: {
        type: "object",
        properties: {
          label: { type: "string", description: "Max 30 characters" },
          form: { type: "string", description: "Form key" },
          op: { type: "string", enum: ["count", "sum", "avg", "min", "max", "latest", "ratio"], description: "ratio = sum of `field` ÷ sum of `per` (e.g. distance per litre)" },
          field: { type: "string", description: "Field key (not for count)" },
          per: { type: "string", description: "Second field key, for ratio" },
          period: { type: "string", enum: ["today", "week", "month", "year", "all"] },
          unit: { type: "string" },
        },
        required: ["label", "form", "op", "period"],
      },
    },
    chart: {
      type: "object",
      description: "One chart, or leave out",
      properties: {
        label: { type: "string" },
        type: { type: "string", enum: ["bar", "line"], description: "bar for amounts, line for readings such as weight" },
        form: { type: "string" },
        op: { type: "string", enum: ["count", "sum", "avg", "max", "latest"] },
        field: { type: "string" },
        by: { type: "string", enum: ["day", "week", "month"] },
      },
      required: ["label", "type", "form", "op", "by"],
    },
  },
  required: ["forms"],
};

const APP_ID = { type: "string", description: "The app's id" };
const VALUES = { type: "object", description: "Field key → value. Dates as YYYY-MM-DD, checkboxes true/false, a select one of its options.", additionalProperties: true };
const DATE = { type: "string", description: "The day it is about, YYYY-MM-DD" };

export const appsTools = [
  {
    name: "list_apps",
    description: "The user's mini apps: small trackers in NoteIt (car, gym, reading…) with forms, totals and a chart.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_app",
    description: "One mini app: its layout, current totals, chart data and latest entries.",
    inputSchema: { type: "object", properties: { id: APP_ID }, required: ["id"] },
  },
  {
    name: "list_app_entries",
    description: "Entries of a mini app, newest first, filtered by form, words or dates. Use it to answer questions about the data.",
    inputSchema: {
      type: "object",
      properties: {
        id: APP_ID,
        form: { type: "string", description: "Form key" },
        query: { type: "string", description: "Text to find in the values" },
        from: DATE,
        to: DATE,
        skip: { type: "integer" },
        limit: { type: "integer", description: "1-200 (default 50)" },
      },
      required: ["id"],
    },
  },
  {
    name: "propose_app",
    description:
      "Design a new mini app for something the user wants to track. They see a preview in NoteIt and approve it before it exists. Check list_apps first, in case there is already one to extend.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Max 40 characters" },
        icon: { type: "string", description: "One emoji" },
        spec: SPEC,
        note: { type: "string", description: "One or two sentences for the user on what it does" },
      },
      required: ["name", "icon", "spec"],
    },
  },
  {
    name: "propose_app_change",
    description:
      "Suggest a new layout for an existing mini app; the user approves it first and entries are never deleted. Send the whole layout (start from get_app) and keep the keys of forms and fields that stay.",
    inputSchema: {
      type: "object",
      properties: { id: APP_ID, name: { type: "string" }, icon: { type: "string" }, spec: SPEC, note: { type: "string", description: "What changes and why" } },
      required: ["id", "spec"],
    },
  },
  {
    name: "add_app_entry",
    description: "Add an entry to a mini app, using the form and field keys from get_app.",
    inputSchema: {
      type: "object",
      properties: { id: APP_ID, form: { type: "string", description: "Form key (optional when the app has one form)" }, date: { ...DATE, description: "YYYY-MM-DD, default today" }, values: VALUES },
      required: ["id", "values"],
    },
  },
  {
    name: "update_app_entry",
    description: "Change an entry of a mini app. Values you leave out stay; null clears one.",
    inputSchema: {
      type: "object",
      properties: { id: APP_ID, entry_id: { type: "string" }, date: DATE, values: VALUES },
      required: ["id", "entry_id"],
    },
  },
  {
    name: "delete_app_entry",
    description: "Delete an entry of a mini app for good.",
    inputSchema: { type: "object", properties: { id: APP_ID, entry_id: { type: "string" } }, required: ["id", "entry_id"] },
  },
];

const entryView = (e) => ({ id: e._id, form: e.form, date: e.date, values: e.values, ...(e.agent ? { addedBy: e.agent } : {}) });
const statView = (s) => ({ label: s.label, period: s.period, value: s.value, unit: s.unit || undefined });

export async function handleAppsTool(name, args, api) {
  const app = (suffix = "") => `/api/apps/${encodeURIComponent(args.id)}${suffix}`;
  const entry = () => app(`/entries/${encodeURIComponent(args.entry_id)}`);
  try {
    requireAuth(api);
    switch (name) {
      case "list_apps": {
        const { apps } = await api.request("GET", "/api/apps");
        if (!apps.length) return ok("No mini apps yet. propose_app suggests one to the user.");
        return ok(apps.map((a) => ({
          id: a._id, name: a.name, icon: a.icon, entries: a.count,
          status: a.spec ? (a.pending ? "in use, with a change waiting for the user" : "in use") : "waiting for the user's approval",
        })));
      }
      case "get_app": {
        const { app: a, stats, chart, entries, total } = await api.request("GET", app());
        return ok({
          id: a._id, name: a.name, icon: a.icon,
          layout: a.spec || undefined,
          waitingForApproval: a.pending || undefined,
          totals: stats.map(statView),
          chart: chart ? { label: chart.label, by: chart.by, unit: chart.unit || undefined, points: chart.points.filter((p) => p.value !== null) } : undefined,
          entryCount: total,
          latestEntries: entries.slice(0, 10).map(entryView),
        });
      }
      case "list_app_entries": {
        const params = new URLSearchParams({ limit: String(args.limit || 50) });
        const map = { form: "form", query: "q", from: "from", to: "to", skip: "skip" };
        for (const [arg, param] of Object.entries(map)) if (args[arg]) params.set(param, String(args[arg]));
        const { entries, total } = await api.request("GET", app(`/entries?${params}`));
        return ok({ total, entries: entries.map(entryView) });
      }
      case "propose_app": {
        const { app: a } = await api.request("POST", "/api/apps", { name: args.name, icon: args.icon, spec: args.spec, note: args.note });
        return ok(`Proposed "${a.name}" (id ${a._id}). The user approves it in NoteIt → My apps; entries can be added after that.`);
      }
      case "propose_app_change": {
        const { app: a } = await api.request("PUT", app(), { name: args.name, icon: args.icon, spec: args.spec, note: args.note });
        return ok(`Change to "${a.name}" proposed. The app stays as it is until the user approves it in NoteIt → My apps.`);
      }
      case "add_app_entry": {
        const { entry: e } = await api.request("POST", app("/entries"), { form: args.form, date: args.date, values: args.values });
        return ok(`Entry added for ${e.date} (id ${e._id}).`);
      }
      case "update_app_entry": {
        const { entry: e } = await api.request("PUT", entry(), { date: args.date, values: args.values });
        return ok({ updated: entryView(e) });
      }
      case "delete_app_entry": {
        const data = await api.request("DELETE", entry());
        return ok(data.message);
      }
      default:
        throw new Error(`Unknown apps tool: ${name}`);
    }
  } catch (e) {
    return err(e);
  }
}
