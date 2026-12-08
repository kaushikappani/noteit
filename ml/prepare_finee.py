"""Build weak training labels from the public FinEE dataset (Apache-2.0).

    python prepare_finee.py                       # downloads via `datasets`
    python prepare_finee.py --emit-mlm            # also writes data/finee_mlm.txt
    python prepare_finee.py --input-jsonl train.jsonl valid.jsonl   # local copy

Source: "FinEE Dataset" by Ranjit Behera,
https://huggingface.co/datasets/Ranjit0034/finee-dataset (Apache License 2.0).
We filter and relabel it (see NOTICE). Rows look like
{"messages": [system, user, assistant]}; the bank message is the user content
after the first blank line; the assistant content is JSON
({"amount", "type": "debit"|"credit", "merchant", "category", "language", ...}).

Measured on a 700-row sample: ~13% of amounts are hallucinated (text "Rs.1555"
labelled 1555.44), P2P UPI debits are often labelled "credit", balances /
limits / dates / references are almost never labelled, 31% of categories have
no merchant in the text, 27% of rows are not English. So we keep a row only if:
  * language is "en" (or absent) and the text is ASCII-dominant;
  * the labelled amount occurs EXACTLY once as a number in the text (Indian
    digit grouping such as 1,23,456.00 normalized) -> TRANSACTION_AMOUNT span;
  * the debit/credit label agrees with the verbs in the text;
  * the text is not an OTP / request / advance notice / failure / card-bill /
    statement / promo message (FinEE cannot express those types).
Only TRANSACTION_AMOUNT is marked as labelled; every other entity type is
masked (partial-label loss), so it is never treated as "O".

Regexes here are OFFLINE data-preparation heuristics only; they never ship.
Pure Python; `datasets` is imported lazily only when downloading.
"""

import argparse
import collections
import datetime
import json
import math
import os
import re
import sys
from collections import namedtuple

import data as data_lib
from textutil import ascii_letter_ratio, normalize_text

DATASET_ID = "Ranjit0034/finee-dataset"
DEFAULT_SPLITS = ("train", "validation", "test")

ConvertResult = namedtuple("ConvertResult", ["example", "reason", "mlm_text", "category_reason"])

# ---------------------------------------------------------------------------
# Row parsing
# ---------------------------------------------------------------------------
_BLANK_LINE_RE = re.compile(r"\r?\n[ \t]*\r?\n")


def extract_message_text(user_content):
    """The bank message = user content after the first blank line."""
    if not isinstance(user_content, str):
        return None
    m = _BLANK_LINE_RE.search(user_content)
    if not m:
        return None
    text = user_content[m.end():].strip()
    return text or None


def get_messages(row):
    """-> (user_content, assistant_content) or (None, None)."""
    msgs = row.get("messages") if isinstance(row, dict) else None
    if not isinstance(msgs, list):
        return None, None
    user = next((m.get("content") for m in msgs if isinstance(m, dict) and m.get("role") == "user"), None)
    asst = next((m.get("content") for m in msgs if isinstance(m, dict) and m.get("role") == "assistant"), None)
    return user, asst


def parse_assistant(content):
    """Assistant JSON -> dict (tolerates ```json fences / surrounding text)."""
    if not isinstance(content, str):
        return None
    try:
        obj = json.loads(content)
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        pass
    start, end = content.find("{"), content.rfind("}")
    if 0 <= start < end:
        try:
            obj = json.loads(content[start:end + 1])
            return obj if isinstance(obj, dict) else None
        except json.JSONDecodeError:
            return None
    return None


# ---------------------------------------------------------------------------
# Numbers / amounts
# ---------------------------------------------------------------------------
# A numeric run: digits with optional comma grouping and decimals. Not preceded
# by a digit or by "<digit>." / "<digit>," (so we never start mid-number), but
# may follow letters/punctuation ("Rs.500", "INR500", "XX1234").
_NUM_RUN_RE = re.compile(r"(?<!\d)(?<!\d[.,])\d[\d,]*(?:\.\d+)?")
_GROUPED_RE = re.compile(r"\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?")
_PLAIN_RE = re.compile(r"\d+(?:\.\d+)?")


def find_numbers(text):
    """All numbers in text as (start, end, value). Indian/Western grouping
    ("1,23,456.00", "123,456.00") is collapsed; irregular comma runs such as
    "500,1000" are treated as separate numbers."""
    out = []
    for m in _NUM_RUN_RE.finditer(text):
        s, run = m.start(), m.group(0)
        run = run.rstrip(",")
        e = s + len(run)
        if _GROUPED_RE.fullmatch(run):
            out.append((s, e, float(run.replace(",", ""))))
            continue
        pos = s
        for part in run.split(","):
            if part and _PLAIN_RE.fullmatch(part):
                out.append((pos, pos + len(part), float(part)))
            pos += len(part) + 1
    return out


def parse_amount_label(value):
    """FinEE 'amount' (number or string) -> positive float or None."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        f = float(value)
    elif isinstance(value, str):
        cleaned = re.sub(r"[^\d.]", "", value.replace(",", ""))
        try:
            f = float(cleaned)
        except ValueError:
            return None
    else:
        return None
    if not math.isfinite(f) or f <= 0:
        return None
    return f


def find_amount_spans(text, amount, tol=0.005):
    """Character spans of every number in text equal to `amount`."""
    return [(s, e) for s, e, v in find_numbers(text) if abs(v - amount) < tol]


# ---------------------------------------------------------------------------
# Direction (debit / credit) from verbs
# ---------------------------------------------------------------------------
DEBIT_RE = re.compile(
    r"\b(?:debited|spent|paid|withdrawn|withdrawal|charged|deducted|sent|debit of|"
    r"purchased?|transferred to(?!\s+(?:your|ur)\b))\b",
    re.I,
)
CREDIT_RE = re.compile(
    r"\b(?:credited|received|deposited|refunded|credit of|added to (?:your|ur))\b", re.I
)
REFUND_RE = re.compile(r"\brefund(?:ed)?\b", re.I)


def text_direction(text):
    """'debit' | 'credit' | 'none'. When both kinds of verbs occur (e.g. ICICI
    UPI: 'Acct XX1 debited for Rs 150 ...; JioCinema credited.') the first verb
    -- which describes the account holder's own account -- wins."""
    d = DEBIT_RE.search(text)
    c = CREDIT_RE.search(text)
    if d and not c:
        return "debit"
    if c and not d:
        return "credit"
    if not d and not c:
        return "none"
    return "debit" if d.start() < c.start() else "credit"


# Messages whose real type FinEE's debit/credit labels cannot express.
EXCLUSIONS = tuple(
    (name, re.compile(rx, re.I))
    for name, rx in (
        ("otp", r"\b(?:otp|one[- ]time password|verification code)\b"),
        ("payment_request", r"\b(?:collect request|payment request|requested (?:money|payment)|has requested)\b"),
        ("future_or_due",
         r"\b(?:will|to|shall|would) be (?:auto[- ]?)?(?:debited|deducted|charged|paid|presented|processed)\b"
         r"|\bis due\b|\bdue (?:on|date|by|in)\b|\bscheduled\b|\bupcoming\b|\breminder\b"
         r"|\bplease pay\b|\bminimum (?:amount )?due\b"),
        ("failed_or_reversed",
         r"\b(?:failed|declined|unsuccessful|not successful|could not be (?:processed|completed)"
         r"|reversed|reversal|rejected|insufficient (?:funds|balance))\b"),
        ("card_bill_payment",
         r"\bcredit card (?:bill|dues|outstanding|payment)\b|\bcard (?:bill|dues)\b"
         r"|\btowards (?:your )?(?:\w+ )?credit card\b"
         r"|\bpayment (?:of [^.]{0,40})?(?:has been |is )?received (?:towards|on|for|against) (?:your )?(?:\w+ )?(?:credit )?card\b"),
        ("statement", r"\b(?:statement (?:is|has been) generated|e-?statement|account statement|statement for)\b"),
        ("promotional", r"\b(?:pre-?approved|apply now|limited period|t&c apply|click here to (?:apply|avail)|exclusive offer)\b"),
    )
)


def exclusion_reason(text):
    for name, rx in EXCLUSIONS:
        if rx.search(text):
            return name
    return None


# ---------------------------------------------------------------------------
# Category mapping
# ---------------------------------------------------------------------------
CATEGORY_MAP = {
    "food": "Food",
    "grocery": "Needs",
    "bills": "Needs",
    "healthcare": "Needs",
    "emi": "Needs",
    "transport": "Needs",
    "shopping": "Wants",
    "entertainment": "Wants",
    "travel": "Wants",
    "investment": "Investments",
    "transfer": "Others",
}
DROP_CATEGORY = {"salary", "cashback"}


def _alnum(s):
    return "".join(ch for ch in s.casefold() if ch.isalnum())


def merchant_in_text(merchant, text):
    """Case-insensitive; also matches ignoring spaces/punctuation
    ('Book My Show' ~ 'BookMyShow', 'Netmeds' ~ 'netmeds@icici')."""
    if not isinstance(merchant, str):
        return False
    m = merchant.strip()
    compact = _alnum(m)
    if len(compact) < 3:
        return False
    if m.casefold() in text.casefold():
        return True
    return len(compact) >= 4 and compact in _alnum(text)


def map_category(raw_category, merchant, text, txn_type):
    """-> (category or None, reason). Category is only labelled for EXPENSE
    rows (see LABELING_GUIDE: INCOME has no spending category) and only when
    the merchant string occurs in the text."""
    raw = (raw_category or "").strip().lower() if isinstance(raw_category, str) else ""
    if raw in DROP_CATEGORY:
        return None, "category_salary_cashback_dropped"
    if txn_type != "EXPENSE":
        return None, "category_not_expense"
    if not raw:
        return None, "category_missing"
    if raw not in CATEGORY_MAP:
        return None, "category_unmapped"
    if not merchant_in_text(merchant, text):
        return None, "category_no_merchant"
    return CATEGORY_MAP[raw], "category_kept"


# ---------------------------------------------------------------------------
# One row
# ---------------------------------------------------------------------------
def convert_row(row, min_ascii_ratio=0.95):
    """FinEE row -> ConvertResult(example|None, reason, mlm_text|None, category_reason|None).

    mlm_text is the English message text (usable for MLM pretraining whatever
    the label quality) once the language filters pass.
    """
    user, assistant = get_messages(row)
    if user is None or assistant is None:
        return ConvertResult(None, "bad_messages", None, None)
    text = extract_message_text(user)
    if text is None:
        return ConvertResult(None, "no_message_text", None, None)
    text = normalize_text(text)
    meta = parse_assistant(assistant)
    if meta is None:
        return ConvertResult(None, "bad_json", None, None)
    lang = meta.get("language")
    if lang not in (None, "") and str(lang).strip().lower() not in ("en", "english", "eng"):
        return ConvertResult(None, "non_english", None, None)
    if not any(c.isalpha() for c in text) or ascii_letter_ratio(text) < min_ascii_ratio:
        return ConvertResult(None, "non_ascii", None, None)
    mlm_text = " ".join(text.split())

    amount = parse_amount_label(meta.get("amount"))
    if amount is None:
        return ConvertResult(None, "no_amount", mlm_text, None)
    label_dir = str(meta.get("type") or "").strip().lower()
    if label_dir not in ("debit", "credit"):
        return ConvertResult(None, "bad_type", mlm_text, None)
    excl = exclusion_reason(text)
    if excl:
        return ConvertResult(None, "excluded_" + excl, mlm_text, None)
    spans = find_amount_spans(text, amount)
    if not spans:
        return ConvertResult(None, "amount_not_found", mlm_text, None)
    if len(spans) > 1:
        return ConvertResult(None, "amount_ambiguous", mlm_text, None)
    direction = text_direction(text)
    if direction == "none":
        return ConvertResult(None, "direction_unknown", mlm_text, None)
    if direction != label_dir:
        return ConvertResult(None, "direction_mismatch", mlm_text, None)

    raw_cat = meta.get("category")
    raw_cat_l = raw_cat.strip().lower() if isinstance(raw_cat, str) else ""
    is_refund = raw_cat_l == "refund" or (direction == "credit" and REFUND_RE.search(text) is not None)
    if is_refund and direction == "debit":
        return ConvertResult(None, "refund_conflict", mlm_text, None)
    txn_type = "REFUND" if is_refund else ("EXPENSE" if direction == "debit" else "INCOME")
    category, cat_reason = map_category(raw_cat, meta.get("merchant"), text, txn_type)

    s, e = spans[0]
    ex = data_lib.make_example(
        text=text,
        spans=[{"start": s, "end": e, "label": "TRANSACTION_AMOUNT"}],
        type_label=txn_type,
        category=category,
        labelled_entities=["TRANSACTION_AMOUNT"],
        source="finee",
    )
    return ConvertResult(ex, "kept", mlm_text, cat_reason)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def iter_rows(args):
    if args.input_jsonl:
        for path in args.input_jsonl:
            with open(path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line:
                        yield os.path.basename(path), json.loads(line)
        return
    try:
        import datasets  # lazy: only needed for downloading
    except ImportError:
        sys.exit("`datasets` is not installed: pip install datasets (or pass --input-jsonl)")
    for split in args.splits:
        ds = datasets.load_dataset(DATASET_ID, split=split, revision=args.revision)
        for row in ds:
            yield split, row


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default="data/finee_weak.jsonl")
    ap.add_argument("--report", default="data/finee_report.json")
    ap.add_argument("--emit-mlm", action="store_true", help="also write English texts for MLM pretraining")
    ap.add_argument("--mlm-out", default="data/finee_mlm.txt")
    ap.add_argument("--splits", nargs="+", default=list(DEFAULT_SPLITS))
    ap.add_argument("--revision", default=None, help="pin a dataset commit for reproducibility")
    ap.add_argument("--input-jsonl", nargs="+", help="use local JSONL files instead of downloading")
    ap.add_argument("--limit", type=int, default=0, help="stop after N rows (debugging)")
    ap.add_argument("--min-ascii-ratio", type=float, default=0.95)
    args = ap.parse_args(argv)

    reasons = collections.Counter()
    cat_reasons = collections.Counter()
    by_split = collections.Counter()
    kept, seen_texts = [], set()
    mlm, seen_mlm = [], set()
    total = 0
    for split, row in iter_rows(args):
        total += 1
        by_split[split] += 1
        res = convert_row(row, args.min_ascii_ratio)
        if res.mlm_text and res.mlm_text not in seen_mlm:
            seen_mlm.add(res.mlm_text)
            mlm.append(res.mlm_text)
        if res.example is None:
            reasons[res.reason] += 1
        elif res.example["text"] in seen_texts:
            reasons["duplicate"] += 1
        else:
            seen_texts.add(res.example["text"])
            kept.append(res.example)
            reasons["kept"] += 1
            cat_reasons[res.category_reason] += 1
        if args.limit and total >= args.limit:
            break

    data_lib.write_jsonl(args.out, kept)
    if args.emit_mlm:
        os.makedirs(os.path.dirname(os.path.abspath(args.mlm_out)), exist_ok=True)
        with open(args.mlm_out, "w", encoding="utf-8", newline="\n") as f:
            for t in mlm:
                f.write(t + "\n")

    report = {
        "dataset": DATASET_ID,
        "revision": args.revision,
        "license": "Apache-2.0 (modified: filtered and relabelled; see NOTICE)",
        "created": datetime.datetime.now().isoformat(timespec="seconds"),
        "rows_read": total,
        "rows_by_split": dict(by_split),
        "kept": len(kept),
        "kept_rate": len(kept) / total if total else 0.0,
        "reasons": dict(reasons.most_common()),
        "category_reasons_for_kept": dict(cat_reasons.most_common()),
        "kept_summary": data_lib.summarize(kept),
        "mlm_texts": len(mlm) if args.emit_mlm else None,
    }
    data_lib.write_json(args.report, report)
    print(json.dumps({k: report[k] for k in ("rows_read", "kept", "kept_rate", "reasons", "category_reasons_for_kept")}, indent=2))
    print(f"wrote {args.out} ({len(kept)} rows) and {args.report}")
    if args.emit_mlm:
        print(f"wrote {args.mlm_out} ({len(mlm)} texts)")


if __name__ == "__main__":
    main()
