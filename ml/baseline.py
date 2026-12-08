"""TF-IDF (word + char n-grams) + LogisticRegression baseline for transaction
type and category, on the same splits as train.py. The transformer must
clearly beat it (evaluate.py turns this into a gate when the report exists).

    python baseline.py                      # email train only
    python baseline.py --include-finee      # + FinEE weak rows (down-weighted)

Uses artifacts/splits.json when present (written by train.py); otherwise
computes the identical deterministic splits with default parameters.
Writes artifacts/baseline_report.json. Needs scikit-learn (no TensorFlow).
"""

import argparse
import os
import sys

import data as data_lib
import metrics as M
from labels import CATEGORY_LABELS, TYPE_LABELS


def build_pipeline():
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import FeatureUnion, Pipeline

    features = FeatureUnion([
        ("word", TfidfVectorizer(analyzer="word", ngram_range=(1, 2), lowercase=True,
                                 token_pattern=r"(?u)\b\w+\b", sublinear_tf=True, min_df=1)),
        ("char", TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 5), lowercase=True,
                                 sublinear_tf=True, min_df=2)),
    ])
    clf = LogisticRegression(max_iter=3000, C=4.0, class_weight="balanced")
    return Pipeline([("features", features), ("clf", clf)])


def run_head(name, label_key, labels, train_rows, test_sets, finee_weight):
    train = [r for r in train_rows if r["masks"][label_key]]
    classes = sorted({r[label_key] for r in train})
    if len(classes) < 2:
        print(f"[{name}] skipped: fewer than 2 classes in training data")
        return None
    pipe = build_pipeline()
    weights = [finee_weight if r["source"] == "finee" else 1.0 for r in train]
    pipe.fit([r["text"] for r in train], [r[label_key] for r in train], clf__sample_weight=weights)
    out = {"train_examples": len(train)}
    for sub, rows in test_sets.items():
        rows = [r for r in rows if r["masks"][label_key]]
        if not rows:
            out[sub] = {"n": 0}
            continue
        gold = [r[label_key] for r in rows]
        pred = list(pipe.predict([r["text"] for r in rows]))
        rep = M.classification_report(gold, pred, list(labels))
        if label_key == "type":
            rate, n = M.rate_predicted_as(gold, pred, "NON_FINANCIAL", "EXPENSE")
            rep["nonfinancial_as_expense"] = {"rate": rate, "support": n}
        out[sub] = rep
        print(f"[{name}:{sub}] n={rep['n']} accuracy={rep['accuracy']:.4f} macro_f1={rep['macro_f1']:.4f}")
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--emails", default="data/emails.jsonl")
    ap.add_argument("--finee", default="data/finee_weak.jsonl")
    ap.add_argument("--artifacts", default="artifacts")
    ap.add_argument("--include-finee", action="store_true")
    ap.add_argument("--finee-weight", type=float, default=0.3)
    ap.add_argument("--seed", type=int, default=13)
    args = ap.parse_args(argv)

    if not os.path.exists(args.emails):
        sys.exit(f"{args.emails} not found: the baseline is evaluated on real emails only")
    emails = data_lib.load_examples(args.emails, "email")
    finee = data_lib.load_examples(args.finee, "finee") if os.path.exists(args.finee) else []
    splits, loaded = data_lib.load_or_make_splits(
        os.path.join(args.artifacts, "splits.json"), emails, finee, seed=args.seed)
    print("splits:", "artifacts/splits.json" if loaded else "computed (defaults)")
    by_id = data_lib.index_by_id(emails, finee)

    def rows(key):
        return [by_id[i] for i in splits.get(key, []) if i in by_id]

    train_rows = rows("train") + (rows("finee_train") if args.include_finee else [])
    test_sets = {"seen": rows("test_seen"), "unseen": rows("test_unseen")}
    test_sets["all"] = test_sets["seen"] + test_sets["unseen"]

    report = {
        "features": "tfidf word(1,2) + char_wb(2,5); LogisticRegression(C=4, balanced)",
        "include_finee": args.include_finee,
        "type": run_head("type", "type", TYPE_LABELS, train_rows, test_sets, args.finee_weight),
        "category": run_head("category", "category", CATEGORY_LABELS, train_rows, test_sets, args.finee_weight),
    }
    path = os.path.join(args.artifacts, "baseline_report.json")
    data_lib.write_json(path, report)
    print(f"wrote {path}")


if __name__ == "__main__":
    main()
