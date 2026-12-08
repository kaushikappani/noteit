const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { WordPieceTokenizer } = require("../ml/tokenizer");

const vocab = ["[PAD]", "[UNK]", "[CLS]", "[SEP]", "inr", "rs", "71", ",", "555", ".", "37", "debit", "##ed", "swiggy", "@",
    "ic", "##ici", "xx", "##12", "##34", "cafe", "₹", "500", "-", "08", "dec", "26", "on"];
const tok = new WordPieceTokenizer({ vocab });

test("splits on punctuation and keeps original offsets", () => {
    const text = "INR 71,555.37 debited";
    const tokens = tok.tokenize(text);
    assert.deepEqual(tokens.map((t) => t.token), ["inr", "71", ",", "555", ".", "37", "debit", "##ed"]);
    for (const t of tokens) assert.equal(text.slice(t.start, t.end).toLowerCase().replace("##", ""), t.token.replace("##", ""));
    const amount = tokens.slice(1, 6);
    assert.equal(text.slice(amount[0].start, amount[amount.length - 1].end), "71,555.37");
});

test("wordpieces, accents and unknown words", () => {
    assert.deepEqual(tok.tokenize("XX1234").map((t) => t.token), ["xx", "##12", "##34"]);
    assert.deepEqual(tok.tokenize("Café").map((t) => t.token), ["cafe"]);
    const unk = tok.tokenize("zomato");
    assert.equal(unk[0].token, "[UNK]");
    assert.deepEqual([unk[0].start, unk[0].end], [0, 6]);
    assert.deepEqual(tok.tokenize("swiggy@icici").map((t) => t.token), ["swiggy", "@", "ic", "##ici"]);
});

test("encode adds [CLS]/[SEP] and truncates", () => {
    const enc = tok.encode("rs 500 on 08-dec-26", 6);
    assert.equal(enc.ids[0], 2);
    assert.equal(enc.ids[enc.ids.length - 1], 3);
    assert.equal(enc.ids.length, 6);
    assert.equal(enc.truncated, true);
    assert.equal(enc.offsets[0], null);
});

test("matches the training tokenizer when a parity file is installed", (t) => {
    const dir = process.env.GMAIL_MODEL_DIR || path.join(__dirname, "..", "..", "..", "ml-models", "txn-encoder");
    const parityPath = path.join(dir, "tokenizer_parity.json");
    if (!fs.existsSync(parityPath)) return t.skip("no model installed");
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    const real = WordPieceTokenizer.fromFile(path.join(dir, manifest.vocabFile), {
        lowercase: manifest.lowercase !== false,
        stripAccents: manifest.stripAccents !== false,
        specialTokens: manifest.specialTokens || {},
    });
    const cases = JSON.parse(fs.readFileSync(parityPath, "utf8"));
    const { normaliseSpaces } = require("../ml/tokenizer");
    for (const c of cases.cases || cases) {
        // Raw-whitespace samples document KerasHub on un-normalised text; the server always normalises first.
        if (normaliseSpaces(c.text) !== c.text) continue;
        assert.deepEqual(real.encode(c.text, manifest.maxLength).ids, c.ids, `parity: ${JSON.stringify(c.text)}`);
    }
});
