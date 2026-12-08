"""Single source of truth for every label inventory used by the toolkit.

The ORDER of every list below is part of the model contract: the exported ONNX
model's logits are indexed by these positions and manifest.json repeats them
for the Node server. Never reorder or rename; append-only changes require a
retrain and a new model version.

Pure Python (no TensorFlow / Keras imports) so it can be used by tests and data
preparation scripts.
"""

MAX_LENGTH = 384

# --- Entity (span) types ----------------------------------------------------
ENTITY_TYPES = (
    "TRANSACTION_AMOUNT",
    "AVAILABLE_BALANCE",
    "AVAILABLE_CREDIT_LIMIT",
    "TOTAL_CREDIT_LIMIT",
    "MERCHANT",
    "TRANSACTION_DATE",
    "PAYMENT_METHOD",
    "PAYMENT_CHANNEL",
    "BANK_NAME",
    "CARD_IDENTIFIER",
    "TRANSACTION_REFERENCE",
)

# BIO labels: index 0 is "O", then B-/I- pairs for each type in ENTITY_TYPES order.
BIO_LABELS = ("O",) + tuple(
    f"{prefix}-{etype}" for etype in ENTITY_TYPES for prefix in ("B", "I")
)

# --- Transaction type (sequence classification) -----------------------------
TYPE_LABELS = (
    "EXPENSE",
    "INCOME",
    "REFUND",
    "REVERSAL",
    "FAILED_TRANSACTION",
    "PENDING_TRANSACTION",
    "INVESTMENT",
    "BILL_PAYMENT",
    "STATEMENT",
    "NON_FINANCIAL",
    "MERCHANT_RECEIPT",
)

# --- Spending category (sequence classification) ----------------------------
CATEGORY_LABELS = ("Needs", "Wants", "Food", "Investments", "Others")

# --- Lookup maps -------------------------------------------------------------
ENTITY_TYPE_TO_ID = {t: i for i, t in enumerate(ENTITY_TYPES)}
BIO_TO_ID = {t: i for i, t in enumerate(BIO_LABELS)}
ID_TO_BIO = dict(enumerate(BIO_LABELS))
TYPE_TO_ID = {t: i for i, t in enumerate(TYPE_LABELS)}
ID_TO_TYPE = dict(enumerate(TYPE_LABELS))
CATEGORY_TO_ID = {c: i for i, c in enumerate(CATEGORY_LABELS)}
ID_TO_CATEGORY = dict(enumerate(CATEGORY_LABELS))

NUM_BIO_LABELS = len(BIO_LABELS)  # 23
NUM_TYPES = len(TYPE_LABELS)  # 11
NUM_CATEGORIES = len(CATEGORY_LABELS)  # 5
O_ID = BIO_TO_ID["O"]

# The four "money figure" types the model must never confuse with each other
# (go/no-go gate: confusion among them < 1%).
AMOUNT_LIKE_TYPES = (
    "TRANSACTION_AMOUNT",
    "AVAILABLE_BALANCE",
    "AVAILABLE_CREDIT_LIMIT",
    "TOTAL_CREDIT_LIMIT",
)

# Which transaction types carry a spending category (see LABELING_GUIDE.md).
CATEGORY_REQUIRED_TYPES = frozenset({"EXPENSE", "MERCHANT_RECEIPT", "INVESTMENT"})
CATEGORY_OPTIONAL_TYPES = frozenset(
    {"PENDING_TRANSACTION", "REFUND", "REVERSAL", "FAILED_TRANSACTION"}
)
CATEGORY_NOT_APPLICABLE_TYPES = frozenset(
    {"INCOME", "BILL_PAYMENT", "STATEMENT", "NON_FINANCIAL"}
)

# --- Model I/O contract ------------------------------------------------------
INPUT_NAMES = ("token_ids", "segment_ids", "padding_mask")
# padding_mask is fed as int32 (1 = real token, 0 = padding); the KerasHub
# backbones declare their own padding_mask Input as int32.
INPUT_DTYPE = "int32"
OUTPUT_NAMES = ("entity_logits", "type_logits", "category_logits", "hidden")

SPECIAL_TOKENS = {"cls": "[CLS]", "sep": "[SEP]", "pad": "[PAD]", "unk": "[UNK]"}
MASK_TOKEN = "[MASK]"

DEFAULT_THRESHOLDS = {
    "typeFloor": 0.5,
    "extractionFloor": 0.4,
    "review": 0.8,
    "knnSimilarity": 0.9,
}

# Go/no-go gates checked by evaluate.py.
GATES = {
    "amount_f1_seen_min": 0.98,
    "amount_f1_unseen_min": 0.93,
    "amount_group_confusion_max": 0.01,  # strict "<"
    "nonfinancial_as_expense_max": 0.005,  # strict "<"
}


def bio_label(prefix, entity_type):
    """Return the BIO label string, e.g. bio_label("B", "MERCHANT")."""
    if prefix == "O":
        return "O"
    if prefix not in ("B", "I") or entity_type not in ENTITY_TYPE_TO_ID:
        raise ValueError(f"bad BIO label parts: {prefix!r}, {entity_type!r}")
    return f"{prefix}-{entity_type}"


def bio_ids_for_type(entity_type):
    """(B id, I id) for an entity type."""
    return BIO_TO_ID[f"B-{entity_type}"], BIO_TO_ID[f"I-{entity_type}"]


def split_bio(label):
    """'B-MERCHANT' -> ('B', 'MERCHANT'); 'O' -> ('O', None)."""
    if label == "O":
        return "O", None
    prefix, _, etype = label.partition("-")
    return prefix, etype


def _self_check():
    assert len(ENTITY_TYPES) == 11 and len(set(ENTITY_TYPES)) == 11
    assert len(BIO_LABELS) == 23 and BIO_LABELS[0] == "O"
    assert BIO_LABELS[1] == "B-TRANSACTION_AMOUNT" and BIO_LABELS[2] == "I-TRANSACTION_AMOUNT"
    assert len(TYPE_LABELS) == 11 and len(set(TYPE_LABELS)) == 11
    assert len(CATEGORY_LABELS) == 5
    covered = CATEGORY_REQUIRED_TYPES | CATEGORY_OPTIONAL_TYPES | CATEGORY_NOT_APPLICABLE_TYPES
    assert covered == set(TYPE_LABELS), "every type needs a category policy"


_self_check()
