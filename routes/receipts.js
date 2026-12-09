const express = require("express");
const multer = require("multer");
const { protect } = require("../middleware/protect");
const { requireBrowserSession, rejectCrossSite, userRateLimit, browserOnly } = require("../middleware/browserSession");
const { Expenses } = require("../config/models");
const { validateExpenseInput } = require("../functions/validateExpense");
const { checkBudgetAlerts } = require("../functions/budgetAlerts");
const { scanReceipt, sniffImageType, ReceiptScanError } = require("../functions/receiptScan");

const router = express.Router();

// Mounted at /api/expenses/receipt. Website/app sessions only: an MCP client
// shouldn't spend the Gemini allowance or create expenses through this path.

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

// Memory, not disk (middleware/multer.js writes to ./uploads): the photo is only
// passed through to the model and dropped with the request.
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 4, parts: 5 },
}).single("receipt");

// multer's errors would otherwise reach the global handler as a bare 500.
function receiveImage(req, res, next) {
    upload(req, res, (err) => {
        if (!err) return next();
        if (err.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({ message: "That photo is too large (8 MB max). Try a smaller one.", code: "too_large" });
        }
        if (err instanceof multer.MulterError) {
            return res.status(400).json({ message: "Send one photo in the \"receipt\" field." });
        }
        return res.status(400).json({ message: "The upload didn't come through. Try again." });
    });
}

// Each scan is a paid vision call; 20 an hour is far more than anyone files by hand.
const scanLimit = userRateLimit({ name: "receiptScan", max: 20, windowSeconds: 3600 });

// POST /api/expenses/receipt/scan  (multipart, one image in "receipt")
// -> 200 { cost, merchant, description, category, date, currency, confidence, warnings }
//    cost / merchant / description / date may be null when unreadable; warnings say what to check.
router.post("/scan", rejectCrossSite, protect, requireBrowserSession, scanLimit, receiveImage, async (req, res) => {
    const file = req.file;
    if (!file || !file.buffer || !file.buffer.length) {
        return res.status(400).json({ message: "Attach a photo of the receipt." });
    }
    const mimeType = sniffImageType(file.buffer);
    if (!mimeType) {
        return res.status(415).json({ message: "Use a JPEG, PNG, WebP or HEIC photo.", code: "unsupported_type" });
    }

    try {
        const result = await scanReceipt(file.buffer, mimeType);
        return res.status(200).json(result);
    } catch (e) {
        if (e instanceof ReceiptScanError) return res.status(e.status).json({ message: e.message, code: e.code });
        console.error("receipt scan failed:", (e && e.message) || e);
        return res.status(503).json({
            message: "Receipt scanning isn't available right now. Try again in a minute, or enter the expense by hand.",
            code: "ai_unavailable",
        });
    }
});

// POST /api/expenses/receipt/save  { cost, category, description, date }
// The add form calls this instead of /api/expenses/add when its fields came
// from a scan, so the expense records where it came from. Strict validation:
// the scan path always has a category and a date.
router.post("/save", [protect, ...browserOnly], async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const checked = validateExpenseInput(
        { cost: body.cost, category: body.category, description: body.description, date: body.date },
        { strict: true },
    );
    if (checked.error) return res.status(400).json({ message: checked.error });

    let expense;
    try {
        expense = await Expenses.create({
            user: req.user._id,
            cost: checked.value.cost,
            category: checked.value.category,
            description: checked.value.description,
            date: checked.value.date,
            source: "receipt",
        });
    } catch (e) {
        return res.status(400).json({ message: e.message || "Could not save the expense" });
    }

    // Fire-and-forget: an alert problem must never fail or delay the save.
    Promise.resolve().then(() => checkBudgetAlerts(req.user._id)).catch(() => {});

    const saved = expense.toObject();
    delete saved.user;
    return res.status(201).json(saved);
});

module.exports = router;
