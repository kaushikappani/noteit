"""Text helpers shared by data preparation scripts. Pure Python (stdlib only).

normalize_text() is part of the train/serve contract: every training text goes
through it, and the Node server must apply the identical mapping to email text
before tokenizing (see README "Server-side text contract").
"""

import re
import unicodedata

# ---------------------------------------------------------------------------
# Whitespace normalization (length preserving, so character spans stay valid)
# ---------------------------------------------------------------------------
# Why: the KerasHub WordPiece pre-tokenizer splits only on ASCII whitespace
# ([ \t\n\r\f]) plus Unicode Cc/Cf characters. A NO-BREAK SPACE (U+00A0, very
# common in HTML e-mails as &nbsp;) is *not* a split point; it survives into
# the word, gets NFKC-folded into a plain space during lowercasing, and the
# whole word then becomes [UNK]. Mapping every Unicode space separator to an
# ASCII space before tokenization avoids that. Each character maps to exactly
# one character, so offsets are unchanged.


def _normalize_char(ch):
    cat = unicodedata.category(ch)
    if cat == "Zs":
        return " "
    if cat in ("Zl", "Zp"):
        return "\n"
    return ch


def normalize_text(text):
    """Map Unicode space separators (Zs) to ' ' and line/paragraph separators
    (Zl/Zp) to '\\n'. Length-preserving: len(out) == len(text)."""
    if text.isascii():
        return text
    return "".join(_normalize_char(c) for c in text)


# ---------------------------------------------------------------------------
# Scrubbing checks (personal data must be removed before data enters training)
# ---------------------------------------------------------------------------
LONG_DIGIT_RUN_RE = re.compile(r"\d{9,}")
EMAIL_ADDRESS_RE = re.compile(
    r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)+"
)
# 16-digit card numbers written in groups, e.g. "4111 1111 1111 1111".
GROUPED_CARD_RE = re.compile(r"(?<!\d)\d{4}[ \-]\d{4}[ \-]\d{4}[ \-]\d{4}(?!\d)")
# Indian mobile numbers written with spaces, e.g. "+91 98765 43210".
GROUPED_MOBILE_RE = re.compile(r"(?:\+?91[ \-]?)?(?<!\d)[6-9]\d{4}[ \-]\d{5}(?!\d)")


def scrub_violations(text):
    """Return a list of reasons why `text` is not considered scrubbed.

    Empty list == passes. This is a safety net, not a scrubber: it cannot find
    personal names, so human review per LABELING_GUIDE.md is still required.
    """
    problems = []
    if LONG_DIGIT_RUN_RE.search(text):
        problems.append("long_digit_run")
    if EMAIL_ADDRESS_RE.search(text):
        problems.append("email_address")
    if GROUPED_CARD_RE.search(text):
        problems.append("grouped_card_number")
    if GROUPED_MOBILE_RE.search(text):
        problems.append("grouped_mobile_number")
    return problems


def mask_long_digit_runs(text, keep_last=4, mask_char="X"):
    """Length-preserving helper for scrubbing: '549264265572' -> 'XXXXXXXX5572'.

    Applies to every run of >= 9 digits (account numbers, UPI/IMPS references,
    phone numbers). Use it while scrubbing, before importing into Label Studio.
    """

    def _mask(m):
        s = m.group(0)
        return mask_char * (len(s) - keep_last) + s[-keep_last:]

    return LONG_DIGIT_RUN_RE.sub(_mask, text)


# ---------------------------------------------------------------------------
# Sender domain (grouping key for leave-banks-out evaluation)
# ---------------------------------------------------------------------------
_SECOND_LEVEL_SUFFIXES = {
    "co.in", "net.in", "org.in", "firm.in", "gen.in", "ind.in", "ac.in",
    "edu.in", "res.in", "gov.in", "co.uk", "org.uk", "com.au", "com.sg",
}


def registrable_domain(value):
    """'Alerts <alerts@InfoAlerts.hdfcbank.net>' -> 'hdfcbank.net';
    'sbi.co.in' -> 'sbi.co.in'. Returns '' when nothing usable is found."""
    if not value:
        return ""
    value = value.strip().lower()
    if "@" in value:
        value = value.rsplit("@", 1)[1]
    value = value.strip(" <>\"'.")
    labels = [p for p in value.split(".") if p]
    if len(labels) < 2:
        return value
    last_two = ".".join(labels[-2:])
    if last_two in _SECOND_LEVEL_SUFFIXES and len(labels) >= 3:
        return ".".join(labels[-3:])
    return last_two


def ascii_letter_ratio(text):
    """Share of alphabetic characters that are ASCII (1.0 for no letters)."""
    letters = [c for c in text if c.isalpha()]
    if not letters:
        return 1.0
    return sum(1 for c in letters if c.isascii()) / len(letters)
