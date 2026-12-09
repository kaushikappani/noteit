import { ok, err } from "../api-client.js";

const REPEATS = ["none", "daily", "weekdays", "weekly", "monthly", "yearly"];

function requireAuth(api) {
  if (!api.isAuthenticated()) {
    throw new Error("Not logged in. Call start_login first.");
  }
}

export const remindersTools = [
  {
    name: "get_reminders",
    description:
      "Get all active (non-expired) reminders for the logged-in user. Repeating reminders are always " +
      "active; their `date` is the next time they will ring and `repeat` says how often.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "add_reminder",
    description:
      "Create a new reminder. A push notification will be triggered at the specified date/time. " +
      "Provide the date in ISO 8601 format (e.g. '2025-03-01T10:30:00'). Optionally make it repeat; " +
      "a repeating reminder rings at `date` and then at every following occurrence.",
    inputSchema: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "What the reminder is about",
        },
        date: {
          type: "string",
          description:
            "Date and time for the reminder in ISO 8601 format, e.g. '2025-03-01T10:30:00'",
        },
        repeat: {
          type: "string",
          enum: REPEATS,
          description:
            "How often it repeats (default 'none'). 'weekdays' is Monday–Friday; a weekdays " +
            "reminder dated on a weekend starts the Monday after.",
        },
      },
      required: ["description", "date"],
    },
  },
];

export async function handleRemindersTool(name, args, api) {
  try {
    requireAuth(api);

    switch (name) {
      case "get_reminders": {
        const data = await api.request("GET", "/api/remainders");
        if (!data || data.length === 0) return ok("No active reminders.");
        const formatted = data.map((r) => ({
          id: r._id,
          description: r.description,
          date: r.date,
          // Set on a location reminder (no date): it rings when the user arrives at the place.
          place: r.location ? r.location.name : undefined,
          expired: r.expired,
          repeat: r.repeat || "none",
        }));
        return ok(formatted);
      }

      case "add_reminder": {
        const body = { description: args.description, date: args.date };
        // Only sent when asked for, so an older backend that doesn't know `repeat` still works.
        if (args.repeat !== undefined && args.repeat !== null && args.repeat !== "") body.repeat = args.repeat;
        const data = await api.request("POST", "/api/remainders/add", body);
        const r = data.reminder;
        if (r && r.repeat && r.repeat !== "none") {
          return ok(`${data.message || "Reminder added"} — repeats ${r.repeat}, first on ${r.date}.`);
        }
        return ok(data.message || "Reminder added successfully.");
      }

      default:
        throw new Error(`Unknown reminders tool: ${name}`);
    }
  } catch (e) {
    return err(e);
  }
}
