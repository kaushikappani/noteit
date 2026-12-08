/**
 * WordPiece tokenizer that reproduces the KerasHub tokenizer the model is
 * trained with (mirrors ml/wordpiece.py, which is verified against KerasHub),
 * and keeps the [start, end) offsets of every token in the ORIGINAL text so a
 * span the model tags can be cut back out of the email verbatim.
 *
 * Steps, in KerasHub's order:
 *   0. Unicode space separators → " " and line/paragraph separators → "\n"
 *      (the same length-preserving normalisation training applied, ml/textutil.py)
 *   1. strip accents per character (NFD, drop combining marks)
 *   2. split: ASCII whitespace and Cc/Cf characters separate words and are
 *      dropped; punctuation and CJK ideographs become one-character words
 *   3. lowercase each word with NFKC case folding, dropping default-ignorables
 *   4. greedy longest-match-first wordpieces, "##" continuations, [UNK] for a
 *      word with no match or longer than 100 UTF-8 bytes
 *
 * Offsets are UTF-16 indices (JS string positions). Parity with training is
 * checked against tokenizer_parity.json, written by ml/export_onnx.py.
 */
const fs = require("fs");

const MAX_BYTES_PER_WORD = 100;

const UNICODE_PUNCT_RE = /\p{P}/u;
const CONTROL_FORMAT_RE = /[\p{Cc}\p{Cf}]/u;
const MARK_RE = /\p{Mn}/u;

const DEFAULT_IGNORABLE = [
    [0x00ad, 0x00ad], [0x034f, 0x034f], [0x061c, 0x061c], [0x115f, 0x1160],
    [0x17b4, 0x17b5], [0x180b, 0x180f], [0x200b, 0x200f], [0x202a, 0x202e],
    [0x2060, 0x206f], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff],
    [0xffa0, 0xffa0], [0xfff0, 0xfff8], [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a],
    [0xe0000, 0xe0fff],
];
const CJK = [
    [0x4e00, 0x9fff], [0x3400, 0x4dbf], [0x20000, 0x2a6df], [0x2a700, 0x2b73f],
    [0x2b740, 0x2b81f], [0x2b820, 0x2ceaf], [0xf900, 0xfaff], [0x2f800, 0x2fa1f],
];
const inRanges = (cp, ranges) => ranges.some(([lo, hi]) => cp >= lo && cp <= hi);

function isPunctuation(ch) {
    const cp = ch.codePointAt(0);
    // Every non-alphanumeric ASCII character counts ("$", "^", "`"…), plus Unicode P*.
    if ((cp >= 0x21 && cp <= 0x2f) || (cp >= 0x3a && cp <= 0x40) || (cp >= 0x5b && cp <= 0x60) || (cp >= 0x7b && cp <= 0x7e)) {
        return true;
    }
    return UNICODE_PUNCT_RE.test(ch);
}

const isCjk = (ch) => inRanges(ch.codePointAt(0), CJK);

function isDroppedDelimiter(ch) {
    return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || CONTROL_FORMAT_RE.test(ch);
}

/** Training's length-preserving space normalisation (ml/textutil.py normalize_text). */
function normaliseSpaces(text) {
    return String(text).replace(/\p{Zs}/gu, " ").replace(/[\p{Zl}\p{Zp}]/gu, "\n");
}

/** NFKC_Casefold, as tf_text.case_fold_utf8 does it. */
function casefold(s) {
    const folded = s
        .normalize("NFKC")
        .toLowerCase()
        .replace(/ß/g, "ss") // full case folding differences JS toLowerCase doesn't do
        .replace(/ς/g, "σ")
        .normalize("NFKC");
    let out = "";
    for (const c of folded) if (!inRanges(c.codePointAt(0), DEFAULT_IGNORABLE)) out += c;
    return out;
}

class WordPieceTokenizer {
    /**
     * @param {object} opts
     * @param {string[]} opts.vocab        tokens, index = id
     * @param {boolean}  [opts.lowercase]
     * @param {boolean}  [opts.stripAccents]
     * @param {boolean}  [opts.splitOnCjk]
     * @param {object}   [opts.specialTokens] { cls, sep, pad, unk }
     */
    constructor({ vocab, lowercase = true, stripAccents = true, splitOnCjk = true, specialTokens = {} }) {
        if (!Array.isArray(vocab) || !vocab.length) throw new Error("empty vocabulary");
        this.vocab = new Map(vocab.map((t, i) => [t, i])); // later duplicates win, like KerasHub's dict
        this.lowercase = lowercase;
        this.stripAccents = stripAccents;
        this.splitOnCjk = splitOnCjk;
        const special = { cls: "[CLS]", sep: "[SEP]", pad: "[PAD]", unk: "[UNK]", ...specialTokens };
        for (const [k, v] of Object.entries(special)) {
            if (!this.vocab.has(v)) throw new Error(`special token ${k}=${v} is not in the vocabulary`);
        }
        this.special = special;
        this.clsId = this.vocab.get(special.cls);
        this.sepId = this.vocab.get(special.sep);
        this.padId = this.vocab.get(special.pad);
        this.unkId = this.vocab.get(special.unk);
    }

    static fromFile(vocabPath, opts = {}) {
        const vocab = fs.readFileSync(vocabPath, "utf8").split("\n").map((l) => l.replace(/\r$/, ""));
        while (vocab.length && vocab[vocab.length - 1] === "") vocab.pop();
        return new WordPieceTokenizer({ ...opts, vocab });
    }

    /** Steps 0–3: words as arrays of { ch, start, end } (normalised code points + original offsets). */
    pretokenize(text) {
        const src = normaliseSpaces(text);

        const chars = [];
        let i = 0;
        for (const ch of src) {
            const start = i;
            const end = i + ch.length;
            i = end;
            if (this.stripAccents) {
                for (const d of ch.normalize("NFD")) if (!MARK_RE.test(d)) chars.push({ ch: d, start, end });
            } else {
                chars.push({ ch, start, end });
            }
        }

        const words = [];
        let cur = [];
        const flush = () => {
            if (cur.length) words.push(cur);
            cur = [];
        };
        for (const item of chars) {
            if (isDroppedDelimiter(item.ch)) {
                flush();
            } else if (isPunctuation(item.ch) || (this.splitOnCjk && isCjk(item.ch))) {
                flush();
                words.push([item]);
            } else {
                cur.push(item);
            }
        }
        flush();

        const lowered = this.lowercase ? words.map((w) => this.lowerWord(w)) : words;
        return lowered.filter((w) => w.length);
    }

    /** Fold char by char to keep offsets; if that differs from folding the whole word, use the word's span. */
    lowerWord(word) {
        const target = casefold(word.map((x) => x.ch).join(""));
        const perChar = [];
        for (const x of word) for (const f of casefold(x.ch)) perChar.push({ ch: f, start: x.start, end: x.end });
        if (perChar.map((x) => x.ch).join("") === target) return perChar;
        const ws = word[0].start;
        const we = word[word.length - 1].end;
        return Array.from(target, (c) => ({ ch: c, start: ws, end: we }));
    }

    wordPieces(word) {
        const cps = word.map((x) => x.ch);
        const s = cps.join("");
        const span = (from, to) => {
            let start = Infinity;
            let end = -Infinity;
            for (let k = from; k < to; k += 1) {
                start = Math.min(start, word[k].start);
                end = Math.max(end, word[k].end);
            }
            return { start, end };
        };
        const unk = [{ token: this.special.unk, id: this.unkId, ...span(0, word.length) }];
        if (Buffer.byteLength(s, "utf8") > MAX_BYTES_PER_WORD) return unk;

        const pieces = [];
        let begin = 0;
        while (begin < cps.length) {
            let stop = cps.length;
            let found = null;
            while (begin < stop) {
                const sub = (begin > 0 ? "##" : "") + cps.slice(begin, stop).join("");
                if (this.vocab.has(sub)) {
                    found = sub;
                    break;
                }
                stop -= 1;
            }
            if (found === null) return unk;
            pieces.push({ token: found, id: this.vocab.get(found), ...span(begin, stop) });
            begin = stop;
        }
        return pieces;
    }

    /** Tokens without special tokens: [{ token, id, start, end }]. */
    tokenize(text) {
        const out = [];
        for (const word of this.pretokenize(text)) out.push(...this.wordPieces(word));
        return out;
    }

    /**
     * Model input: [CLS] + first (maxLength - 2) pieces + [SEP].
     * @returns {{ ids: number[], offsets: Array<[number, number] | null>, truncated: boolean }}
     */
    encode(text, maxLength = 384) {
        const tokens = this.tokenize(text);
        const room = Math.max(0, maxLength - 2);
        const kept = tokens.slice(0, room);
        return {
            ids: [this.clsId, ...kept.map((t) => t.id), this.sepId],
            offsets: [null, ...kept.map((t) => [t.start, t.end]), null],
            truncated: tokens.length > room,
        };
    }
}

module.exports = { WordPieceTokenizer, isPunctuation, normaliseSpaces, casefold };
