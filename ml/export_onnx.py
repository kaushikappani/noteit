"""Export the trained multitask model to ONNX for the Node server.

    python export_onnx.py                      # refuses unless eval_report says GO
    python export_onnx.py --allow-no-go        # e.g. for server integration tests
    python export_onnx.py --quantize none      # ship fp32 if int8 parity fails

Steps
  1. Load artifacts/model.keras (multitask only; see train.py --mode).
  2. Export fp32 ONNX. --method auto tries, in order:
       keras     -- Keras 3 `model.export(path, format="onnx")` (Keras >= 3.8;
                    with the TF backend it calls tf2onnx >= 1.17 internally)
       tf2onnx   -- tf.function with a fixed input signature +
                    tf2onnx.convert.from_function(...)
       savedmodel-- `model.export(dir, format="tf_saved_model")` + the
                    `python -m tf2onnx.convert --saved-model` CLI
  3. Dynamic int8 quantization (onnxruntime.quantization.quantize_dynamic,
     MatMul weights, task heads excluded).
  4. Open the model with onnxruntime and read the ACTUAL input/output names and
     dtypes (exporters rename things; outputs are matched by name, else by
     shape: [B,T,23] entity, [B,T,H] hidden, [B,11] type, [B,5] category).
  5. Parity vs Keras on N validation examples (batch 1, unpadded, like the
     server): max |logit diff| must be <= --parity-tol (default 1e-2) for the
     shipped model; argmax agreement and hidden cosine are reported too.
  6. Write artifacts/export/{model.onnx, vocab.txt, tokenizer_parity.json,
     manifest.json} and print the sha256 of model.onnx + install steps.
"""

import argparse
import datetime
import hashlib
import json
import os
import shutil
import subprocess
import sys

import data as data_lib
from labels import (
    BIO_LABELS,
    CATEGORY_LABELS,
    DEFAULT_THRESHOLDS,
    INPUT_NAMES,
    NUM_BIO_LABELS,
    NUM_CATEGORIES,
    NUM_TYPES,
    OUTPUT_NAMES,
    SPECIAL_TOKENS,
    TYPE_LABELS,
)

INSTALL_DIR = r"d:\projects\noteit\ml-models\txn-encoder"
HEAD_LAYER_NAMES = ("entity_logits", "type_logits", "category_logits", "pool_dense", "cls_mean_pool")
LOGIT_OUTPUTS = ("entity_logits", "type_logits", "category_logits")

# >= 30 diverse strings for Node tokenizer parity (Indian amounts, VPAs, card
# masks, dates, unicode, whitespace oddities, truncation).
PARITY_SAMPLES = [
    "INR 71,555.37",
    "Rs.1,23,456",
    "swiggy@icici",
    "XX1234",
    "08-Dec-26",
    "₹1,500.00 paid to zomato@hdfcbank",
    "₹ 349.00 spent on your ICICI Bank Credit Card XX9012 at Swiggy on 08-Dec-26.",
    "INR 71,555.37 debited from A/c XX1234 on 08-Dec-26",
    "Rs.500.00 spent on HDFC Bank Card XX1234 at SWIGGY on 2026-12-08:14:35:10",
    "UPI txn to swiggy@icici of Rs 349.00 successful. UPI Ref 612345678901",
    "Avl Bal: INR 1,00,000.50",
    "Avl Lmt: Rs.45,320.10 | Total Credit Limit: Rs 2,00,000",
    "Your a/c no. XXXXXXXX5572 is debited for Rs.2,999.00 on 08/12/2026 and credited to "
    "AMAZON PAY INDIA (IMPS Ref no 634512349876).",
    "Dear Customer, your OTP for transaction of INR 5,000.00 is 482913. Do not share it.",
    "Rs 500/- withdrawn at ATM S1AW0123 on 08DEC26",
    "EMI of Rs.23,360 for Loan A/c XX6084 will be debited on 05-01-27",
    "Refund of Rs. 1,299 for order #402-1234567-1234567 has been processed",
    "NEFT/N123456789012/JOHN DOE   credited Rs 10,000",
    "Card ending 4321 used for USD 12.99 at NETFLIX.COM",
    "1,23,45,678.90 9.99 0.5 .75 100.",
    "Café ß Straße naïve résumé",
    "ﬁnance ＲＳ．１２３ fullwidth",
    "Rs.\u00a0500 debited (no-break space, NOT normalized)",
    "Rs.\u202f500 (narrow no-break space, NOT normalized)",
    "zero\u200bwidth\u200bspace and soft\u00adhyphen",
    "tab\tseparated\nnew line\r\nwindows line",
    "\u201csmart quotes\u201d \u2018single\u2019 \u2014 em dash \u2026 ellipsis",
    "Emoji 😀 payment done ✅",
    "हिंदी संदेश: ₹500 डेबिट",
    "支付宝 付款 ¥88",
    "தமிழ் Rs.100",
    "ALL CAPS DEBITED RS.99.00 AT DMART",
    "[CLS] literal [SEP] and [UNK] ##suffix",
    "https://hdfcbank.com/x?y=1&z=2 <b>bold</b>",
    "",
    "   ",
    "a" * 120,
    "Rs.1,234.56 debited from A/c XX1234 at AMAZON. " * 60,
]


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--artifacts", default="artifacts")
    ap.add_argument("--model", default=None, help="default: multitask model from train_config.json")
    ap.add_argument("--out-dir", default=None, help="default: <artifacts>/export")
    ap.add_argument("--method", choices=("auto", "keras", "tf2onnx", "savedmodel"), default="auto")
    ap.add_argument("--opset", type=int, default=17)
    ap.add_argument("--quantize", choices=("int8", "none"), default="int8")
    ap.add_argument("--per-channel", action="store_true", help="per-channel int8 weights (usually more accurate)")
    ap.add_argument("--parity-examples", type=int, default=50)
    ap.add_argument("--parity-tol", type=float, default=1e-2)
    ap.add_argument("--allow-no-go", action="store_true", help="export even if evaluate.py said NO-GO")
    return ap.parse_args(argv)


# ---------------------------------------------------------------------------
# Export methods
# ---------------------------------------------------------------------------
def export_keras(net, path, opset):
    try:
        net.export(path, format="onnx", opset_version=opset)
    except TypeError:  # older Keras without opset_version
        net.export(path, format="onnx")


def _serve_fn(net):
    import tensorflow as tf

    spec = [tf.TensorSpec([None, None], tf.int32, name=n) for n in INPUT_NAMES]

    @tf.function(input_signature=spec)
    def serve(token_ids, segment_ids, padding_mask):
        out = net({"token_ids": token_ids, "segment_ids": segment_ids, "padding_mask": padding_mask},
                  training=False)
        return {k: tf.identity(out[k], name=k) for k in OUTPUT_NAMES}

    return serve, spec


def export_tf2onnx(net, path, opset):
    import tf2onnx

    serve, spec = _serve_fn(net)
    tf2onnx.convert.from_function(serve, input_signature=spec, opset=opset, output_path=path)


def export_savedmodel(net, path, opset, work):
    sm_dir = os.path.join(work, "saved_model")
    shutil.rmtree(sm_dir, ignore_errors=True)
    net.export(sm_dir, format="tf_saved_model")
    cmd = [sys.executable, "-m", "tf2onnx.convert", "--saved-model", sm_dir,
           "--opset", str(opset), "--output", path]
    subprocess.run(cmd, check=True)


def export_fp32(net, path, method, opset, work):
    order = ("keras", "tf2onnx", "savedmodel") if method == "auto" else (method,)
    errors = {}
    for m in order:
        try:
            if os.path.exists(path):
                os.remove(path)
            if m == "keras":
                export_keras(net, path, opset)
            elif m == "tf2onnx":
                export_tf2onnx(net, path, opset)
            else:
                export_savedmodel(net, path, opset, work)
            if os.path.exists(path):
                return m, errors
            errors[m] = "no file written"
        except Exception as exc:  # try the next exporter
            errors[m] = f"{type(exc).__name__}: {exc}"
            print(f"export via {m} failed: {errors[m]}")
    sys.exit(f"all export methods failed: {json.dumps(errors, indent=2)}")


# ---------------------------------------------------------------------------
# ONNX inspection
# ---------------------------------------------------------------------------
_ORT_DTYPES = {"tensor(int32)": "int32", "tensor(int64)": "int64", "tensor(bool)": "bool",
               "tensor(float)": "float32"}


def _np_dtype(name):
    import numpy as np

    return {"int32": np.int32, "int64": np.int64, "bool": np.bool_}[name]


def map_inputs(session):
    ins = session.get_inputs()
    mapping = {}
    for logical in INPUT_NAMES:
        exact = [i for i in ins if i.name.split(":")[0] == logical]
        loose = [i for i in ins if logical in i.name]
        cand = exact or loose
        if len(cand) != 1:
            sys.exit(f"cannot find ONNX input for {logical}; inputs are "
                     f"{[(i.name, i.type, i.shape) for i in ins]}")
        dtype = _ORT_DTYPES.get(cand[0].type)
        if dtype not in ("int32", "int64", "bool"):
            sys.exit(f"unexpected dtype {cand[0].type} for input {cand[0].name}")
        mapping[logical] = {"name": cand[0].name, "dtype": dtype, "shape": list(cand[0].shape)}
    if len(ins) != len(INPUT_NAMES):
        sys.exit(f"ONNX model has unexpected inputs: {[i.name for i in ins]}")
    return mapping


def feed_for(x, in_map):
    return {in_map[k]["name"]: x[k].astype(_np_dtype(in_map[k]["dtype"])) for k in INPUT_NAMES}


def map_outputs(session, sample_feed, hidden_dim):
    outs = session.get_outputs()
    values = session.run(None, sample_feed)
    shapes = {o.name: v.shape for o, v in zip(outs, values)}
    expected = {"entity_logits": (3, NUM_BIO_LABELS), "type_logits": (2, NUM_TYPES),
                "category_logits": (2, NUM_CATEGORIES), "hidden": (3, hidden_dim)}

    def fits(name, logical):
        rank, last = expected[logical]
        s = shapes[name]
        return len(s) == rank and s[-1] == last

    mapping = {}
    for logical in OUTPUT_NAMES:  # 1) by name, validated by shape
        cand = [o.name for o in outs if logical in o.name and fits(o.name, logical)]
        if len(cand) == 1:
            mapping[logical] = cand[0]
    if len(mapping) != len(OUTPUT_NAMES):  # 2) by shape
        mapping = {}
        for logical in OUTPUT_NAMES:
            cand = [o.name for o in outs if fits(o.name, logical)]
            if len(cand) != 1:
                sys.exit(f"cannot map output {logical} by name or shape: {shapes}")
            mapping[logical] = cand[0]
    if len(set(mapping.values())) != len(OUTPUT_NAMES):
        sys.exit(f"ambiguous output mapping {mapping}")
    return mapping


# ---------------------------------------------------------------------------
# Quantization and parity
# ---------------------------------------------------------------------------
def quantize_int8(src, dst, per_channel, work):
    import onnx
    from onnxruntime.quantization import QuantType, quantize_dynamic

    pre = os.path.join(work, "model_pre.onnx")
    try:  # optional shape inference / graph optimization before quantizing
        from onnxruntime.quantization.shape_inference import quant_pre_process

        quant_pre_process(src, pre)
    except Exception as exc:
        print(f"quant_pre_process skipped ({type(exc).__name__}: {exc})")
        pre = src
    nodes = onnx.load(pre).graph.node
    exclude = [n.name for n in nodes if any(h in n.name for h in HEAD_LAYER_NAMES)]
    quantize_dynamic(pre, dst, weight_type=QuantType.QInt8, per_channel=per_channel,
                     op_types_to_quantize=["MatMul"], nodes_to_exclude=exclude)
    return len(exclude)


def parity(net, sessions, in_maps, out_maps, items, pad_id, max_length):
    """Compare Keras vs each ONNX session on unpadded batch-1 inputs."""
    import numpy as np

    import model_def as md

    res = {k: {"max_abs_diff": {o: 0.0 for o in LOGIT_OUTPUTS}, "hidden_min_cosine": 1.0,
               "argmax_agreement": {o: [0, 0] for o in LOGIT_OUTPUTS}} for k in sessions}
    lengths = set()
    for it in items:
        x = md.make_batch([it], pad_id, max_length, pad_multiple=1, with_labels=False)
        lengths.add(x["token_ids"].shape[1])
        ref = {k: np.asarray(v) for k, v in net.predict_on_batch(x).items()}
        for tag, sess in sessions.items():
            names = [out_maps[tag][o] for o in OUTPUT_NAMES]
            got = dict(zip(OUTPUT_NAMES, sess.run(names, feed_for(x, in_maps[tag]))))
            r = res[tag]
            for o in LOGIT_OUTPUTS:
                d = float(np.max(np.abs(got[o].astype(np.float64) - ref[o])))
                r["max_abs_diff"][o] = max(r["max_abs_diff"][o], d)
                a, b = got[o].argmax(-1).ravel(), ref[o].argmax(-1).ravel()
                r["argmax_agreement"][o][0] += int((a == b).sum())
                r["argmax_agreement"][o][1] += int(a.size)
            h1, h2 = got["hidden"].reshape(-1, got["hidden"].shape[-1]), ref["hidden"].reshape(-1, ref["hidden"].shape[-1])
            cos = (h1 * h2).sum(-1) / (np.linalg.norm(h1, axis=-1) * np.linalg.norm(h2, axis=-1) + 1e-12)
            r["hidden_min_cosine"] = min(r["hidden_min_cosine"], float(cos.min()))
    for r in res.values():
        r["argmax_agreement"] = {o: (c / n if n else 1.0) for o, (c, n) in r["argmax_agreement"].items()}
        r["max_logit_abs_diff"] = max(r["max_abs_diff"].values())
    return res, sorted(lengths)


# ---------------------------------------------------------------------------
# Tokenizer parity file
# ---------------------------------------------------------------------------
def tokenizer_parity(tok, ref, settings, max_length):
    import model_def as md

    kh = md.keras_hub_ids(tok, PARITY_SAMPLES)
    tf_ids, tf_note = None, None
    try:  # force KerasHub's TF graph path too (needs tensorflow-text; not on Windows)
        import tensorflow as tf

        fn = tf.function(lambda s: tok(s))
        tf_ids = [[int(v) for v in fn(tf.constant(s)).numpy().tolist()] for s in PARITY_SAMPLES]
    except Exception as exc:
        tf_note = f"TF-graph tokenizer path not checked: {type(exc).__name__}: {exc}"
    cases, ref_mismatch, tf_mismatch = [], 0, 0
    for i, (text, ids) in enumerate(zip(PARITY_SAMPLES, kh)):
        enc = ref.encode(text, max_length)
        packed = [ref.cls_id] + ids[: max_length - 2] + [ref.sep_id]
        ref_ok = enc["ids"] == packed
        ref_mismatch += int(not ref_ok)
        case = {
            "text": text,
            "ids": packed,
            "tokens": [ref.vocab[t] for t in packed],
            "truncated": len(ids) > max_length - 2,
            "referenceMatches": ref_ok,
            # Offsets come from ml/wordpiece.py (only when its ids equal KerasHub's):
            # [start, end) in Python code-point indices; null = special token.
            "offsets": [list(o) if o else None for o in enc["offsets"]] if ref_ok else None,
        }
        if tf_ids is not None:
            tf_packed = [ref.cls_id] + tf_ids[i][: max_length - 2] + [ref.sep_id]
            case["tfPathMatches"] = tf_packed == packed
            tf_mismatch += int(tf_packed != packed)
        cases.append(case)
    return {
        "description": "Exact KerasHub tokenizer output for parity-testing the Node tokenizer.",
        "tokenizer": settings,
        "maxLength": max_length,
        "specialTokens": SPECIAL_TOKENS,
        "specialTokenIds": {"cls": ref.cls_id, "sep": ref.sep_id, "pad": ref.pad_id, "unk": ref.unk_id},
        "packing": "[CLS] + wordpiece_ids[:maxLength-2] + [SEP]; segment_ids all 0; "
                   "padding_mask 1 for real tokens (0 only for batch padding with [PAD]).",
        "textNormalization": "Training texts were normalized BEFORE tokenization by mapping every Unicode "
                             "space separator (category Zs, e.g. U+00A0, U+202F) to ' ' and Zl/Zp to '\\n' "
                             "(length-preserving; ml/textutil.py normalize_text). The server must do the same. "
                             "Cases marked 'NOT normalized' show raw KerasHub behaviour on such characters.",
        "offsetsUnit": "Python str indices (Unicode code points), end exclusive; JS strings index UTF-16 "
                       "code units, so convert for astral characters such as emoji.",
        "pipeline": "1) strip accents if stripAccents: NFD + drop Mn; 2) split on [ \\t\\n\\r\\f], Cc, Cf "
                    "(dropped) and ASCII punctuation !-/ :-@ [-` {-~, Unicode P*, CJK ideographs (kept as "
                    "1-char words); 3) if lowercase: per word NFKC_Casefold (NFKC, casefold, NFKC, drop "
                    "default-ignorables); 4) greedy longest-match WordPiece with '##', whole word -> [UNK] "
                    "if unmatched or > 100 UTF-8 bytes.",
        "referenceMismatches": ref_mismatch,
        "tfPathMismatches": tf_mismatch if tf_ids is not None else None,
        "tfPathNote": tf_note,
        "cases": cases,
    }


# ---------------------------------------------------------------------------
def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main(argv=None):
    args = parse_args(argv)
    import keras
    import numpy as np
    import onnxruntime as ort

    import model_def as md

    md.check_backend()
    cfg = data_lib.read_json(os.path.join(args.artifacts, "train_config.json"))
    if args.model is None and cfg["mode"] != "multitask":
        sys.exit("only a multitask model can be exported (the server loads one ONNX file); "
                 "retrain with --mode multitask")
    model_path = args.model or cfg["runs"]["multitask"]["model"]
    out_dir = args.out_dir or os.path.join(args.artifacts, "export")
    work = os.path.join(args.artifacts, "onnx_work")
    os.makedirs(out_dir, exist_ok=True)
    os.makedirs(work, exist_ok=True)
    stale = os.path.join(out_dir, "manifest.json")
    if os.path.exists(stale):
        os.remove(stale)  # never leave a manifest that may not match a new model.onnx

    report_path = os.path.join(args.artifacts, "eval_report.json")
    report = data_lib.read_json(report_path) if os.path.exists(report_path) else None
    if not args.allow_no_go and (report is None or not report.get("go")):
        sys.exit("eval_report.json missing or NO-GO: run evaluate.py, or pass --allow-no-go "
                 "(never install a NO-GO model for real users)")
    calib_path = os.path.join(args.artifacts, "calibration.json")
    if os.path.exists(calib_path):
        temps = data_lib.read_json(calib_path)["temperature"]
    else:
        print("WARNING: calibration.json missing; temperatures default to 1.0")
        temps = {"entity": 1.0, "type": 1.0, "category": 1.0}

    tok = md.load_tokenizer(cfg["backbone"], strip_accents=cfg["strip_accents"])
    settings = md.tokenizer_settings(tok)
    ref = md.make_reference_tokenizer(tok)
    max_length = cfg["max_length"]
    net = keras.saving.load_model(model_path, compile=False)

    # Parity items: validation emails first, then FinEE val, then parity strings.
    splits = data_lib.read_json(cfg.get("splits_file") or os.path.join(args.artifacts, "splits.json"))
    rows = []
    for key, path, src in (("val", cfg["data"].get("emails"), "email"),
                           ("finee_val", cfg["data"].get("finee"), "finee")):
        if path and os.path.exists(path):
            by_id = data_lib.index_by_id(data_lib.load_examples(path, src))
            rows += [by_id[i] for i in splits.get(key, []) if i in by_id]
    texts = [r["text"] for r in rows][: args.parity_examples] or [s for s in PARITY_SAMPLES if s.strip()]
    items = [{"ids": np.asarray(ref.encode(t, max_length)["ids"], np.int32)} for t in texts]
    # Keras' ONNX export requires a model that has been called at least once.
    first = net.predict_on_batch(md.make_batch(items[:1], ref.pad_id, max_length, with_labels=False))
    hidden_dim = int(np.asarray(first["hidden"]).shape[-1])

    fp32 = os.path.join(work, "model_fp32.onnx")
    method, export_errors = export_fp32(net, fp32, args.method, args.opset, work)
    print(f"exported fp32 ONNX via {method}")

    sessions, in_maps, out_maps = {}, {}, {}
    sample = md.make_batch(items[:1], ref.pad_id, max_length, pad_multiple=1, with_labels=False)

    def open_session(tag, path):
        sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
        in_maps[tag] = map_inputs(sess)
        out_maps[tag] = map_outputs(sess, feed_for(sample, in_maps[tag]), hidden_dim)
        sessions[tag] = sess

    open_session("fp32", fp32)
    shipped = fp32
    excluded = 0
    if args.quantize == "int8":
        int8 = os.path.join(work, "model_int8.onnx")
        excluded = quantize_int8(fp32, int8, args.per_channel, work)
        open_session("int8", int8)
        shipped = int8
    ship_tag = "int8" if args.quantize == "int8" else "fp32"

    par, lengths = parity(net, sessions, in_maps, out_maps, items, ref.pad_id, max_length)
    parity_report = {"examples": len(items), "sequence_lengths": lengths, "tolerance": args.parity_tol,
                     "export_method": method, "export_errors": export_errors,
                     "quantize": args.quantize, "per_channel": args.per_channel,
                     "excluded_head_nodes": excluded, "results": par,
                     "inputs": in_maps[ship_tag], "outputs": out_maps[ship_tag]}
    data_lib.write_json(os.path.join(args.artifacts, "parity_report.json"), parity_report)
    for tag, r in par.items():
        print(f"parity {tag}: max|diff| {r['max_abs_diff']}  argmax agreement {r['argmax_agreement']}  "
              f"hidden min cosine {r['hidden_min_cosine']:.5f}")
    if len(lengths) < 2:
        print("WARNING: parity covered a single sequence length; dynamic length not exercised")
    if par[ship_tag]["max_logit_abs_diff"] > args.parity_tol:
        sys.exit(f"PARITY FAILED for {ship_tag}: max logit diff {par[ship_tag]['max_logit_abs_diff']:.4g} > "
                 f"{args.parity_tol}. Try --per-channel, or --quantize none (fp32). No manifest written.")

    # --- write the export directory --------------------------------------
    model_out = os.path.join(out_dir, "model.onnx")
    shutil.copyfile(shipped, model_out)
    with open(os.path.join(out_dir, "vocab.txt"), "w", encoding="utf-8", newline="\n") as f:
        for t in tok.get_vocabulary():
            f.write(t + "\n")
    tp = tokenizer_parity(tok, ref, settings, max_length)
    data_lib.write_json(os.path.join(out_dir, "tokenizer_parity.json"), tp)
    if tp["referenceMismatches"]:
        print(f"WARNING: reference tokenizer differs from KerasHub on {tp['referenceMismatches']} parity strings")
    if tp.get("tfPathMismatches"):
        print(f"WARNING: KerasHub Python and TF paths differ on {tp['tfPathMismatches']} parity strings")

    backbone_slug = os.path.basename(os.path.normpath(cfg["backbone"])).replace(" ", "_")
    im = in_maps[ship_tag]
    om = out_maps[ship_tag]
    manifest = {
        "version": f"txn-encoder-{backbone_slug}-{datetime.date.today().strftime('%Y%m%d')}",
        "onnxFile": "model.onnx",
        "vocabFile": "vocab.txt",
        "lowercase": settings["lowercase"],
        "stripAccents": settings["strip_accents"],
        "maxLength": max_length,
        "dynamicLength": True,
        "specialTokens": dict(SPECIAL_TOKENS),
        "inputs": {"tokenIds": im["token_ids"]["name"], "segmentIds": im["segment_ids"]["name"],
                   "paddingMask": im["padding_mask"]["name"]},
        "inputDtypes": {"tokenIds": im["token_ids"]["dtype"], "segmentIds": im["segment_ids"]["dtype"],
                        "paddingMask": im["padding_mask"]["dtype"]},
        "outputs": {"entityLogits": om["entity_logits"], "typeLogits": om["type_logits"],
                    "categoryLogits": om["category_logits"], "hidden": om["hidden"]},
        "entityLabels": list(BIO_LABELS),
        "typeLabels": list(TYPE_LABELS),
        "categoryLabels": list(CATEGORY_LABELS),
        "temperature": {"entity": float(temps["entity"]), "type": float(temps["type"]),
                        "category": float(temps["category"])},
        "thresholds": dict(DEFAULT_THRESHOLDS),
        "metrics": (report or {}).get("headline", {}),
    }
    data_lib.write_json(os.path.join(out_dir, "manifest.json"), manifest)
    digest = sha256_of(model_out)

    print("\n== export complete ==")
    print(f"  dir:     {os.path.abspath(out_dir)}")
    print(f"  version: {manifest['version']}")
    print(f"  inputs:  {manifest['inputs']} {manifest['inputDtypes']}")
    print(f"  outputs: {manifest['outputs']}")
    print(f"  sha256(model.onnx) = {digest}")
    if report is None or not report.get("go"):
        print("  !! NO-GO model (exported with --allow-no-go): do not install for real users")
    print("\nInstall into the server (PowerShell):")
    print(f"  New-Item -ItemType Directory -Force {INSTALL_DIR}")
    print(f"  Copy-Item {os.path.abspath(out_dir)}\\* {INSTALL_DIR}\\")
    print(f"  $env:GMAIL_MODEL_SHA256 = \"{digest}\"   (or GMAIL_MODEL_SHA256={digest} in the server .env)")
    print("  then restart the server (it pins model.onnx to this sha256).")


if __name__ == "__main__":
    main()
