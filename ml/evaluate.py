"""Evaluate a trained model on the email-only test sets and check go/no-go gates.

    python evaluate.py                                   # artifacts/model.keras
    python evaluate.py --model artifacts/separate/ner_type/model.keras \
                       --category-model artifacts/separate/category/model.keras \
                       --report-name eval_report_separate.json

Reports (seen-bank = test_seen, unseen-bank = test_unseen, all = both):
  * entity-level exact-span P/R/F1 per type (seqeval/conlleval style, own code);
    gold spans truncated away by max_length count as misses
  * confusion matrix among TRANSACTION_AMOUNT / AVAILABLE_BALANCE /
    AVAILABLE_CREDIT_LIMIT / TOTAL_CREDIT_LIMIT
  * transaction-type macro-F1 (+ per class, confusion), category accuracy
  * ECE before/after temperature scaling; temperatures are fitted per head on
    the email validation set
Gates (labels.GATES): TRANSACTION_AMOUNT F1 >= 0.98 seen / >= 0.93 unseen,
amount<->balance/limit confusion < 1%, NON_FINANCIAL predicted as EXPENSE
< 0.5%, and -- when artifacts/baseline_report.json exists -- beating the
TF-IDF baseline by --baseline-margin. Too little test support => NO-GO.

Writes artifacts/eval_report.json and artifacts/calibration.json.
"""

import argparse
import datetime
import os
import sys

import data as data_lib
import metrics as M
from labels import (
    CATEGORY_LABELS,
    ID_TO_BIO,
    TYPE_LABELS,
)


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--artifacts", default="artifacts")
    ap.add_argument("--model", default=None, help="default: the multitask model from train_config.json")
    ap.add_argument("--category-model", default=None, help="take category logits from this model (separate mode)")
    ap.add_argument("--batch-size", type=int, default=32)
    ap.add_argument("--min-support-spans", type=int, default=50,
                    help="min gold TRANSACTION_AMOUNT spans per seen/unseen gate and for the confusion gate")
    ap.add_argument("--min-support-nonfinancial", type=int, default=100,
                    help="min NON_FINANCIAL test emails for the NON_FINANCIAL->EXPENSE gate")
    ap.add_argument("--baseline-margin", type=float, default=0.02)
    ap.add_argument("--report-name", default="eval_report.json")
    return ap.parse_args(argv)


def predicted_tags(enc, entity_logits):
    tags = []
    for t, gold in enumerate(enc["tags"]):
        tags.append(None if gold is None else ID_TO_BIO[int(entity_logits[t].argmax())])
    return tags


def subset_metrics(encs, preds, temps):
    import numpy as np

    out = {"examples": len(encs)}
    if not encs:
        return out
    gold_tags = [e["tags"] for e in encs]
    pred_tags = [predicted_tags(e, p["entity_logits"]) for e, p in zip(encs, preds)]
    lost = {}
    for e in encs:
        for sp in e["align_report"]["spans_without_tokens"]:
            lost[sp["label"]] = lost.get(sp["label"], 0) + 1
    out["entities"] = M.entity_prf(gold_tags, pred_tags, extra_fn=lost)
    out["entities"]["spans_lost_to_truncation"] = lost
    out["amount_confusion"] = M.amount_group_confusion(gold_tags, pred_tags)

    ti = [i for i, e in enumerate(encs) if e["type_id"] >= 0]
    if ti:
        g = [TYPE_LABELS[encs[i]["type_id"]] for i in ti]
        p = [TYPE_LABELS[int(preds[i]["type_logits"].argmax())] for i in ti]
        out["type"] = M.classification_report(g, p, list(TYPE_LABELS))
        rate, n = M.rate_predicted_as(g, p, "NON_FINANCIAL", "EXPENSE")
        out["nonfinancial_as_expense"] = {"rate": rate, "support": n}
        logits = np.stack([preds[i]["type_logits"] for i in ti])
        labels = [encs[i]["type_id"] for i in ti]
        out["type"]["ece_raw"] = M.expected_calibration_error(M.apply_temperature(logits, 1.0), labels)
        out["type"]["ece_calibrated"] = M.expected_calibration_error(M.apply_temperature(logits, temps["type"]), labels)

    ci = [i for i, e in enumerate(encs) if e["category_id"] >= 0]
    if ci:
        g = [CATEGORY_LABELS[encs[i]["category_id"]] for i in ci]
        p = [CATEGORY_LABELS[int(preds[i]["category_logits"].argmax())] for i in ci]
        out["category"] = M.classification_report(g, p, list(CATEGORY_LABELS))
        logits = np.stack([preds[i]["category_logits"] for i in ci])
        labels = [encs[i]["category_id"] for i in ci]
        out["category"]["ece_raw"] = M.expected_calibration_error(M.apply_temperature(logits, 1.0), labels)
        out["category"]["ece_calibrated"] = M.expected_calibration_error(
            M.apply_temperature(logits, temps["category"]), labels)

    tok_logits, tok_labels = entity_token_rows(encs, preds)
    if len(tok_labels):
        out["entity_token_ece_raw"] = M.expected_calibration_error(M.apply_temperature(tok_logits, 1.0), tok_labels)
        out["entity_token_ece_calibrated"] = M.expected_calibration_error(
            M.apply_temperature(tok_logits, temps["entity"]), tok_labels)
    return out


def entity_token_rows(encs, preds):
    """Token logits/labels where the gold label is unambiguous (singleton set)."""
    import numpy as np

    rows, labels = [], []
    for e, p in zip(encs, preds):
        for t, allowed in enumerate(e["allowed"]):
            if allowed is not None and len(allowed) == 1:
                rows.append(p["entity_logits"][t])
                labels.append(allowed[0])
    return (np.stack(rows) if rows else np.zeros((0, 1))), labels


def fit_temperatures(encs, preds):
    import numpy as np

    temps, notes = {}, {}
    ti = [i for i, e in enumerate(encs) if e["type_id"] >= 0]
    ci = [i for i, e in enumerate(encs) if e["category_id"] >= 0]
    temps["type"] = M.fit_temperature(np.stack([preds[i]["type_logits"] for i in ti]),
                                      [encs[i]["type_id"] for i in ti]) if ti else 1.0
    temps["category"] = M.fit_temperature(np.stack([preds[i]["category_logits"] for i in ci]),
                                          [encs[i]["category_id"] for i in ci]) if ci else 1.0
    rows, labels = entity_token_rows(encs, preds)
    temps["entity"] = M.fit_temperature(rows, labels) if labels else 1.0
    notes.update({"type_n": len(ti), "category_n": len(ci), "entity_tokens_n": len(labels)})
    return temps, notes


def headline(report):
    t = report["test"]

    def get(sub, *path):
        cur = t.get(sub, {})
        for k in path:
            if not isinstance(cur, dict) or k not in cur:
                return None
            cur = cur[k]
        return cur

    return {
        "amountF1Seen": get("seen", "entities", "per_type", "TRANSACTION_AMOUNT", "f1"),
        "amountF1Unseen": get("unseen", "entities", "per_type", "TRANSACTION_AMOUNT", "f1"),
        "amountF1All": get("all", "entities", "per_type", "TRANSACTION_AMOUNT", "f1"),
        "entityMicroF1": get("all", "entities", "micro", "f1"),
        "amountGroupConfusion": get("all", "amount_confusion", "confusion_rate"),
        "nonFinancialAsExpense": get("all", "nonfinancial_as_expense", "rate"),
        "typeMacroF1": get("all", "type", "macro_f1"),
        "typeMacroF1Unseen": get("unseen", "type", "macro_f1"),
        "categoryAccuracy": get("all", "category", "accuracy"),
        "typeEce": get("all", "type", "ece_calibrated"),
        "testExamples": get("all", "examples"),
        "go": report["go"],
        "evaluatedAt": report["created"][:10],
    }


def main(argv=None):
    args = parse_args(argv)
    import keras

    import model_def as md

    md.check_backend()
    cfg_path = os.path.join(args.artifacts, "train_config.json")
    if not os.path.exists(cfg_path):
        sys.exit(f"{cfg_path} not found -- run train.py first")
    cfg = data_lib.read_json(cfg_path)
    splits = data_lib.read_json(cfg.get("splits_file") or os.path.join(args.artifacts, "splits.json"))
    model_path = args.model
    if model_path is None:
        if cfg["mode"] != "multitask":
            sys.exit("train_config is 'separate': pass --model and --category-model explicitly")
        model_path = cfg["runs"]["multitask"]["model"]

    emails = data_lib.load_examples(cfg["data"]["emails"], "email") if cfg["data"].get("emails") else []
    finee = data_lib.load_examples(cfg["data"]["finee"], "finee") if cfg["data"].get("finee") else []
    by_id = data_lib.index_by_id(emails, finee)

    tok = md.load_tokenizer(cfg["backbone"], strip_accents=cfg["strip_accents"])
    ref = md.make_reference_tokenizer(tok)
    net = keras.saving.load_model(model_path, compile=False)
    cat_net = keras.saving.load_model(args.category_model, compile=False) if args.category_model else None

    def run(ids):
        exs = [by_id[i] for i in ids if i in by_id]
        if not exs:
            return [], [], 0
        ok, _ = md.verify_reference_tokenizer(tok, ref, [e["text"] for e in exs])
        exs = [e for e, flag in zip(exs, ok) if flag]
        encs = [data_lib.encode_example(e, ref, cfg["max_length"]) for e in exs]
        items = [md.to_arrays(e) for e in encs]
        preds = md.predict_items(net, items, ref.pad_id, cfg["max_length"], args.batch_size)
        if cat_net is not None:
            cat = md.predict_items(cat_net, items, ref.pad_id, cfg["max_length"], args.batch_size)
            for p, c in zip(preds, cat):
                p["category_logits"] = c["category_logits"]
        return encs, preds, ok.count(False)

    val_ids = splits["val"]
    calib_source = "email_val"
    if not [i for i in val_ids if i in by_id]:
        val_ids, calib_source = splits["finee_val"], "finee_val (no email validation data)"
    val_enc, val_pred, val_drop = run(val_ids)
    temps, calib_notes = fit_temperatures(val_enc, val_pred)
    if calib_source != "email_val":
        temps["entity"] = 1.0  # FinEE has only weak, partial entity labels
    print("temperatures:", temps, f"(fitted on {calib_source})")

    seen_enc, seen_pred, d1 = run(splits["test_seen"])
    unseen_enc, unseen_pred, d2 = run(splits["test_unseen"])
    test = {
        "seen": subset_metrics(seen_enc, seen_pred, temps),
        "unseen": subset_metrics(unseen_enc, unseen_pred, temps),
        "all": subset_metrics(seen_enc + unseen_enc, seen_pred + unseen_pred, temps),
    }

    def amount(sub, key):
        return (test[sub].get("entities", {}).get("per_type", {}).get("TRANSACTION_AMOUNT", {}).get(key))

    values = {
        "amount_f1_seen": amount("seen", "f1"),
        "amount_f1_unseen": amount("unseen", "f1"),
        "amount_group_confusion": test["all"].get("amount_confusion", {}).get("confusion_rate"),
        "nonfinancial_as_expense": test["all"].get("nonfinancial_as_expense", {}).get("rate"),
    }
    supports = {
        "amount_f1_seen": amount("seen", "support") or 0,
        "amount_f1_unseen": amount("unseen", "support") or 0,
        "amount_group_confusion": test["all"].get("amount_confusion", {}).get("total_gold", 0),
        "nonfinancial_as_expense": test["all"].get("nonfinancial_as_expense", {}).get("support", 0),
    }
    min_support = {
        "amount_f1_seen": args.min_support_spans,
        "amount_f1_unseen": args.min_support_spans,
        "amount_group_confusion": args.min_support_spans,
        "nonfinancial_as_expense": args.min_support_nonfinancial,
    }
    baseline = None
    base_path = os.path.join(args.artifacts, "baseline_report.json")
    if os.path.exists(base_path):
        baseline = data_lib.read_json(base_path)
        try:
            b_type = baseline["type"]["all"]["macro_f1"]
            b_cat = baseline["category"]["all"]["accuracy"]
            m_type = test["all"]["type"]["macro_f1"]
            m_cat = test["all"]["category"]["accuracy"]
            values["beats_baseline"] = (m_type >= b_type + args.baseline_margin
                                        and m_cat >= b_cat + args.baseline_margin)
        except (KeyError, TypeError):
            values["beats_baseline"] = None
    else:
        print("NOTE: no baseline_report.json -- run baseline.py to enable the beats-baseline gate")
    gates = M.check_gates(values, supports, min_support)

    report = {
        "created": datetime.datetime.now().isoformat(timespec="seconds"),
        "model": model_path,
        "category_model": args.category_model,
        "backbone": cfg["backbone"],
        "counts": {"val": len(val_enc), "test_seen": len(seen_enc), "test_unseen": len(unseen_enc),
                   "dropped_tokenizer_mismatch": val_drop + d1 + d2},
        "unseen_domains": splits.get("unseen_domains"),
        "calibration": {"temperature": temps, "fitted_on": calib_source, **calib_notes},
        "test": test,
        "gates": gates["gates"],
        "go": gates["go"],
        "baseline": baseline,
    }
    report["headline"] = headline(report)
    data_lib.write_json(os.path.join(args.artifacts, args.report_name), report)
    data_lib.write_json(os.path.join(args.artifacts, "calibration.json"),
                        {"temperature": temps, "fitted_on": calib_source, **calib_notes,
                         "ece": {k: {kk: test["all"].get(k, {}).get(kk) for kk in ("ece_raw", "ece_calibrated")}
                                 for k in ("type", "category")}})

    print("\n== headline ==")
    for k, v in report["headline"].items():
        print(f"  {k:24s} {v}")
    print("\n== gates ==")
    for name, g in gates["gates"].items():
        print(f"  {name:26s} {g['status']:18s} value={g.get('value')} support={g.get('support')}")
    print("\nDECISION:", "GO" if gates["go"] else "NO-GO")


if __name__ == "__main__":
    main()
