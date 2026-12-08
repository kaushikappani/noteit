"""Convert a Label Studio JSON export into training JSONL (all heads labelled).

    python prepare_emails.py --input exports/project-1.json [more.json ...]
    python prepare_emails.py --input exports/*.json --mlm-out data/emails_mlm.txt

Input: Label Studio "JSON" export (Export -> JSON, not JSON-MIN) of a project
using the labelling config in LABELING_GUIDE.md. Each task's data must hold
`text` (scrubbed email body) and `sender_domain` (or `from` / `sender`).

Only the developer's own exported emails and emails donated directly by
consenting people may be used. Emails of app users (Gmail data accessed via
the product) must NEVER be fed into this script.

A task is REFUSED (reported, not written) when:
  * the text still looks unscrubbed: a run of >= 9 digits, an e-mail address,
    a grouped card / mobile number (textutil.scrub_violations);
  * spans are invalid (outside text, splitting a word, overlapping, unknown
    label, text mismatch that cannot be repaired);
  * transaction type is missing, or a category is missing for a type that
    requires one (EXPENSE, MERCHANT_RECEIPT, INVESTMENT).
Pure Python.
"""

import argparse
import collections
import datetime
import json
import re
import sys

import align
import data as data_lib
from labels import (
    CATEGORY_LABELS,
    CATEGORY_NOT_APPLICABLE_TYPES,
    CATEGORY_REQUIRED_TYPES,
    ENTITY_TYPES,
    TYPE_LABELS,
)
from textutil import normalize_text, registrable_domain, scrub_violations

# Control names used in the Label Studio config (LABELING_GUIDE.md).
ENTITY_FROM_NAME = "entities"
TYPE_FROM_NAME = "txn_type"
CATEGORY_FROM_NAME = "category"


def utf16_to_codepoint_index(text, u16_index):
    """Label Studio computes offsets in the browser (UTF-16 code units). Map to
    a Python str index, or None if the index falls inside a surrogate pair."""
    units = 0
    for i, ch in enumerate(text):
        if units == u16_index:
            return i
        units += 2 if ord(ch) > 0xFFFF else 1
        if units > u16_index:
            return None
    return len(text) if units == u16_index else None


def resolve_offsets(text, start, end, expected):
    """Return (start, end) such that text[start:end] == expected, repairing
    UTF-16 offsets or small drifts; None when it cannot be repaired."""
    if not isinstance(start, int) or not isinstance(end, int):
        return None
    if expected is None:
        return (start, end) if 0 <= start < end <= len(text) else None
    expected = normalize_text(expected)
    if text[start:end] == expected:
        return start, end
    s2, e2 = utf16_to_codepoint_index(text, start), utf16_to_codepoint_index(text, end)
    if s2 is not None and e2 is not None and text[s2:e2] == expected:
        return s2, e2
    best = None
    for m in re.finditer(re.escape(expected), text):
        if best is None or abs(m.start() - start) < abs(best[0] - start):
            best = (m.start(), m.end())
    if best is not None and abs(best[0] - start) <= 5:
        return best
    return None


def pick_annotation(task):
    """Latest non-cancelled annotation (ground_truth preferred)."""
    anns = [a for a in task.get("annotations") or [] if not a.get("was_cancelled")]
    if not anns:
        return None, 0
    gt = [a for a in anns if a.get("ground_truth")]
    pool = gt or anns
    pool = sorted(pool, key=lambda a: (a.get("updated_at") or a.get("created_at") or "", a.get("id") or 0))
    return pool[-1], len(anns)


def parse_result(result, text):
    """Label Studio result list -> (spans, types, categories, errors)."""
    spans, types, cats, errors = [], [], [], []
    for item in result or []:
        kind, name, value = item.get("type"), item.get("from_name"), item.get("value") or {}
        if kind == "labels" and name == ENTITY_FROM_NAME:
            labels = value.get("labels") or []
            if len(labels) != 1:
                errors.append(f"span with {len(labels)} labels (need exactly 1)")
                continue
            fixed = resolve_offsets(text, value.get("start"), value.get("end"), value.get("text"))
            if fixed is None:
                errors.append(f"span {labels[0]}: offsets do not match text {value.get('text')!r}")
                continue
            spans.append({"start": fixed[0], "end": fixed[1], "label": labels[0]})
        elif kind == "choices" and name == TYPE_FROM_NAME:
            types.extend(value.get("choices") or [])
        elif kind == "choices" and name == CATEGORY_FROM_NAME:
            cats.extend(value.get("choices") or [])
    return spans, types, cats, errors


def convert_task(task, text_key="text"):
    """-> (example | None, reason, details: list[str], warnings: list[str])."""
    d = task.get("data") or {}
    text = d.get(text_key)
    if not isinstance(text, str) or not text.strip():
        return None, "no_text", [], []
    text = normalize_text(text)
    scrub = scrub_violations(text)
    if scrub:
        return None, "not_scrubbed", scrub, []
    domain = registrable_domain(d.get("sender_domain") or d.get("from") or d.get("sender") or "")
    if not domain:
        return None, "no_sender_domain", [], []
    ann, _ = pick_annotation(task)
    if ann is None:
        return None, "unlabelled", [], []
    spans, types, cats, errors = parse_result(ann.get("result"), text)
    if errors:
        return None, "span_errors", errors, []
    clean, verrs = align.validate_spans(text, spans)
    if verrs:
        return None, "span_errors", verrs, []
    if len(types) != 1 or types[0] not in TYPE_LABELS:
        return None, "missing_or_bad_type", [f"types={types}"], []
    txn_type = types[0]
    warnings = []
    if len(cats) > 1 or (cats and cats[0] not in CATEGORY_LABELS):
        return None, "bad_category", [f"categories={cats}"], []
    category = cats[0] if cats else None
    if txn_type in CATEGORY_REQUIRED_TYPES and category is None:
        return None, "missing_category", [f"type {txn_type} requires a category"], []
    if txn_type in CATEGORY_NOT_APPLICABLE_TYPES and category is not None:
        warnings.append(f"category {category} ignored for type {txn_type}")
        category = None
    ex = data_lib.make_example(
        text=text,
        spans=clean,
        type_label=txn_type,
        category=category,
        labelled_entities=list(ENTITY_TYPES),  # emails are exhaustively labelled
        source="email",
        sender_domain=domain,
        ls_task_id=task.get("id"),
    )
    return ex, "kept", [], warnings


def load_tasks(paths):
    tasks = []
    for p in paths:
        with open(p, "r", encoding="utf-8") as f:
            obj = json.load(f)
        if isinstance(obj, dict):
            obj = [obj]
        if not isinstance(obj, list):
            sys.exit(f"{p}: expected a JSON list of tasks (Label Studio 'JSON' export)")
        tasks.extend(obj)
    return tasks


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", nargs="+", required=True, help="Label Studio JSON export file(s)")
    ap.add_argument("--out", default="data/emails.jsonl")
    ap.add_argument("--report", default="data/emails_report.json")
    ap.add_argument("--text-key", default="text")
    ap.add_argument("--mlm-out", default=None,
                    help="also write every scrubbed task text (labelled or not) for MLM pretraining")
    args = ap.parse_args(argv)

    tasks = load_tasks(args.input)
    reasons = collections.Counter()
    refused, warnings_all, kept, seen = [], [], [], set()
    mlm_texts, mlm_seen = [], set()
    for task in tasks:
        ex, reason, details, warns = convert_task(task, args.text_key)
        tid = task.get("id")
        if reason not in ("no_text", "not_scrubbed") and args.mlm_out:
            t = " ".join(normalize_text(task["data"][args.text_key]).split())
            if t not in mlm_seen:
                mlm_seen.add(t)
                mlm_texts.append(t)
        if ex is None:
            reasons[reason] += 1
            # details never contain text of unscrubbed tasks (only reason codes).
            refused.append({"task_id": tid, "reason": reason, "details": details})
            continue
        if ex["text"] in seen:
            reasons["duplicate"] += 1
            continue
        seen.add(ex["text"])
        kept.append(ex)
        reasons["kept"] += 1
        warnings_all.extend({"task_id": tid, "warning": w} for w in warns)

    data_lib.write_jsonl(args.out, kept)
    if args.mlm_out:
        with open(args.mlm_out, "w", encoding="utf-8", newline="\n") as f:
            for t in mlm_texts:
                f.write(t + "\n")
    domains = collections.Counter(ex["sender_domain"] for ex in kept)
    report = {
        "created": datetime.datetime.now().isoformat(timespec="seconds"),
        "inputs": args.input,
        "tasks": len(tasks),
        "kept": len(kept),
        "reasons": dict(reasons.most_common()),
        "sender_domains": dict(domains.most_common()),
        "kept_summary": data_lib.summarize(kept),
        "refused": refused,
        "warnings": warnings_all,
    }
    data_lib.write_json(args.report, report)
    print(json.dumps({k: report[k] for k in ("tasks", "kept", "reasons", "sender_domains")}, indent=2))
    if refused:
        print(f"{len(refused)} task(s) refused -- see {args.report} and fix them in Label Studio.")
    if len(domains) < 3:
        print("WARNING: fewer than 3 sender domains; leave-banks-out evaluation will be weak.")
    print(f"wrote {args.out} ({len(kept)} rows)")


if __name__ == "__main__":
    main()
