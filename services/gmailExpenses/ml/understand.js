/**
 * Email text → what the model understood: transaction type, entity spans
 * (with their verbatim text), category probabilities and the merchant
 * embedding used for per-user personalisation.
 */
const model = require("./model");
const { softmax, argmax, decodeEntities, bestSpans, poolEmbedding } = require("./decode");

async function understand(text) {
    const m = model.getManifest();
    const p = await model.predict(text);
    const temp = m.temperature || {};

    const typeProbs = softmax(p.typeLogits, temp.type);
    const t = argmax(typeProbs);
    const categoryProbs = softmax(p.categoryLogits, temp.category);

    const tokenProbs = p.entityLogits.map((row) => softmax(row, temp.entity));
    const best = bestSpans(decodeEntities({ offsets: p.offsets, tokenProbs, labels: m.entityLabels }));
    const entities = {};
    for (const [type, span] of Object.entries(best)) {
        entities[type] = { text: text.slice(span.start, span.end), confidence: span.confidence, tokenStart: span.tokenStart, tokenEnd: span.tokenEnd };
    }

    // Personalisation key: the merchant's representation if one was tagged, else the whole message ([CLS]).
    const merchant = best.MERCHANT;
    const embedding = merchant
        ? poolEmbedding(p.hidden, p.hiddenWidth, merchant.tokenStart, merchant.tokenEnd)
        : poolEmbedding(p.hidden, p.hiddenWidth, 0, 0);

    return {
        modelVersion: m.version,
        type: m.typeLabels[t],
        typeConfidence: typeProbs[t],
        categories: m.categoryLabels.map((label, i) => ({ label, p: categoryProbs[i] })),
        entities,
        embedding,
        truncated: p.truncated,
    };
}

module.exports = { understand };
