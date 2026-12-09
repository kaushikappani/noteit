/**
 * Expense field validation shared by POST /api/expenses/add and the Gmail
 * draft accept route.
 *
 *   strict: false — the long-standing /add rules (cost numeric, date parseable),
 *                   plus length caps so a request can't store megabytes of text.
 *   strict: true  — drafts: cost 0 < x ≤ 1e9 (same cap as the add form), category from the known list,
 *                   non-empty description ≤ 80 chars, date in a sane window.
 *   partial: true — only validate the fields that are present (edits).
 *
 * @returns {{ value: object } | { error: string }}
 */
const { EXPENSE_CATEGORIES, INCOME_CATEGORIES } = require("../config/models");

const present = (v) => v !== undefined && v !== null && v !== "";

function validateExpenseInput(input, { strict = false, partial = false } = {}) {
    const body = input && typeof input === "object" ? input : {};
    const value = {};

    if (present(body.cost)) {
        const n = Number(body.cost);
        if (typeof body.cost === "boolean" || !Number.isFinite(n)) return { error: "cost must be a number" };
        if (strict && (n <= 0 || n > 1e9)) return { error: "amount must be more than 0 and at most 1,00,00,00,000" };
        value.cost = strict ? Math.round(n * 100) / 100 : n;
    } else if (!partial) {
        return { error: "cost must be a number" };
    }

    if (present(body.date)) {
        if (typeof body.date !== "string" && !(body.date instanceof Date)) return { error: "date is not a valid date" };
        const d = new Date(body.date);
        if (Number.isNaN(d.getTime())) return { error: "date is not a valid date" };
        if (strict && (d.getUTCFullYear() < 2000 || d.getTime() > Date.now() + 2 * 86400000)) {
            return { error: "date must not be in the future" };
        }
        value.date = body.date;
    } else if (strict && !partial) {
        return { error: "date is required" };
    }

    if (body.category !== undefined && body.category !== null) {
        if (typeof body.category !== "string" || body.category.length > 50) return { error: "category is invalid" };
        if (strict && !EXPENSE_CATEGORIES.includes(body.category)) {
            return { error: `category must be one of ${EXPENSE_CATEGORIES.join(", ")}` };
        }
        value.category = body.category;
    } else if (strict && !partial) {
        return { error: "category is required" };
    }

    if (body.description !== undefined && body.description !== null) {
        if (typeof body.description !== "string") return { error: "description must be text" };
        const text = strict ? body.description.trim() : body.description;
        if (text.length > (strict ? 80 : 1000)) return { error: `description must be at most ${strict ? 80 : 1000} characters` };
        if (strict && !text) return { error: "description is required" };
        value.description = text;
    } else if (strict && !partial) {
        return { error: "description is required" };
    }

    return { value };
}

const INCOME_DESCRIPTION_MAX = 200;
const GMAIL_DESCRIPTION_MAX = 80;

/**
 * Income for POST /api/income/add, Telegram capture and Gmail income drafts. Income is new, so it
 * has no legacy leniency: amount 0 < x ≤ 1e9, a known category, a real date not in the future.
 * The description is optional (the category says enough for "Salary"); callers fall back to it.
 *
 *   input: { amount, category, description, date }  (`cost` is read when `amount` is absent, as drafts carry it)
 *   draft: true — the 80-character description cap the draft sheet uses
 *   partial: true — only validate the fields that are present (draft edits)
 *
 * @returns {{ value: object } | { error: string }}
 */
function validateIncomeInput(input, { partial = false, draft = false } = {}) {
    const body = input && typeof input === "object" ? input : {};
    const value = {};
    const rawAmount = present(body.amount) ? body.amount : body.cost;

    if (present(rawAmount)) {
        const n = Number(rawAmount);
        if (typeof rawAmount === "boolean" || !Number.isFinite(n)) return { error: "amount must be a number" };
        if (n <= 0 || n > 1e9) return { error: "amount must be more than 0 and at most 1,00,00,00,000" };
        value.amount = Math.round(n * 100) / 100;
    } else if (!partial) {
        return { error: "amount must be a number" };
    }

    if (present(body.date)) {
        if (typeof body.date !== "string" && !(body.date instanceof Date)) return { error: "date is not a valid date" };
        const d = new Date(body.date);
        if (Number.isNaN(d.getTime())) return { error: "date is not a valid date" };
        if (d.getUTCFullYear() < 2000 || d.getTime() > Date.now() + 2 * 86400000) return { error: "date must not be in the future" };
        value.date = body.date;
    } else if (!partial) {
        return { error: "date is required" };
    }

    if (present(body.category)) {
        if (typeof body.category !== "string" || !INCOME_CATEGORIES.includes(body.category)) {
            return { error: `category must be one of ${INCOME_CATEGORIES.join(", ")}` };
        }
        value.category = body.category;
    } else if (!partial) {
        return { error: "category is required" };
    }

    if (body.description !== undefined && body.description !== null) {
        if (typeof body.description !== "string") return { error: "description must be text" };
        const text = body.description.trim();
        const max = draft ? GMAIL_DESCRIPTION_MAX : INCOME_DESCRIPTION_MAX;
        if (text.length > max) return { error: `description must be at most ${max} characters` };
        value.description = text;
    }

    return { value };
}

module.exports = { validateExpenseInput, validateIncomeInput };
