"""Character span <-> WordPiece token BIO alignment. Pure Python (no TF).

Conventions
-----------
* A span is {"start": int, "end": int, "label": ENTITY_TYPE}, end exclusive,
  offsets in Python str indices (code points) of the (normalized) text.
* token_offsets is one entry per token of the PACKED sequence: (start, end)
  for word pieces and None for special tokens ([CLS]/[SEP]/[PAD]).
* A token belongs to a span when their character ranges overlap. The first
  overlapping token gets B-<T>; every following overlapping token (later
  sub-tokens of the same word and later words) gets I-<T>.
* Special tokens get tag None => loss weight 0 (masked out).
"""

from labels import (
    AMOUNT_LIKE_TYPES,
    BIO_TO_ID,
    ENTITY_TYPE_TO_ID,
    ENTITY_TYPES,
    ID_TO_BIO,
    O_ID,
    bio_ids_for_type,
    split_bio,
)


def _same_run(a, b):
    """True when a and b belong to the same alphanumeric run (digits or letters)."""
    return (a.isdigit() and b.isdigit()) or (a.isalpha() and b.isalpha())


def validate_spans(text, spans, allowed_types=ENTITY_TYPES):
    """Check and clean spans.

    Returns (clean_spans, errors):
      clean_spans: whitespace-trimmed, de-duplicated, sorted by start; spans with
        errors are excluded.
      errors: human-readable problems. Callers that need fully-labelled data
        (prepare_emails.py) refuse the whole example when errors is non-empty.
    """
    errors = []
    candidates = set()
    n = len(text)
    allowed = set(allowed_types)
    for i, sp in enumerate(spans):
        try:
            start, end, label = sp["start"], sp["end"], sp["label"]
        except (KeyError, TypeError):
            errors.append(f"span[{i}]: needs start/end/label")
            continue
        if type(start) is not int or type(end) is not int:  # noqa: E721 (bools excluded)
            errors.append(f"span[{i}]: start/end must be integers")
            continue
        if label not in allowed:
            errors.append(f"span[{i}]: unknown label {label!r}")
            continue
        if not (0 <= start < end <= n):
            errors.append(f"span[{i}] {label}: offsets [{start},{end}) outside text of length {n}")
            continue
        while start < end and text[start].isspace():
            start += 1
        while end > start and text[end - 1].isspace():
            end -= 1
        if start >= end:
            errors.append(f"span[{i}] {label}: only whitespace")
            continue
        if start > 0 and _same_run(text[start - 1], text[start]):
            errors.append(f"span[{i}] {label}: starts inside a word/number ({text[max(0, start - 3):start + 3]!r})")
            continue
        if end < n and _same_run(text[end - 1], text[end]):
            errors.append(f"span[{i}] {label}: ends inside a word/number ({text[max(0, end - 3):end + 3]!r})")
            continue
        if label in AMOUNT_LIKE_TYPES:
            # A money span must not cut a number: "1,555.44" selected as "1,555".
            if end + 1 < n and text[end] in ".," and text[end + 1].isdigit():
                errors.append(f"span[{i}] {label}: cuts a number at the end ({text[start:end + 3]!r})")
                continue
            if start >= 2 and text[start - 1] in ".," and text[start - 2].isdigit():
                errors.append(f"span[{i}] {label}: cuts a number at the start ({text[start - 3:end]!r})")
                continue
        candidates.add((start, end, label))

    clean = []
    for start, end, label in sorted(candidates):
        if clean and start < clean[-1]["end"]:
            prev = clean[-1]
            errors.append(
                f"overlapping spans {prev['label']}[{prev['start']},{prev['end']}) and {label}[{start},{end})"
            )
            continue
        clean.append({"start": start, "end": end, "label": label})
    return clean, errors


def bio_tags_for_tokens(token_offsets, spans):
    """Assign BIO tags to tokens from character spans.

    Returns (tags, report):
      tags: list (len == len(token_offsets)) of "O" / "B-T" / "I-T", or None for
        special tokens.
      report: {"spans_without_tokens": [span, ...]  (e.g. truncated away),
               "boundary_tokens": int  (token extends past its span's edge, e.g.
                   a whole-word [UNK]),
               "conflicts": int  (token overlapped by two spans; first wins)}
    """
    tags = [None if off is None else "O" for off in token_offsets]
    owner = [None] * len(token_offsets)
    report = {"spans_without_tokens": [], "boundary_tokens": 0, "conflicts": 0}
    ordered = sorted(spans, key=lambda s: (s["start"], s["end"]))
    for si, sp in enumerate(ordered):
        s_start, s_end, label = sp["start"], sp["end"], sp["label"]
        if label not in ENTITY_TYPE_TO_ID:
            raise ValueError(f"unknown entity type {label!r}")
        first = True
        hit = False
        for ti, off in enumerate(token_offsets):
            if off is None:
                continue
            t_start, t_end = off
            if t_start >= s_end or t_end <= s_start:
                continue
            hit = True
            if owner[ti] is not None:
                report["conflicts"] += 1
                continue
            tags[ti] = ("B-" if first else "I-") + label
            owner[ti] = si
            first = False
            if t_start < s_start or t_end > s_end:
                report["boundary_tokens"] += 1
        if not hit:
            report["spans_without_tokens"].append(dict(sp))
    return tags, report


def tags_to_ids(tags):
    """BIO strings -> ids; None (special token) -> -1."""
    return [-1 if t is None else BIO_TO_ID[t] for t in tags]


def ids_to_tags(ids, keep_mask=None):
    """Label ids -> BIO strings. Positions with id < 0, or keep_mask False, -> None."""
    out = []
    for i, x in enumerate(ids):
        if x is None or x < 0 or (keep_mask is not None and not keep_mask[i]):
            out.append(None)
        else:
            out.append(ID_TO_BIO[int(x)])
    return out


def allowed_label_ids(tags, labelled_types):
    """Per-token sets of acceptable label ids, for partial-label training.

    When only some entity types are labelled in an example (FinEE weak labels
    only mark TRANSACTION_AMOUNT), a token outside every labelled span is NOT
    known to be "O": it may belong to an unlabelled type. Its acceptable set is
    therefore {O} plus B-/I- of every unlabelled type, and the loss is
    -log(sum of probabilities over that set). Tokens inside a labelled span have
    exactly one acceptable label. When every type is labelled this reduces to
    ordinary cross-entropy. Special tokens -> None (masked out).
    """
    labelled = set(labelled_types)
    unknown = labelled - set(ENTITY_TYPES)
    if unknown:
        raise ValueError(f"unknown entity types in mask: {sorted(unknown)}")
    free = [O_ID]
    for etype in ENTITY_TYPES:
        if etype not in labelled:
            free.extend(bio_ids_for_type(etype))
    free.sort()
    out = []
    for tag in tags:
        if tag is None:
            out.append(None)
        elif tag == "O":
            out.append(list(free))
        else:
            _, etype = split_bio(tag)
            if etype not in labelled:
                raise ValueError(f"span of type {etype} present but type not marked as labelled")
            out.append([BIO_TO_ID[tag]])
    return out


def bio_to_spans(tags):
    """Decode BIO tags into chunks (type, start_token, end_token_exclusive).

    conlleval semantics: an I-T that does not continue a chunk of type T starts
    a new chunk. None positions behave like "O".
    """
    spans = []
    cur_type, cur_start = None, None
    for i, tag in enumerate(list(tags) + ["O"]):
        if tag is None or tag == "O":
            prefix, etype = "O", None
        else:
            prefix, etype = split_bio(tag)
        if cur_type is not None and (prefix in ("O", "B") or etype != cur_type):
            spans.append((cur_type, cur_start, i))
            cur_type = None
        if prefix == "B" or (prefix == "I" and cur_type is None):
            cur_type, cur_start = etype, i
    return spans


def token_spans_to_char_spans(spans, token_offsets):
    """(type, tok_start, tok_end) -> {"label","start","end"} in characters."""
    out = []
    for etype, ts, te in spans:
        offs = [token_offsets[i] for i in range(ts, te) if token_offsets[i] is not None]
        if not offs:
            continue
        out.append({"label": etype, "start": offs[0][0], "end": offs[-1][1]})
    return out
