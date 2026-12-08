"""(Optional) Zero-shot GLiNER pre-annotation -> Label Studio tasks with predictions.

    pip install gliner                       # optional dependency
    python preannotate.py --input data/raw_scrubbed.jsonl --out data/ls_tasks.json
    python preannotate.py --input data/raw_scrubbed.jsonl --out data/ls_tasks.json --no-model

Input: JSONL, one scrubbed email per line: {"text": "...", "sender_domain": "..."}
(or "from"/"sender" instead of sender_domain). Rows that still fail the
scrubbing check are refused -- scrub first (LABELING_GUIDE.md).

GLiNER runs locally (weights are downloaded once from the Hugging Face Hub; the
email text never leaves the machine). Its spans are only suggestions shown in
Label Studio; a human must review every span, the type and the category.
Pre-annotation is an offline labelling aid and never part of production.
"""

import argparse
import collections
import json
import sys

import align
import data as data_lib
from textutil import normalize_text, registrable_domain, scrub_violations

# Natural-language prompts -> our entity types (GLiNER is prompt-driven).
GLINER_LABELS = {
    "transaction amount": "TRANSACTION_AMOUNT",
    "available balance": "AVAILABLE_BALANCE",
    "available credit limit": "AVAILABLE_CREDIT_LIMIT",
    "total credit limit": "TOTAL_CREDIT_LIMIT",
    "merchant or payee name": "MERCHANT",
    "transaction date": "TRANSACTION_DATE",
    "payment method": "PAYMENT_METHOD",
    "payment channel": "PAYMENT_CHANNEL",
    "bank name": "BANK_NAME",
    "masked card or account number": "CARD_IDENTIFIER",
    "transaction reference number": "TRANSACTION_REFERENCE",
}


def chunk_text(text, max_chars=1200):
    """Split on line boundaries into (offset, chunk) pieces GLiNER can handle
    (its encoder window is a few hundred words)."""
    chunks, start = [], 0
    while start < len(text):
        end = min(len(text), start + max_chars)
        if end < len(text):
            nl = text.rfind("\n", start, end)
            sp = text.rfind(" ", start, end)
            cut = nl if nl > start else sp
            if cut > start:
                end = cut + 1
        chunks.append((start, text[start:end]))
        start = end
    return chunks


def resolve_overlaps(spans):
    """Keep the highest-scoring span among overlapping ones."""
    out = []
    for sp in sorted(spans, key=lambda s: -s["score"]):
        if all(sp["end"] <= o["start"] or sp["start"] >= o["end"] for o in out):
            out.append(sp)
    return sorted(out, key=lambda s: s["start"])


def load_gliner(name):
    try:
        from gliner import GLiNER  # optional dependency, imported lazily
    except ImportError:
        sys.exit(
            "GLiNER is not installed (it is optional).\n"
            "  pip install gliner\n"
            "or run with --no-model to create Label Studio tasks without predictions."
        )
    return GLiNER.from_pretrained(name)


def predict_spans(model, text, threshold):
    found = []
    prompts = list(GLINER_LABELS)
    for offset, chunk in chunk_text(text):
        # GLiNER API: predict_entities(text, labels, threshold=...) -> list of
        # {"start", "end", "text", "label", "score"} with character offsets.
        for ent in model.predict_entities(chunk, prompts, threshold=threshold):
            etype = GLINER_LABELS.get(ent.get("label"))
            if etype is None:
                continue
            found.append({"start": offset + int(ent["start"]), "end": offset + int(ent["end"]),
                          "label": etype, "score": float(ent.get("score", 0.0))})
    found = resolve_overlaps(found)
    clean, _ = align.validate_spans(text, found)  # drop suggestions that cut words
    scores = {(s["start"], s["end"], s["label"]): s["score"] for s in found}
    return [dict(s, score=scores.get((s["start"], s["end"], s["label"]), 0.0)) for s in clean]


def to_task(text, domain, spans, model_version):
    task = {"data": {"text": text, "sender_domain": domain}}
    if model_version is not None:
        result = [
            {
                "from_name": "entities",
                "to_name": "text",
                "type": "labels",
                "value": {"start": s["start"], "end": s["end"], "text": text[s["start"]:s["end"]],
                          "labels": [s["label"]]},
                "score": s["score"],
            }
            for s in spans
        ]
        avg = sum(s["score"] for s in spans) / len(spans) if spans else 0.0
        task["predictions"] = [{"model_version": model_version, "score": avg, "result": result}]
    return task


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", required=True, help="JSONL of scrubbed emails")
    ap.add_argument("--out", default="data/ls_tasks.json")
    ap.add_argument("--model", default="urchade/gliner_medium-v2.1",
                    help="GLiNER checkpoint (check its license before use)")
    ap.add_argument("--threshold", type=float, default=0.4)
    ap.add_argument("--no-model", action="store_true", help="only build tasks, no predictions")
    args = ap.parse_args(argv)

    rows = data_lib.read_jsonl(args.input)
    model = None if args.no_model else load_gliner(args.model)
    version = None if args.no_model else f"gliner:{args.model}"
    stats = collections.Counter()
    tasks = []
    for i, row in enumerate(rows):
        text = row.get("text")
        if not isinstance(text, str) or not text.strip():
            stats["no_text"] += 1
            continue
        text = normalize_text(text)
        problems = scrub_violations(text)
        if problems:
            stats["refused_not_scrubbed"] += 1
            print(f"row {i}: refused, not scrubbed ({', '.join(problems)})", file=sys.stderr)
            continue
        domain = registrable_domain(row.get("sender_domain") or row.get("from") or row.get("sender") or "")
        spans = predict_spans(model, text, args.threshold) if model is not None else []
        stats["tasks"] += 1
        stats["predicted_spans"] += len(spans)
        tasks.append(to_task(text, domain, spans, version))
    data_lib.write_json(args.out, tasks)
    print(json.dumps(dict(stats), indent=2))
    print(f"wrote {args.out}: import it in Label Studio (Import -> upload file).")


if __name__ == "__main__":
    main()
