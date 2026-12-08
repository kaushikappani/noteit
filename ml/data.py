"""Dataset schema, I/O, deterministic splits and example encoding. Pure Python.

Example schema (one JSON object per line, produced by prepare_finee.py and
prepare_emails.py):
{
  "id": "email-<sha1(text)[:16]>" | "finee-<...>",
  "text": "...",                                 # normalize_text() applied
  "spans": [{"start": 0, "end": 6, "label": "TRANSACTION_AMOUNT"}],
  "type": "EXPENSE" | null,
  "category": "Food" | null,
  "masks": {"entities": ["TRANSACTION_AMOUNT", ...],  # types exhaustively labelled
            "type": true, "category": false},
  "source": "email" | "finee",
  "sender_domain": "hdfcbank.net"               # email only (leave-banks-out key)
}
"""

import collections
import hashlib
import json
import os
import random
import re

import align
from labels import (
    CATEGORY_LABELS,
    CATEGORY_TO_ID,
    ENTITY_TYPES,
    MAX_LENGTH,
    NUM_BIO_LABELS,
    TYPE_LABELS,
    TYPE_TO_ID,
)

SOURCES = ("email", "finee")


# ---------------------------------------------------------------------------
# I/O
# ---------------------------------------------------------------------------
def read_jsonl(path):
    rows = []
    with open(path, "r", encoding="utf-8") as f:
        for lineno, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError as exc:
                raise ValueError(f"{path}:{lineno}: invalid JSON ({exc})") from exc
    return rows


def write_jsonl(path, rows):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


def write_json(path, obj):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")


def read_json(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def text_id(prefix, text):
    return f"{prefix}-{hashlib.sha1(text.encode('utf-8')).hexdigest()[:16]}"


def file_sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# Schema
# ---------------------------------------------------------------------------
def make_example(text, spans, type_label, category, labelled_entities, source,
                 type_labelled=True, **extra):
    ex = {
        "id": text_id(source, text),
        "text": text,
        "spans": [dict(s) for s in spans],
        "type": type_label,
        "category": category,
        "masks": {
            "entities": list(labelled_entities),
            "type": bool(type_labelled and type_label is not None),
            "category": category is not None,
        },
        "source": source,
    }
    ex.update(extra)
    return ex


def validate_example(ex):
    """Return a list of schema problems (empty == valid)."""
    errs = []
    text = ex.get("text")
    if not isinstance(text, str) or not text.strip():
        return ["text missing/empty"]
    if ex.get("source") not in SOURCES:
        errs.append(f"source must be one of {SOURCES}")
    masks = ex.get("masks")
    if not isinstance(masks, dict):
        return errs + ["masks missing"]
    ents = masks.get("entities")
    if not isinstance(ents, list) or any(e not in ENTITY_TYPES for e in ents):
        errs.append("masks.entities must be a list of entity types")
        ents = []
    if not isinstance(masks.get("type"), bool) or not isinstance(masks.get("category"), bool):
        errs.append("masks.type / masks.category must be booleans")
    if masks.get("type") and ex.get("type") not in TYPE_LABELS:
        errs.append(f"type {ex.get('type')!r} not in TYPE_LABELS")
    if masks.get("category") and ex.get("category") not in CATEGORY_LABELS:
        errs.append(f"category {ex.get('category')!r} not in CATEGORY_LABELS")
    spans = ex.get("spans")
    if not isinstance(spans, list):
        errs.append("spans must be a list")
    else:
        for sp in spans:
            if isinstance(sp, dict) and sp.get("label") not in ents:
                errs.append(f"span label {sp.get('label')!r} not in masks.entities")
        _, span_errs = align.validate_spans(text, spans)
        errs.extend(span_errs)
    if ex.get("source") == "email" and not ex.get("sender_domain"):
        errs.append("email example needs sender_domain")
    return errs


def load_examples(path, source=None, strict=True):
    """Read + validate a JSONL file. strict: raise on the first invalid row."""
    rows = read_jsonl(path)
    good = []
    for i, ex in enumerate(rows):
        if source and ex.get("source") != source:
            raise ValueError(f"{path} row {i}: expected source={source}, got {ex.get('source')}")
        errs = validate_example(ex)
        if errs:
            if strict:
                raise ValueError(f"{path} row {i} ({ex.get('id')}): {errs}")
            continue
        good.append(ex)
    return good


def summarize(rows):
    c = collections.Counter()
    for ex in rows:
        c[f"source:{ex['source']}"] += 1
        if ex["masks"]["type"]:
            c[f"type:{ex['type']}"] += 1
        if ex["masks"]["category"]:
            c[f"category:{ex['category']}"] += 1
        for sp in ex["spans"]:
            c[f"span:{sp['label']}"] += 1
    return dict(sorted(c.items()))


# ---------------------------------------------------------------------------
# Deterministic splits (leave-banks-out for email; FinEE never in test)
# ---------------------------------------------------------------------------
def stable_unit(key, seed):
    """Deterministic pseudo-random number in [0, 1) for a key."""
    digest = hashlib.sha1(f"{seed}:{key}".encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big") / 2.0 ** 64


def make_splits(emails, finee, seed=13, unseen_domain_frac=0.2, val_frac=0.1,
                test_frac=0.1, finee_val_frac=0.02, test_domains=None):
    """Split ids. Per-example assignment depends only on (seed, id), so adding
    data never moves an example between train/val/test_seen; the held-out
    domain set is chosen by share of examples (pin it with test_domains).

    * Email examples from "unseen" sender domains go entirely to test_unseen.
    * Other email examples: test_seen / val / train by per-example hash.
    * FinEE examples: finee_train / finee_val only -- never test.
    """
    domains = sorted({e["sender_domain"] for e in emails})
    if test_domains:
        unseen = sorted(set(test_domains) & set(domains))
    else:
        # Deterministic domain order; hold out domains until ~unseen_domain_frac
        # of the email examples are covered (>= 1 domain, always keep >= 1 seen).
        # The choice can shift as data grows -- lock it with --test-domains.
        counts = collections.Counter(e["sender_domain"] for e in emails)
        ranked = sorted(domains, key=lambda d: stable_unit("domain:" + d, seed))
        target = unseen_domain_frac * len(emails)
        unseen, covered = [], 0
        for d in ranked:
            if len(unseen) >= len(domains) - 1 or (unseen and covered >= target):
                break
            unseen.append(d)
            covered += counts[d]
        unseen.sort()
    unseen_set = set(unseen)
    out = {k: [] for k in ("train", "val", "test_seen", "test_unseen", "finee_train", "finee_val")}
    for e in emails:
        if e["sender_domain"] in unseen_set:
            out["test_unseen"].append(e["id"])
            continue
        u = stable_unit("ex:" + e["id"], seed)
        if u < test_frac:
            out["test_seen"].append(e["id"])
        elif u < test_frac + val_frac:
            out["val"].append(e["id"])
        else:
            out["train"].append(e["id"])
    for f in finee:
        if stable_unit("ex:" + f["id"], seed) < finee_val_frac:
            out["finee_val"].append(f["id"])
        else:
            out["finee_train"].append(f["id"])
    for k in out:
        out[k].sort()
    out["seen_domains"] = sorted(set(domains) - unseen_set)
    out["unseen_domains"] = sorted(unseen_set)
    out["params"] = {
        "seed": seed, "unseen_domain_frac": unseen_domain_frac, "val_frac": val_frac,
        "test_frac": test_frac, "finee_val_frac": finee_val_frac,
        "test_domains": sorted(test_domains) if test_domains else None,
    }
    return out


def index_by_id(*row_lists):
    idx = {}
    for rows in row_lists:
        for r in rows:
            idx[r["id"]] = r
    return idx


def load_or_make_splits(path, emails, finee, **kwargs):
    """Use an existing splits.json when present (ids missing from the data are
    ignored); otherwise compute with make_splits()."""
    if path and os.path.exists(path):
        return read_json(path), True
    return make_splits(emails, finee, **kwargs), False


# ---------------------------------------------------------------------------
# Encoding (text -> token ids + per-token label sets)
# ---------------------------------------------------------------------------
def encode_example(ex, tokenizer, max_length=MAX_LENGTH):
    """Encode one example with a wordpiece.WordPieceTokenizer.

    Returns token ids (with [CLS]/[SEP]), offsets, BIO tags, per-token allowed
    label-id sets (partial labels), per-token weights (0 for special tokens and
    for tokens whose allowed set is "anything"), and head labels (-1 == masked).
    """
    enc = tokenizer.encode(ex["text"], max_length)
    tags, report = align.bio_tags_for_tokens(enc["offsets"], ex["spans"])
    allowed = align.allowed_label_ids(tags, ex["masks"]["entities"])
    weights = [0.0 if a is None or len(a) == NUM_BIO_LABELS else 1.0 for a in allowed]
    # Compact form used by the batcher: gold id per token (-1 special) and the
    # example-level acceptable set for tokens outside labelled spans.
    free = align.allowed_label_ids(["O"], ex["masks"]["entities"])[0]
    masks = ex["masks"]
    return {
        "id": ex["id"],
        "source": ex["source"],
        "sender_domain": ex.get("sender_domain"),
        "token_ids": enc["ids"],
        "offsets": enc["offsets"],
        "truncated": enc["truncated"],
        "tags": tags,
        "gold_ids": align.tags_to_ids(tags),
        "free_label_ids": free,
        "allowed": allowed,
        "token_weight": weights,
        "type_id": TYPE_TO_ID[ex["type"]] if masks["type"] else -1,
        "category_id": CATEGORY_TO_ID[ex["category"]] if masks["category"] else -1,
        "entities_labelled": list(masks["entities"]),
        "align_report": report,
    }


# ---------------------------------------------------------------------------
# Training-time augmentation
# ---------------------------------------------------------------------------
_MASK_RUN_RE = re.compile(r"[Xx*]{4,}")


def augment_reference_digits(ex, rng, prob=0.5):
    """Scrubbing masks long digit runs ('XXXXXXXX5572'), but at inference real
    references are all digits. With probability `prob`, replace runs of >= 4
    mask characters INSIDE TRANSACTION_REFERENCE spans with random digits.
    Length preserving, so spans stay valid. Returns a (possibly) new example."""
    if rng.random() >= prob:
        return ex
    chars = list(ex["text"])
    changed = False
    for sp in ex["spans"]:
        if sp["label"] != "TRANSACTION_REFERENCE":
            continue
        seg = ex["text"][sp["start"]:sp["end"]]
        for m in _MASK_RUN_RE.finditer(seg):
            for i in range(sp["start"] + m.start(), sp["start"] + m.end()):
                chars[i] = str(rng.randrange(10))
                changed = True
    if not changed:
        return ex
    new = dict(ex)
    new["text"] = "".join(chars)
    return new


def sample_finee(finee_ids, n, rng):
    """Random subset of FinEE ids for one epoch (all of them if n >= len)."""
    if n >= len(finee_ids):
        ids = list(finee_ids)
        rng.shuffle(ids)
        return ids
    return rng.sample(list(finee_ids), n)


def new_rng(seed):
    return random.Random(seed)
