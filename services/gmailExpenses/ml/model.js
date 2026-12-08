/**
 * Loads the on-server transaction model (ONNX, exported by ml/export_onnx.py)
 * and runs it. Nothing leaves this process.
 *
 * Install: copy model.onnx, vocab.txt, manifest.json (and tokenizer_parity.json)
 * into ml-models/txn-encoder/ (or GMAIL_MODEL_DIR), and pin the file's hash in
 * GMAIL_MODEL_SHA256. In production a model without a matching pinned hash is
 * refused, so a swapped or corrupted file can never run.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { getConfig, CATEGORIES, DRAFT_TYPES } = require("../config");
const { WordPieceTokenizer } = require("./tokenizer");

const RETRY_UNAVAILABLE_MS = 10 * 60 * 1000;

let state = { status: "unloaded", reason: null, at: 0 };
let loading = null;
let ort = null;
let session = null;
let manifest = null;
let tokenizer = null;
let queue = Promise.resolve();

function fail(reason, level = "warn") {
    state = { status: "unavailable", reason, at: Date.now() };
    console[level](`[gmail-expenses] model unavailable: ${reason}`);
    return false;
}

function validateManifest(m) {
    const required = ["version", "onnxFile", "vocabFile", "maxLength", "inputs", "inputDtypes", "outputs", "entityLabels", "typeLabels", "categoryLabels"];
    for (const k of required) if (m[k] === undefined) return `manifest missing ${k}`;
    for (const f of [m.onnxFile, m.vocabFile]) {
        if (typeof f !== "string" || path.basename(f) !== f) return "manifest file names must be bare file names";
    }
    if (m.entityLabels[0] !== "O") return "entityLabels[0] must be O";
    if (!DRAFT_TYPES.every((t) => m.typeLabels.includes(t))) return "typeLabels missing a draft type";
    if (m.categoryLabels.length !== CATEGORIES.length || !CATEGORIES.every((c) => m.categoryLabels.includes(c))) {
        return `categoryLabels must be exactly ${CATEGORIES.join(", ")}`;
    }
    for (const k of ["tokenIds", "segmentIds", "paddingMask"]) if (!m.inputs[k] || !m.inputDtypes[k]) return `manifest input ${k} missing`;
    for (const k of ["entityLogits", "typeLogits", "categoryLogits", "hidden"]) if (!m.outputs[k]) return `manifest output ${k} missing`;
    if (!Number.isInteger(m.maxLength) || m.maxLength < 16 || m.maxLength > 1024) return "maxLength out of range";
    return null;
}

async function load() {
    const cfg = getConfig();
    const manifestPath = path.join(cfg.modelDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) return fail("no model installed", "log");

    let m;
    try {
        m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch (_) {
        return fail("manifest.json is not valid JSON");
    }
    const problem = validateManifest(m);
    if (problem) return fail(problem);

    let bytes;
    try {
        bytes = fs.readFileSync(path.join(cfg.modelDir, m.onnxFile));
    } catch (_) {
        return fail("model file missing");
    }
    const digest = crypto.createHash("sha256").update(bytes).digest("hex");
    if (cfg.modelSha256) {
        if (!/^[a-f0-9]{64}$/.test(cfg.modelSha256) ||
            !crypto.timingSafeEqual(Buffer.from(digest, "hex"), Buffer.from(cfg.modelSha256, "hex"))) {
            return fail("model file does not match GMAIL_MODEL_SHA256", "error");
        }
    } else if (cfg.production) {
        return fail("GMAIL_MODEL_SHA256 must be set in production", "error");
    } else {
        console.warn(`[gmail-expenses] GMAIL_MODEL_SHA256 not set; dev mode loads the model unpinned (sha256 ${digest})`);
    }

    try {
        ort = require("onnxruntime-node");
    } catch (_) {
        return fail("onnxruntime-node is not installed");
    }

    try {
        tokenizer = WordPieceTokenizer.fromFile(path.join(cfg.modelDir, m.vocabFile), {
            lowercase: m.lowercase !== false,
            stripAccents: m.stripAccents !== false,
            splitOnCjk: m.splitOnCjk !== false,
            specialTokens: m.specialTokens || {},
        });
        session = await ort.InferenceSession.create(bytes, {
            executionProviders: ["cpu"],
            graphOptimizationLevel: "all",
            intraOpNumThreads: 1,
            interOpNumThreads: 1,
        });
    } catch (err) {
        return fail(`could not open model (${err && err.message ? String(err.message).slice(0, 120) : "error"})`);
    }

    const missingIn = Object.values(m.inputs).filter((n) => !session.inputNames.includes(n));
    const missingOut = Object.values(m.outputs).filter((n) => !session.outputNames.includes(n));
    if (missingIn.length || missingOut.length) return fail("manifest names do not match the ONNX graph");

    manifest = m;
    state = { status: "ready", reason: null, at: Date.now() };
    console.log(`[gmail-expenses] model ${m.version} ready`);
    return true;
}

/** Load once; retry a missing/broken model at most every 10 minutes. */
async function ensureLoaded() {
    if (state.status === "ready") return true;
    if (state.status === "unavailable" && Date.now() - state.at < RETRY_UNAVAILABLE_MS) return false;
    if (!loading) loading = load().finally(() => { loading = null; });
    await loading;
    return state.status === "ready";
}

const isReady = () => state.status === "ready";
const getManifest = () => manifest;

function tensor(dtype, values, dims) {
    switch (dtype) {
        case "int64": return new ort.Tensor("int64", BigInt64Array.from(values, (v) => BigInt(v)), dims);
        case "int32": return new ort.Tensor("int32", Int32Array.from(values), dims);
        case "bool": return new ort.Tensor("bool", Uint8Array.from(values), dims);
        case "float32": return new ort.Tensor("float32", Float32Array.from(values), dims);
        default: throw new Error(`unsupported input dtype ${dtype}`);
    }
}

/** One inference at a time per process — bounded CPU on a small host. */
function serial(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
}

/**
 * @returns {Promise<{ offsets, entityLogits: Float32Array[], typeLogits: Float32Array,
 *   categoryLogits: Float32Array, hidden: Float32Array, hiddenWidth: number, truncated: boolean }>}
 */
async function predict(text) {
    if (!isReady()) throw new Error("model not ready");
    const m = manifest;
    const enc = tokenizer.encode(text, m.maxLength);
    const n = enc.ids.length;
    const T = m.dynamicLength === false ? m.maxLength : n;
    const ids = Array.from({ length: T }, (_, i) => (i < n ? enc.ids[i] : tokenizer.padId));
    const mask = Array.from({ length: T }, (_, i) => (i < n ? 1 : 0));

    const feeds = {
        [m.inputs.tokenIds]: tensor(m.inputDtypes.tokenIds, ids, [1, T]),
        [m.inputs.segmentIds]: tensor(m.inputDtypes.segmentIds, new Array(T).fill(0), [1, T]),
        [m.inputs.paddingMask]: tensor(m.inputDtypes.paddingMask, mask, [1, T]),
    };
    const out = await serial(() => session.run(feeds));

    const ent = out[m.outputs.entityLogits];
    const E = ent.dims[2];
    const entityLogits = [];
    for (let t = 0; t < n; t += 1) entityLogits.push(ent.data.subarray(t * E, (t + 1) * E));
    const hidden = out[m.outputs.hidden];
    return {
        offsets: enc.offsets,
        entityLogits,
        typeLogits: out[m.outputs.typeLogits].data,
        categoryLogits: out[m.outputs.categoryLogits].data,
        hidden: hidden.data,
        hiddenWidth: hidden.dims[2],
        truncated: enc.truncated,
    };
}

function getTokenizer() {
    return tokenizer;
}

/** Test hook: install a model from an explicit directory regardless of env. */
function _reset() {
    state = { status: "unloaded", reason: null, at: 0 };
    session = null;
    manifest = null;
    tokenizer = null;
}

module.exports = { ensureLoaded, isReady, predict, getManifest, getTokenizer, validateManifest, _reset };
