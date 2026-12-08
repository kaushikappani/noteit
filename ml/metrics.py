"""Evaluation metrics, implemented from scratch. Pure Python except the
temperature fit (numpy, imported lazily).

Entity metrics follow seqeval's default (conlleval) mode: chunks are decoded
from BIO tags and a prediction counts as correct only when type, start and end
all match exactly.
"""

import math

from align import bio_to_spans
from labels import AMOUNT_LIKE_TYPES, ENTITY_TYPES, GATES


def _prf(tp, fp, fn):
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    f = 2 * p * r / (p + r) if p + r else 0.0
    return p, r, f


# ---------------------------------------------------------------------------
# Entities
# ---------------------------------------------------------------------------
def entity_prf(gold_seqs, pred_seqs, types=ENTITY_TYPES, extra_fn=None):
    """Exact-match span P/R/F1 per entity type + micro average.

    gold_seqs / pred_seqs: lists of BIO tag lists (None == ignored position).
    extra_fn: optional {type: count} of gold spans the model could not see
      (e.g. truncated beyond max_length); counted as false negatives.
    """
    counts = {t: {"tp": 0, "fp": 0, "fn": 0} for t in types}
    for gold, pred in zip(gold_seqs, pred_seqs):
        if len(gold) != len(pred):
            raise ValueError("gold/pred length mismatch")
        g = set(bio_to_spans(gold))
        p = set(bio_to_spans(pred))
        for span in g & p:
            if span[0] in counts:
                counts[span[0]]["tp"] += 1
        for span in p - g:
            if span[0] in counts:
                counts[span[0]]["fp"] += 1
        for span in g - p:
            if span[0] in counts:
                counts[span[0]]["fn"] += 1
    for t, n in (extra_fn or {}).items():
        if t in counts:
            counts[t]["fn"] += n
    per_type = {}
    tot = {"tp": 0, "fp": 0, "fn": 0}
    for t in types:
        c = counts[t]
        p, r, f = _prf(c["tp"], c["fp"], c["fn"])
        per_type[t] = {"precision": p, "recall": r, "f1": f,
                       "support": c["tp"] + c["fn"], **c}
        for k in tot:
            tot[k] += c[k]
    p, r, f = _prf(tot["tp"], tot["fp"], tot["fn"])
    return {"per_type": per_type,
            "micro": {"precision": p, "recall": r, "f1": f, "support": tot["tp"] + tot["fn"]}}


def amount_group_confusion(gold_seqs, pred_seqs, group=AMOUNT_LIKE_TYPES):
    """Confusion among the money-figure types.

    For each gold span whose type is in `group`, find the predicted span (also
    in `group`) with the largest token overlap. Row = gold type, column =
    predicted type or "MISSED". confusion_rate = gold spans whose best match has
    a DIFFERENT group type / all gold group spans. (Misses are reported but are
    recall errors, not confusions.)
    """
    cols = tuple(group) + ("MISSED",)
    matrix = {g: {c: 0 for c in cols} for g in group}
    for gold, pred in zip(gold_seqs, pred_seqs):
        gspans = [s for s in bio_to_spans(gold) if s[0] in group]
        pspans = [s for s in bio_to_spans(pred) if s[0] in group]
        for gt, gs, ge in gspans:
            best, best_ov = None, 0
            for pt, ps, pe in pspans:
                ov = min(ge, pe) - max(gs, ps)
                if ov > best_ov:
                    best, best_ov = pt, ov
            matrix[gt][best or "MISSED"] += 1
    total = sum(sum(row.values()) for row in matrix.values())
    confused = sum(matrix[g][c] for g in group for c in group if c != g)
    return {"matrix": matrix, "total_gold": total, "confused": confused,
            "confusion_rate": confused / total if total else 0.0}


# ---------------------------------------------------------------------------
# Sequence classification
# ---------------------------------------------------------------------------
def classification_report(gold, pred, labels):
    """Accuracy, macro-F1 (over labels present in gold or pred), per-class
    P/R/F1/support and a confusion matrix {gold: {pred: count}}."""
    if len(gold) != len(pred):
        raise ValueError("gold/pred length mismatch")
    n = len(gold)
    present = [l for l in labels if l in set(gold) | set(pred)]
    per = {}
    for l in present:
        tp = sum(1 for g, p in zip(gold, pred) if g == l and p == l)
        fp = sum(1 for g, p in zip(gold, pred) if g != l and p == l)
        fn = sum(1 for g, p in zip(gold, pred) if g == l and p != l)
        p_, r_, f_ = _prf(tp, fp, fn)
        per[l] = {"precision": p_, "recall": r_, "f1": f_, "support": tp + fn}
    confusion = {g: {} for g in labels if g in set(gold)}
    for g, p in zip(gold, pred):
        confusion[g][p] = confusion[g].get(p, 0) + 1
    return {
        "n": n,
        "accuracy": sum(1 for g, p in zip(gold, pred) if g == p) / n if n else 0.0,
        "macro_f1": sum(v["f1"] for v in per.values()) / len(per) if per else 0.0,
        "per_class": per,
        "confusion": confusion,
    }


def rate_predicted_as(gold, pred, gold_label, pred_label):
    """Share of examples with gold == gold_label predicted as pred_label."""
    idx = [i for i, g in enumerate(gold) if g == gold_label]
    if not idx:
        return 0.0, 0
    hits = sum(1 for i in idx if pred[i] == pred_label)
    return hits / len(idx), len(idx)


# ---------------------------------------------------------------------------
# Calibration
# ---------------------------------------------------------------------------
def softmax(row, temperature=1.0):
    m = max(row)
    exps = [math.exp((x - m) / temperature) for x in row]
    s = sum(exps)
    return [e / s for e in exps]


def expected_calibration_error(probs, labels, n_bins=15):
    """Top-label ECE with equal-width confidence bins.

    probs: list of probability rows; labels: list of gold indices.
    """
    n = len(labels)
    if n == 0:
        return 0.0
    bins = [[0, 0.0, 0.0] for _ in range(n_bins)]  # count, sum_conf, sum_correct
    for row, y in zip(probs, labels):
        pred = max(range(len(row)), key=row.__getitem__)
        conf = row[pred]
        b = min(int(conf * n_bins), n_bins - 1)
        bins[b][0] += 1
        bins[b][1] += conf
        bins[b][2] += 1.0 if pred == y else 0.0
    return sum(abs(s_conf - s_corr) for cnt, s_conf, s_corr in bins if cnt) / n


def fit_temperature(logits, labels, lo=0.05, hi=20.0, iters=60):
    """Temperature T minimizing NLL of softmax(logits / T) (golden-section
    search on log T). logits: array-like [N, C]; labels: [N] int. Uses numpy."""
    import numpy as np

    z = np.asarray(logits, dtype=np.float64)
    y = np.asarray(labels, dtype=np.int64)
    if z.ndim != 2 or len(z) == 0:
        return 1.0

    def nll(log_t):
        t = math.exp(log_t)
        s = z / t
        s = s - s.max(axis=1, keepdims=True)
        lse = np.log(np.exp(s).sum(axis=1))
        return float(np.mean(lse - s[np.arange(len(y)), y]))

    a, b = math.log(lo), math.log(hi)
    gr = (math.sqrt(5) - 1) / 2
    c, d = b - gr * (b - a), a + gr * (b - a)
    fc, fd = nll(c), nll(d)
    for _ in range(iters):
        if fc < fd:
            b, d, fd = d, c, fc
            c = b - gr * (b - a)
            fc = nll(c)
        else:
            a, c, fc = c, d, fd
            d = a + gr * (b - a)
            fd = nll(d)
    return float(math.exp((a + b) / 2))


def apply_temperature(logits, temperature):
    """Softmax rows of a numpy [N, C] array at a temperature -> list of lists."""
    import numpy as np

    s = np.asarray(logits, dtype=np.float64) / float(temperature)
    s = s - s.max(axis=1, keepdims=True)
    p = np.exp(s)
    p = p / p.sum(axis=1, keepdims=True)
    return p.tolist()


# ---------------------------------------------------------------------------
# Go / no-go gates
# ---------------------------------------------------------------------------
def check_gates(values, supports, min_support, gates=GATES):
    """values / supports: dicts keyed by gate name:
      amount_f1_seen, amount_f1_unseen, amount_group_confusion,
      nonfinancial_as_expense (+ optional beats_baseline: bool).
    Returns {"gates": {...}, "go": bool}. A gate without enough support is
    INSUFFICIENT_DATA and blocks GO."""
    spec = {
        "amount_f1_seen": (">=", gates["amount_f1_seen_min"]),
        "amount_f1_unseen": (">=", gates["amount_f1_unseen_min"]),
        "amount_group_confusion": ("<", gates["amount_group_confusion_max"]),
        "nonfinancial_as_expense": ("<", gates["nonfinancial_as_expense_max"]),
    }
    out = {}
    go = True
    for name, (op, thr) in spec.items():
        v = values.get(name)
        n = supports.get(name, 0)
        need = min_support.get(name, 1)
        if v is None or n < need:
            status = "INSUFFICIENT_DATA"
        else:
            ok = v >= thr if op == ">=" else v < thr
            status = "PASS" if ok else "FAIL"
        if status != "PASS":
            go = False
        out[name] = {"value": v, "op": op, "threshold": thr, "support": n,
                     "min_support": need, "status": status}
    if "beats_baseline" in values:
        ok = values["beats_baseline"]
        status = "NOT_EVALUATED" if ok is None else ("PASS" if ok else "FAIL")
        if status == "FAIL":
            go = False
        out["beats_baseline"] = {"value": ok, "status": status}
    return {"gates": out, "go": go}
