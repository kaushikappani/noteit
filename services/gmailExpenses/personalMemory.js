/**
 * Per-user learning from corrections.
 *
 * When a user accepts a draft, the merchant's embedding and the category they
 * chose are remembered — for THAT user only. Later drafts whose merchant is
 * near-identical (cosine similarity ≥ the manifest's knnSimilarity) take the
 * user's category instead of the model's guess. Nothing here trains or feeds
 * the shared model: Google's Workspace data policy allows personalised use of
 * Gmail data, not training generalised models on it.
 */
const { ExpenseCorrection } = require("../../config/models");

const MAX_PER_USER = 500;

function cosine(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
    let dot = 0;
    for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
    return dot; // both vectors are L2-normalised when stored
}

/** Load a user's memory once per sync. */
async function loadMemory(userId, modelVersion) {
    const rows = await ExpenseCorrection.find({ user: userId, modelVersion })
        .sort({ createdAt: -1 })
        .limit(MAX_PER_USER)
        .select("embedding category")
        .lean();
    return {
        lookup(embedding) {
            if (!embedding) return null;
            let best = null;
            for (const r of rows) {
                const similarity = cosine(embedding, r.embedding);
                if (!best || similarity > best.similarity) best = { category: r.category, similarity };
            }
            return best;
        },
    };
}

async function remember(userId, { modelVersion, embedding, category, merchant }) {
    if (!modelVersion || !Array.isArray(embedding) || !embedding.length) return;
    await ExpenseCorrection.create({ user: userId, modelVersion, embedding, category, merchant: String(merchant || "").slice(0, 60) });
    const count = await ExpenseCorrection.countDocuments({ user: userId });
    if (count > MAX_PER_USER) {
        const old = await ExpenseCorrection.find({ user: userId }).sort({ createdAt: 1 }).limit(count - MAX_PER_USER).select("_id").lean();
        await ExpenseCorrection.deleteMany({ _id: { $in: old.map((o) => o._id) } });
    }
}

module.exports = { loadMemory, remember, cosine };
