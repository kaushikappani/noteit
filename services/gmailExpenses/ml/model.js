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

/**
 * Manifest + pinned-hash checks, without starting the runtime.
 * @returns {{ ok: true, manifest, bytes } | { ok: false, reason, level }}
 */
function verify() {
    const cfg = getConfig();
    const manifestPath = path.join(cfg.modelDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) return { ok: false, reason: "no model installed", level: "log" };

    let m;
    try {
        m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch (_) {
        return { ok: false, reason: "manifest.json is not valid JSON", level: "warn" };
    }
    const problem = validateManifest(m);
    if (problem) return { ok: false, reason: problem, level: "warn" };

    let bytes;
    try {
        bytes = fs.readFileSync(path.join(cfg.modelDir, m.onnxFile));
    } catch (_) {
        return { ok: false, reason: "model file missing", level: "warn" };
    }
    const digest = crypto.createHash("sha256").update(bytes).digest("hex");
    if (cfg.modelSha256) {
        if (!/^[a-f0-9]{64}$/.test(cfg.modelSha256) ||
            !crypto.timingSafeEqual(Buffer.from(digest, "hex"), Buffer.from(cfg.modelSha256, "hex"))) {
            return { ok: false, reason: "model file does not match GMAIL_MODEL_SHA256", level: "error" };
        }
    } else if (cfg.production) {
        return { ok: false, reason: "GMAIL_MODEL_SHA256 must be set in production", level: "error" };
    } else {
        console.warn(`[gmail-expenses] GMAIL_MODEL_SHA256 not set; dev mode loads the model unpinned (sha256 ${digest})`);
    }
    return { ok: true, manifest: m, bytes };
}

// isInstalled() answers the status endpoint without loading the runtime; the
// (64 MB) hash check is cached until the files or the pinned hash change.
let installedCache = { key: null, ok: false };

function installKey() {
    const cfg = getConfig();
    try {
        const parts = ["manifest.json"];
        const m = JSON.parse(fs.readFileSync(path.join(cfg.modelDir, "manifest.json"), "utf8"));
        if (typeof m.onnxFile === "string") parts.push(path.basename(m.onnxFile));
        const stats = parts.map((f) => fs.statSync(path.join(cfg.modelDir, f)));
        return [cfg.modelDir, cfg.modelSha256, ...stats.map((s) => `${s.size}:${s.mtimeMs}`)].join("|");
    } catch (_) {
        return null;
    }
}

function isInstalled() {
    if (state.status === "ready") return true;
    const key = installKey();
    if (!key) return false;
    if (installedCache.key !== key) installedCache = { key, ok: verify().ok };
    return installedCache.ok;
}

async function load() {
    const checked = verify();
    if (!checked.ok) return fail(checked.reason, checked.level);
    const m = checked.manifest;
    const cfg = getConfig();
    const { bytes } = checked;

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

// ─── Load only while needed ──────────────────────────────────────────────────
// The runtime + an fp32 model is ~175 MB of RAM, a lot on a 512 MB host. It is
// held only while syncs run and released IDLE_UNLOAD_MS after the last one, so
// back-to-back syncs (the scheduler's loop over users) reuse one load.
const IDLE_UNLOAD_MS = 60 * 1000;
let users = 0;
let idleTimer = null;

async function unload() {
    if (users > 0 || state.status !== "ready") return;
    const s = session;
    session = null;
    tokenizer = null;
    manifest = null;
    state = { status: "unloaded", reason: null, at: Date.now() };
    try {
        if (s && typeof s.release === "function") await s.release();
    } catch (_) {
        // nothing useful to do; the session is gone either way
    }
    console.log("[gmail-expenses] model unloaded (idle)");
}

/**
 * Run fn with the model loaded. Resolves to { ready: false } when the model
 * can't be loaded, else { ready: true, value }.
 */
async function use(fn) {
    users += 1;
    if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
    }
    try {
        if (!(await ensureLoaded())) return { ready: false };
        return { ready: true, value: await fn() };
    } finally {
        users -= 1;
        if (users === 0) {
            idleTimer = setTimeout(() => { idleTimer = null; unload().catch(() => {}); }, IDLE_UNLOAD_MS);
            if (idleTimer.unref) idleTimer.unref();
        }
    }
}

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
    installedCache = { key: null, ok: false };
    session = null;
    manifest = null;
    tokenizer = null;
}

module.exports = { ensureLoaded, isReady, isInstalled, use, unload, predict, getManifest, getTokenizer, validateManifest, _reset };
