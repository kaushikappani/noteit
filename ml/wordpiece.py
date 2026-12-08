"""Pure-Python reference WordPiece tokenizer WITH character offsets.

Why this exists: KerasHub's WordPieceTokenizer (used by ELECTRA/BERT/DistilBERT
presets) returns token ids but no character offsets, and offsets are needed to
turn labelled character spans into per-token BIO labels (align.py). This module
re-implements the KerasHub algorithm step by step and additionally tracks, for
every word piece, the [start, end) range of ORIGINAL text characters it came
from. It doubles as an executable specification for the Node tokenizer.

Mirrored from keras_hub/src/tokenizers/word_piece_tokenizer.py (checked against
v0.31.0, v0.34.0 and master; `pretokenize` / `pretokenize_python`):
  1. strip_accents: NFD normalize, drop combining marks (category Mn)
  2. split: delimiters = ASCII whitespace [ \\t\\n\\r\\f] | Cc | Cf | punctuation
     (ASCII !-/ :-@ [-` {-~ and Unicode P*) | CJK ideographs; whitespace/
     control delimiters are dropped, punctuation and CJK are kept as 1-char words
  3. lowercase: per word, tf_text.case_fold_utf8 == NFKC_Casefold
     (NFKC -> casefold -> NFKC, then drop default-ignorable code points)
     NOTE lowercasing happens AFTER splitting, so e.g. U+00A0 becomes a plain
     space *inside* a word (=> [UNK]); textutil.normalize_text() avoids that.
  4. WordPiece: greedy longest-match-first with "##" suffix pieces; a word that
     cannot be fully matched, or is longer than 100 UTF-8 bytes, becomes a
     single [UNK].
The training scripts verify ids from this implementation against the installed
KerasHub tokenizer on every training text and drop/flag mismatches, so a
divergence in a future KerasHub release cannot silently corrupt labels.

Stdlib only.
"""

import unicodedata
from collections import namedtuple

from labels import MAX_LENGTH, SPECIAL_TOKENS

Token = namedtuple("Token", ["token", "id", "start", "end"])

MAX_BYTES_PER_WORD = 100

# Mirrors keras_hub.src.utils.tensor_utils._DEFAULT_IGNORABLE_RANGES.
_DEFAULT_IGNORABLE_RANGES = (
    (0x00AD, 0x00AD), (0x034F, 0x034F), (0x061C, 0x061C), (0x115F, 0x1160),
    (0x17B4, 0x17B5), (0x180B, 0x180F), (0x200B, 0x200F), (0x202A, 0x202E),
    (0x2060, 0x206F), (0x3164, 0x3164), (0xFE00, 0xFE0F), (0xFEFF, 0xFEFF),
    (0xFFA0, 0xFFA0), (0xFFF0, 0xFFF8), (0x1BCA0, 0x1BCA3), (0x1D173, 0x1D17A),
    (0xE0000, 0xE0FFF),
)

_CJK_RANGES = (
    (0x4E00, 0x9FFF), (0x3400, 0x4DBF), (0x20000, 0x2A6DF), (0x2A700, 0x2B73F),
    (0x2B740, 0x2B81F), (0x2B820, 0x2CEAF), (0xF900, 0xFAFF), (0x2F800, 0x2FA1F),
)


def is_default_ignorable(ch):
    cp = ord(ch)
    return any(lo <= cp <= hi for lo, hi in _DEFAULT_IGNORABLE_RANGES)


def is_cjk(ch):
    cp = ord(ch)
    return any(lo <= cp <= hi for lo, hi in _CJK_RANGES)


def is_dropped_delimiter(ch):
    """Whitespace/control characters that split words and are discarded.
    RE2's \\s is ASCII-only, hence the explicit list."""
    return ch in " \t\n\r\f" or unicodedata.category(ch) in ("Cc", "Cf")


def is_punctuation(ch):
    cp = ord(ch)
    if 0x21 <= cp <= 0x2F or 0x3A <= cp <= 0x40 or 0x5B <= cp <= 0x60 or 0x7B <= cp <= 0x7E:
        return True
    return unicodedata.category(ch).startswith("P")


def casefold_utf8(text):
    """Python equivalent of tf_text.case_fold_utf8 (NFKC_Casefold)."""
    text = unicodedata.normalize("NFKC", text).casefold()
    text = unicodedata.normalize("NFKC", text)
    return "".join(c for c in text if not is_default_ignorable(c))


class WordPieceTokenizer:
    """Reference tokenizer. Construct with the exact vocabulary and flags of the
    KerasHub tokenizer (see model_def.make_reference_tokenizer)."""

    def __init__(
        self,
        vocab,
        lowercase=True,
        strip_accents=True,
        split_on_cjk=True,
        suffix_indicator="##",
        oov_token=SPECIAL_TOKENS["unk"],
        cls_token=SPECIAL_TOKENS["cls"],
        sep_token=SPECIAL_TOKENS["sep"],
        pad_token=SPECIAL_TOKENS["pad"],
    ):
        self.vocab = list(vocab)
        # Same construction as KerasHub (`{token: i for i, token in ...}`).
        self.token_to_id = {t: i for i, t in enumerate(self.vocab)}
        self.lowercase = lowercase
        self.strip_accents = strip_accents
        self.split_on_cjk = split_on_cjk
        self.suffix_indicator = suffix_indicator
        self.oov_token = oov_token
        for tok in (oov_token, cls_token, sep_token, pad_token):
            if tok not in self.token_to_id:
                raise ValueError(f"special token {tok!r} missing from vocabulary")
        self.unk_id = self.token_to_id[oov_token]
        self.cls_id = self.token_to_id[cls_token]
        self.sep_id = self.token_to_id[sep_token]
        self.pad_id = self.token_to_id[pad_token]

    @classmethod
    def from_vocab_file(cls, path, **kwargs):
        # Same parsing as KerasHub's set_vocabulary(): one token per line, rstrip().
        with open(path, "r", encoding="utf-8") as f:
            vocab = [line.rstrip() for line in f]
        return cls(vocab, **kwargs)

    # -- pre-tokenization -------------------------------------------------
    def _pre_chars(self, text):
        """Steps 1: per original char -> list of (char, start, end)."""
        out = []
        for i, ch in enumerate(text):
            if self.strip_accents:
                for d in unicodedata.normalize("NFD", ch):
                    if unicodedata.category(d) != "Mn":
                        out.append((d, i, i + 1))
            else:
                out.append((ch, i, i + 1))
        return out

    def _split(self, chars):
        """Step 2: split into words; each word is a list of (char, start, end)."""
        words, current = [], []
        for item in chars:
            ch = item[0]
            if is_dropped_delimiter(ch):
                if current:
                    words.append(current)
                    current = []
            elif is_punctuation(ch) or (self.split_on_cjk and is_cjk(ch)):
                if current:
                    words.append(current)
                    current = []
                words.append([item])
            else:
                current.append(item)
        if current:
            words.append(current)
        return words

    @staticmethod
    def _lower_word(word):
        """Step 3: NFKC_Casefold the word while keeping per-char offsets.

        Case folding is applied char by char; if that differs from folding the
        whole word (NFKC composition across characters, rare), every output char
        gets the whole word's span instead.
        """
        target = casefold_utf8("".join(c for c, _, _ in word))
        per_char = []
        for ch, s, e in word:
            for f in casefold_utf8(ch):
                per_char.append((f, s, e))
        if "".join(c for c, _, _ in per_char) == target:
            return per_char
        ws, we = word[0][1], word[-1][2]
        return [(c, ws, we) for c in target]

    def pretokenize(self, text):
        """Words as lists of (char, orig_start, orig_end)."""
        words = self._split(self._pre_chars(text))
        if self.lowercase:
            words = [self._lower_word(w) for w in words]
        return [w for w in words if w]

    # -- WordPiece ---------------------------------------------------------
    def _wordpiece(self, word):
        """Step 4 for one word -> list of Token."""
        s = "".join(c for c, _, _ in word)
        w_start = min(x[1] for x in word)
        w_end = max(x[2] for x in word)
        if len(s.encode("utf-8")) > MAX_BYTES_PER_WORD:
            return [Token(self.oov_token, self.unk_id, w_start, w_end)]
        pieces = []
        start = 0
        while start < len(s):
            end = len(s)
            found = None
            while start < end:
                sub = s[start:end]
                if start > 0:
                    sub = self.suffix_indicator + sub
                if sub in self.token_to_id:
                    found = sub
                    break
                end -= 1
            if found is None:
                return [Token(self.oov_token, self.unk_id, w_start, w_end)]
            span = word[start:end]
            pieces.append(
                Token(found, self.token_to_id[found],
                      min(x[1] for x in span), max(x[2] for x in span))
            )
            start = end
        return pieces

    def tokenize_with_offsets(self, text):
        """All word pieces (no special tokens) with original-text offsets."""
        tokens = []
        for word in self.pretokenize(text):
            tokens.extend(self._wordpiece(word))
        return tokens

    def tokenize_ids(self, text):
        return [t.id for t in self.tokenize_with_offsets(text)]

    def encode(self, text, max_length=MAX_LENGTH):
        """[CLS] pieces[:max_length-2] [SEP] with offsets (None for specials).

        Returns dict(ids, tokens, offsets, truncated, num_pieces).
        """
        if max_length < 2:
            raise ValueError("max_length must be >= 2")
        pieces = self.tokenize_with_offsets(text)
        keep = pieces[: max_length - 2]
        ids = [self.cls_id] + [p.id for p in keep] + [self.sep_id]
        toks = [self.vocab[self.cls_id]] + [p.token for p in keep] + [self.vocab[self.sep_id]]
        offsets = [None] + [(p.start, p.end) for p in keep] + [None]
        return {
            "ids": ids,
            "tokens": toks,
            "offsets": offsets,
            "truncated": len(pieces) > len(keep),
            "num_pieces": len(pieces),
        }
