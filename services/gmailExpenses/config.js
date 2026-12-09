/**
 * Settings for the Gmail → expense drafts feature, read from the environment.
 *
 * Everything is optional: with nothing set the feature reports itself disabled
 * and no route, job or model load does anything. See ./README.md for setup.
 */
const path = require("path");

const SCOPE_GMAIL_READONLY = "https://www.googleapis.com/auth/gmail.readonly";

// The only categories the expense module knows (frontend KNOWN_CATEGORIES).
const CATEGORIES = ["Needs", "Wants", "Food", "Investments", "Others"];

// Transaction types the model can return that become expense drafts.
const DRAFT_TYPES = ["EXPENSE", "BILL_PAYMENT", "INVESTMENT"];

// Types that become income drafts (accepted into Income, not Expenses). A REFUND is filed as
// income in the Refund category. Everything else (reversals, failed or pending transactions,
// statements, receipts, non-financial…) is skipped.
const INCOME_DRAFT_TYPES = ["INCOME", "REFUND"];

// Income categories (config/models.js INCOME_CATEGORIES).
const INCOME_CATEGORIES = ["Salary", "Business", "Interest & dividends", "Refund", "Gift", "Other"];

function intEnv(name, fallback, min, max) {
    const raw = process.env[name];
    if (raw === undefined || raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
        console.warn(`[gmail-expenses] ${name}=${raw} is out of range ${min}..${max}; using ${fallback}`);
        return fallback;
    }
    return n;
}

/** The redirect URI must be our static callback page, over https (http only for localhost). */
function validRedirectUri(value) {
    if (!value) return false;
    try {
        const url = new URL(value);
        const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
        if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return false;
        return url.pathname === "/gmail-callback.html" && !url.search && !url.hash;
    } catch (_) {
        return false;
    }
}

function getConfig() {
    return {
        enabledFlag: process.env.GMAIL_INTEGRATION_ENABLED === "true",
        clientId: process.env.GOOGLE_OAUTH_CLIENT_ID || "",
        clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET || "",
        redirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI || "",
        syncIntervalMin: intEnv("GMAIL_SYNC_INTERVAL_MIN", 30, 5, 720),
        schedulerEnabled: process.env.GMAIL_SYNC_SCHEDULER !== "false",
        modelDir: process.env.GMAIL_MODEL_DIR || path.join(__dirname, "..", "..", "ml-models", "txn-encoder"),
        modelSha256: (process.env.GMAIL_MODEL_SHA256 || "").trim().toLowerCase(),
        inferenceCapPerUserDay: intEnv("GMAIL_INFERENCE_CAP_PER_USER_DAY", 300, 1, 100000),
        inferenceCapGlobalDay: intEnv("GMAIL_INFERENCE_CAP_GLOBAL_DAY", 20000, 1, 10000000),
        timeZone: process.env.TIME_ZONE || "Asia/Kolkata",
        production: process.env.NODE_ENV === "production",
    };
}

let warned = false;

/** True when OAuth + encryption are configured well enough to link accounts. */
function isConfigured() {
    const c = getConfig();
    if (!c.enabledFlag) return false;
    const { keyStatus } = require("./secretBox");
    const problems = [];
    if (!c.clientId || !c.clientSecret) problems.push("GOOGLE_OAUTH_CLIENT_ID/SECRET missing");
    if (!validRedirectUri(c.redirectUri)) problems.push("GOOGLE_OAUTH_REDIRECT_URI must be https://<host>/gmail-callback.html");
    const key = keyStatus();
    if (!key.ok) problems.push(key.reason);
    if (problems.length) {
        if (!warned) {
            warned = true;
            console.warn(`[gmail-expenses] disabled: ${problems.join("; ")}`);
        }
        return false;
    }
    return true;
}

module.exports = {
    SCOPE_GMAIL_READONLY, CATEGORIES, DRAFT_TYPES, INCOME_DRAFT_TYPES, INCOME_CATEGORIES, getConfig, isConfigured, validRedirectUri,
};
