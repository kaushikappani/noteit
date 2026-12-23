/* Ready-made mini apps, for starting without an agent. Same shape as an agent's proposal. */
const f = (key, label, type = "text", extra = {}) => ({ key, label, type, ...extra });

export const TEMPLATES = [
    {
        name: "My Car", icon: "🚗", about: "Fuel, mileage and services",
        spec: {
            forms: [
                { key: "fuel", label: "Fuel", fields: [f("litres", "Litres", "number", { unit: "L", required: true }), f("cost", "Cost", "number", { unit: "₹" }), f("distance", "Distance since last fill", "number", { unit: "km" })] },
                { key: "service", label: "Service", fields: [f("work", "What was done", "text", { required: true }), f("cost", "Cost", "number", { unit: "₹" }), f("next_due", "Next due", "date")] },
            ],
            stats: [
                { label: "Mileage", form: "fuel", op: "ratio", field: "distance", per: "litres", period: "all", unit: "km/L" },
                { label: "Fuel cost", form: "fuel", op: "sum", field: "cost", period: "month" },
                { label: "Next service", form: "service", op: "latest", field: "next_due", period: "all" },
            ],
            chart: { label: "Fuel cost by month", type: "bar", form: "fuel", op: "sum", field: "cost", by: "month" },
        },
    },
    {
        name: "Gym", icon: "🏋️", about: "Workouts and body weight",
        spec: {
            forms: [
                { key: "workout", label: "Workout", fields: [f("exercise", "Exercise", "text", { required: true }), f("weight", "Weight", "number", { unit: "kg" }), f("reps", "Reps", "number"), f("sets", "Sets", "number")] },
                { key: "body", label: "Body weight", fields: [f("weight", "Weight", "number", { unit: "kg", required: true })] },
            ],
            stats: [
                { label: "Exercises", form: "workout", op: "count", period: "week" },
                { label: "Body weight", form: "body", op: "latest", field: "weight", period: "all" },
            ],
            chart: { label: "Body weight by week", type: "line", form: "body", op: "latest", field: "weight", by: "week" },
        },
    },
    {
        name: "Health", icon: "🩺", about: "Sleep, water, medicine and mood",
        spec: {
            forms: [{ key: "day", label: "Check-in", fields: [f("sleep", "Sleep", "number", { unit: "h" }), f("water", "Water", "number", { unit: "glasses" }), f("medicine", "Medicine taken", "checkbox"), f("mood", "Mood", "rating"), f("notes", "Notes", "longtext")] }],
            stats: [
                { label: "Average sleep", form: "day", op: "avg", field: "sleep", period: "week" },
                { label: "Average mood", form: "day", op: "avg", field: "mood", period: "month" },
            ],
            chart: { label: "Sleep by day", type: "line", form: "day", op: "avg", field: "sleep", by: "day" },
        },
    },
    {
        name: "Reading", icon: "📚", about: "Books, pages and ratings",
        spec: {
            forms: [{ key: "book", label: "Book", fields: [f("title", "Title", "text", { required: true }), f("status", "Status", "select", { options: ["Want to read", "Reading", "Finished"] }), f("pages", "Pages read", "number"), f("rating", "Rating", "rating"), f("notes", "Notes", "longtext")] }],
            stats: [
                { label: "Pages", form: "book", op: "sum", field: "pages", period: "month" },
                { label: "Entries", form: "book", op: "count", period: "year" },
            ],
            chart: { label: "Pages by month", type: "bar", form: "book", op: "sum", field: "pages", by: "month" },
        },
    },
];

export const BLANK = { name: "", icon: "🧩", spec: { forms: [{ key: "entry", label: "Entry", fields: [f("name", "Name")] }], stats: [], chart: null } };
