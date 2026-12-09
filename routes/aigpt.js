const express = require("express");
const { protect } = require("../middleware/protect");
const router = express.Router();
const util = require("util");
const { HarmCategory, HarmBlockThreshold, GoogleGenerativeAI,Tool } = require("@google/generative-ai");
const client = require("../middleware/redis");
const { browserOnly, userRateLimit } = require("../middleware/browserSession");
const { askNoteIt } = require("../services/ai/askNoteIt");


const safetySettings = [
    {
        category: HarmCategory.HARM_CATEGORY_HARASSMENT,
        threshold: HarmBlockThreshold.BLOCK_NONE,
    },
    {
        category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
        threshold: HarmBlockThreshold.BLOCK_NONE,
    },
    {
        category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
        threshold: HarmBlockThreshold.BLOCK_NONE,
    },
    {
        category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
        threshold: HarmBlockThreshold.BLOCK_NONE,
    }
];


const apiKey = process.env.GEMINI_API_KEY;
const genAI = new GoogleGenerativeAI(apiKey);


router.route("/ai/chat").post(protect, async (req, res) => {
    if (!req.body.message || typeof req.body.message !== 'string' || req.body.message.trim() === '') {
        return res.status(400).json({ error: "Message cannot be empty" });
    }

    const model = genAI.getGenerativeModel({
        model: "gemini-2.5-flash",
        safetySettings,
        systemInstruction: "Give the response only in HTML components only",
        tools: [{
            googleSearch: {} // Enables real-time search
        }],
    });

    const generationConfig = {
        temperature: 0.9,
        topP: 0.9,
        topK: 64,
        maxOutputTokens: 5000,
        responseMimeType: "text/plain",
    };

    const getAsync = util.promisify(client.lRange).bind(client);
    let redisChatHistory = await getAsync(`chatHistory:ai:${req.user._id}`, 0, -1);
    redisChatHistory = redisChatHistory || [];
    const chatHistory = redisChatHistory.map((entry) => JSON.parse(entry));

    const chatSession = model.startChat({
        generationConfig,
        history: [...chatHistory],
    });

    try {
        const result = await chatSession.sendMessage(req.body.message);

        const responseText = result.response.text()
            .replace('```html', "").replace('```', "");

        const aiMessage = {
            role: "model",
            parts: [{ text: responseText }],
        };

        const userMessage = {
            role: "user",
            parts: [{ text: req.body.message }],
        };

        // Save to Redis history
        await client.rpush(`chatHistory:ai:${req.user._id}`, JSON.stringify(userMessage));
        await client.rpush(`chatHistory:ai:${req.user._id}`, JSON.stringify(aiMessage));

        res.setHeader("Content-Type", "text/plain");
        res.send(responseText);
    } catch (error) {
        console.error("Error generating AI response:", error);
        res.status(500).json({ error: "Failed to generate response" });
    }
});


// ─── Ask NoteIt ────────────────────────────────────────────────────────────
//   POST   /gpt/ai/ask      { message } → { reply (Markdown), sources: [...] }
//   GET    /gpt/ai/history  → { messages: [{ id, role: "user"|"ai", content, sources, ts }] }
//   DELETE /gpt/ai/history  → { message }   ("New chat")
//
// /ai/chat above stays for older clients. History here is display messages only
// (question + final Markdown answer), never tool calls or tool output.

const ASK_HISTORY_KEY = (userId) => `chatHistory:ask:${userId}`;
const ASK_STORED_MESSAGES = 100;
// What the model sees of earlier turns: the last 10 exchanges. Older context costs tokens
// on every question, and data questions are answered from the tools anyway.
const ASK_MODEL_MESSAGES = 20;
// A conversation left alone for a month is dropped rather than kept forever.
const ASK_HISTORY_TTL_SECONDS = 30 * 24 * 60 * 60;
const ASK_MAX_MESSAGE_CHARS = 4000;

// Each question can make several Gemini calls (tool rounds, web search), so it gets its
// own per-user ceiling on top of the global POST limiter.
const askRateLimits = [
    userRateLimit({ name: "ai-ask", max: 10, windowSeconds: 60 }),
    userRateLimit({ name: "ai-ask-day", max: 300, windowSeconds: 24 * 60 * 60 }),
];

async function readAskHistory(userId) {
    const raw = await client.v4.lRange(ASK_HISTORY_KEY(userId), 0, -1);
    const out = [];
    for (const entry of raw || []) {
        try {
            const m = JSON.parse(entry);
            if (m && (m.role === "user" || m.role === "ai") && typeof m.content === "string") out.push(m);
        } catch (_) {
            // skip a corrupt entry rather than losing the whole conversation
        }
    }
    return out;
}

const SAFE_SOURCE_TYPES = new Set(["note", "expenses", "reminder", "portfolio", "web"]);

function askErrorResponse(e) {
    switch (e && e.code) {
        case "quota":
            return [503, "Ask NoteIt has hit its AI usage limit for now. Please try again in a few minutes."];
        case "timeout":
            return [504, "That took too long to answer. Please try again, or ask something narrower."];
        case "blocked":
            return [422, "I couldn't answer that one. Try rephrasing the question."];
        default:
            return [502, "Couldn't get an answer right now. Please try again."];
    }
}

router.route("/ai/ask").post(protect, ...browserOnly, ...askRateLimits, async (req, res) => {
    const message = typeof (req.body && req.body.message) === "string" ? req.body.message.trim() : "";
    if (!message) {
        return res.status(400).json({ message: "Type a question first." });
    }
    if (message.length > ASK_MAX_MESSAGE_CHARS) {
        return res.status(400).json({ message: `Please keep questions under ${ASK_MAX_MESSAGE_CHARS.toLocaleString("en-IN")} characters.` });
    }
    if (!apiKey) {
        return res.status(503).json({ message: "Ask NoteIt isn't set up on this server." });
    }

    const userId = String(req.user._id);
    let history = [];
    try {
        history = await readAskHistory(userId);
    } catch (e) {
        // Without Redis the question is still answerable, just without earlier context.
        console.error("[ask] could not read history:", e && e.message);
    }

    let answer;
    try {
        answer = await askNoteIt({ genAI, user: req.user, message, history: history.slice(-ASK_MODEL_MESSAGES) });
    } catch (e) {
        console.error("[ask] failed:", e && e.code, e && e.message, e && e.cause && String(e.cause.message || e.cause).slice(0, 300));
        const [status, text] = askErrorResponse(e);
        return res.status(status).json({ message: text });
    }

    const sources = (answer.sources || []).filter((s) => s && SAFE_SOURCE_TYPES.has(s.type));
    const ts = Date.now();
    try {
        const key = ASK_HISTORY_KEY(userId);
        await client.v4.rPush(key, [
            JSON.stringify({ role: "user", content: message, ts }),
            JSON.stringify({ role: "ai", content: answer.reply, sources, ts }),
        ]);
        await client.v4.lTrim(key, -ASK_STORED_MESSAGES, -1);
        await client.v4.expire(key, ASK_HISTORY_TTL_SECONDS);
    } catch (e) {
        console.error("[ask] could not save history:", e && e.message);
    }

    return res.json({ reply: answer.reply, sources });
});

router.route("/ai/history")
    .get(protect, ...browserOnly, async (req, res) => {
        try {
            const history = await readAskHistory(String(req.user._id));
            const messages = history.map((m, i) => ({
                id: `${m.ts || 0}-${i}`,
                role: m.role,
                content: m.content,
                sources: Array.isArray(m.sources) ? m.sources : [],
                ts: m.ts || null,
            }));
            return res.json({ messages });
        } catch (e) {
            console.error("[ask] could not load history:", e && e.message);
            return res.status(500).json({ message: "Couldn't load your conversation." });
        }
    })
    .delete(protect, ...browserOnly, async (req, res) => {
        try {
            await client.v4.del(ASK_HISTORY_KEY(String(req.user._id)));
            return res.json({ message: "Started a new chat" });
        } catch (e) {
            console.error("[ask] could not clear history:", e && e.message);
            return res.status(500).json({ message: "Couldn't clear the conversation. Please try again." });
        }
    });


module.exports = router;
