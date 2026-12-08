"""Keras 3 + KerasHub model definition and TensorFlow data plumbing.

Imports TensorFlow/Keras at import time -- only the training-side scripts
(train.py, evaluate.py, export_onnx.py, pretrain_mlm.py) import this module.

KerasHub API assumptions (checked against keras-hub v0.31-v0.34 sources; see
README "API notes"):
  * keras_hub.models.{Electra,Bert,DistilBert}Backbone.from_preset(name)
  * keras_hub.models.{Electra,Bert,DistilBert}Tokenizer.from_preset(name, **overrides)
    -- extra kwargs override the stored tokenizer config (preset_utils merges
    them into config["config"]).
  * Electra/Bert backbones take {"token_ids","segment_ids","padding_mask"} (all
    int32) and return {"sequence_output","pooled_output"}; DistilBertBackbone
    takes only {"token_ids","padding_mask"} and returns the sequence tensor.
  * The presets' tokenizer.json has lowercase=true, strip_accents=FALSE. We
    override strip_accents=True by default (matches original BERT-uncased
    preprocessing; "café" -> "cafe" instead of [UNK]) -- see --no-strip-accents.
"""

import os

os.environ.setdefault("KERAS_BACKEND", "tensorflow")

import math  # noqa: E402

import keras  # noqa: E402
import keras_hub  # noqa: E402
import numpy as np  # noqa: E402

from labels import (  # noqa: E402
    INPUT_NAMES,
    NUM_BIO_LABELS,
    NUM_CATEGORIES,
    NUM_TYPES,
    O_ID,
)
from wordpiece import WordPieceTokenizer  # noqa: E402

# preset -> (backbone class, tokenizer class, default fine-tuning learning rate)
BACKBONES = {
    "electra_small_discriminator_uncased_en": ("ElectraBackbone", "ElectraTokenizer", 2e-4),
    "bert_small_en_uncased": ("BertBackbone", "BertTokenizer", 1e-4),
    "distil_bert_base_en_uncased": ("DistilBertBackbone", "DistilBertTokenizer", 5e-5),
}
DEFAULT_BACKBONE = "electra_small_discriminator_uncased_en"


def check_backend():
    if keras.backend.backend() != "tensorflow":
        raise SystemExit("Set KERAS_BACKEND=tensorflow (ONNX export goes through tf2onnx).")


# ---------------------------------------------------------------------------
# Backbone / tokenizer loading
# ---------------------------------------------------------------------------
def load_backbone(preset, weights_path=None):
    """Known preset names use their explicit class; anything else (local preset
    directory, hf:// or kaggle:// handle) goes through the generic loader."""
    if preset in BACKBONES:
        backbone = getattr(keras_hub.models, BACKBONES[preset][0]).from_preset(preset)
    else:
        backbone = keras_hub.models.Backbone.from_preset(preset)
    if weights_path:
        # Weights saved by pretrain_mlm.py via backbone.save_weights(...).
        backbone.load_weights(weights_path)
    return backbone


def load_tokenizer(preset, strip_accents=True):
    kwargs = {} if strip_accents is None else {"strip_accents": bool(strip_accents)}
    if preset in BACKBONES:
        return getattr(keras_hub.models, BACKBONES[preset][1]).from_preset(preset, **kwargs)
    return keras_hub.tokenizers.Tokenizer.from_preset(preset, **kwargs)


def tokenizer_settings(tok):
    """Actual (not assumed) tokenizer flags -- these go into manifest.json."""
    return {
        "class": type(tok).__name__,
        "lowercase": bool(getattr(tok, "lowercase", False)),
        "strip_accents": bool(getattr(tok, "strip_accents", False)),
        "split": bool(getattr(tok, "split", True)),
        "split_on_cjk": bool(getattr(tok, "split_on_cjk", True)),
        "suffix_indicator": getattr(tok, "suffix_indicator", "##"),
        "oov_token": getattr(tok, "oov_token", "[UNK]"),
        "special_tokens_in_strings": bool(getattr(tok, "special_tokens_in_strings", False)),
        "vocab_size": int(tok.vocabulary_size()),
    }


def make_reference_tokenizer(tok):
    """Pure-Python tokenizer with offsets configured exactly like `tok`."""
    s = tokenizer_settings(tok)
    if not s["split"] or s["special_tokens_in_strings"]:
        raise ValueError(f"reference tokenizer does not implement these settings: {s}")
    return WordPieceTokenizer(
        tok.get_vocabulary(),
        lowercase=s["lowercase"],
        strip_accents=s["strip_accents"],
        split_on_cjk=s["split_on_cjk"],
        suffix_indicator=s["suffix_indicator"],
        oov_token=s["oov_token"],
    )


def _rows_to_lists(res):
    if hasattr(res, "to_list"):  # tf.RaggedTensor (TF workflow)
        return [[int(x) for x in row] for row in res.to_list()]
    if hasattr(res, "numpy"):
        res = res.numpy()
    if isinstance(res, np.ndarray) and res.dtype != object:
        return [[int(x) for x in row] for row in res.tolist()]
    return [[int(x) for x in np.asarray(keras.ops.convert_to_numpy(row)).reshape(-1)] for row in res]


def keras_hub_ids(tok, texts, chunk=256):
    """Token ids (no special tokens) from the real KerasHub tokenizer.

    Newer KerasHub versions run a pure-Python path eagerly (returns lists);
    older ones return a tf.RaggedTensor. Both are handled."""
    out = []
    for i in range(0, len(texts), chunk):
        out.extend(_rows_to_lists(tok(list(texts[i:i + chunk]))))
    return out


def verify_reference_tokenizer(tok, ref, texts, max_examples=20):
    """Compare reference ids with KerasHub ids. Returns (ok_flags, report)."""
    kh = keras_hub_ids(tok, texts)
    ok, bad = [], []
    for i, (text, ids) in enumerate(zip(texts, kh)):
        mine = ref.tokenize_ids(text)
        same = mine == ids
        ok.append(same)
        if not same and len(bad) < max_examples:
            j = next((k for k, (a, b) in enumerate(zip(mine, ids)) if a != b), min(len(mine), len(ids)))
            bad.append({"index": i, "first_diff_token": j,
                        "reference": ref.vocab[mine[j]] if j < len(mine) else None,
                        "keras_hub": ref.vocab[ids[j]] if j < len(ids) else None})
    n_bad = ok.count(False)
    return ok, {"checked": len(texts), "mismatches": n_bad,
                "mismatch_rate": n_bad / len(texts) if texts else 0.0, "examples": bad}


def backbone_uses_segment_ids(backbone):
    inp = backbone.input
    if isinstance(inp, dict):
        return "segment_ids" in inp
    return any("segment_ids" in getattr(t, "name", "") for t in keras.tree.flatten(inp))


# ---------------------------------------------------------------------------
# Custom layers (registered so model.keras reloads without custom_objects)
# ---------------------------------------------------------------------------
@keras.saving.register_keras_serializable(package="txn_encoder")
class ClsMeanPool(keras.layers.Layer):
    """concat([CLS] vector, padding-masked mean of all token vectors)."""

    def call(self, inputs):
        seq, mask = inputs
        m = keras.ops.expand_dims(keras.ops.cast(mask, seq.dtype), -1)
        mean = keras.ops.sum(seq * m, axis=1) / keras.ops.maximum(keras.ops.sum(m, axis=1), 1.0)
        return keras.ops.concatenate([seq[:, 0, :], mean], axis=-1)

    def compute_output_shape(self, input_shape):
        seq_shape = input_shape[0]
        return (seq_shape[0], 2 * seq_shape[-1])


@keras.saving.register_keras_serializable(package="txn_encoder")
class TieUnusedInput(keras.layers.Layer):
    """Adds 0 * input so an input the backbone ignores (DistilBERT has no
    segment embeddings) stays connected; otherwise the exported ONNX graph could
    drop `segment_ids`, which the server contract requires."""

    def call(self, inputs):
        x, unused = inputs
        return x + keras.ops.expand_dims(keras.ops.cast(unused, x.dtype), -1) * 0.0

    def compute_output_shape(self, input_shape):
        return input_shape[0]


# ---------------------------------------------------------------------------
# Multitask model
# ---------------------------------------------------------------------------
def build_model(backbone, dropout=0.1):
    """Inputs token_ids/segment_ids/padding_mask (int32, [B, T], T dynamic);
    outputs entity_logits [B,T,23], type_logits [B,11], category_logits [B,5],
    hidden [B,T,H] (final sequence output, used by the server for kNN)."""
    token_ids = keras.Input(shape=(None,), dtype="int32", name="token_ids")
    segment_ids = keras.Input(shape=(None,), dtype="int32", name="segment_ids")
    padding_mask = keras.Input(shape=(None,), dtype="int32", name="padding_mask")

    uses_segments = backbone_uses_segment_ids(backbone)
    bb_inputs = {"token_ids": token_ids, "padding_mask": padding_mask}
    if uses_segments:
        bb_inputs["segment_ids"] = segment_ids
    out = backbone(bb_inputs)
    seq = out["sequence_output"] if isinstance(out, dict) else out
    if not uses_segments:
        seq = TieUnusedInput(name="tie_segment_ids")([seq, segment_ids])
    hidden_dim = seq.shape[-1]

    hidden = keras.layers.Identity(name="hidden")(seq)
    x = keras.layers.Dropout(dropout, name="entity_dropout")(seq)
    entity_logits = keras.layers.Dense(NUM_BIO_LABELS, name="entity_logits")(x)

    pooled = ClsMeanPool(name="cls_mean_pool")([seq, padding_mask])
    pooled = keras.layers.Dense(hidden_dim, activation="tanh", name="pool_dense")(pooled)
    pooled = keras.layers.Dropout(dropout, name="pool_dropout")(pooled)
    type_logits = keras.layers.Dense(NUM_TYPES, name="type_logits")(pooled)
    category_logits = keras.layers.Dense(NUM_CATEGORIES, name="category_logits")(pooled)

    return keras.Model(
        inputs={"token_ids": token_ids, "segment_ids": segment_ids, "padding_mask": padding_mask},
        outputs={
            "entity_logits": entity_logits,
            "type_logits": type_logits,
            "category_logits": category_logits,
            "hidden": hidden,
        },
        name="txn_encoder",
    )


def masked_losses(y, y_pred):
    """Per-head masked losses (TF tensors). Returns (entity, type, category).

    entity: partial-label NLL -log(sum_{allowed} p) per token, weighted, averaged
      over tokens with weight > 0 (special/padding tokens and "anything goes"
      tokens have weight 0).
    type/category: cross-entropy weighted by mask * source weight, averaged over
      examples where the head is labelled. Normalizing by the COUNT of labelled
      items (not the weight sum) keeps FinEE down-weighting effective.
    """
    ops = keras.ops
    logits = ops.cast(y_pred["entity_logits"], "float32")
    log_probs = ops.log_softmax(logits, axis=-1)
    allowed = ops.cast(y["entity_allowed"], "float32")
    masked = ops.where(allowed > 0.5, log_probs, ops.full_like(log_probs, -1e9))
    token_ll = ops.logsumexp(masked, axis=-1)
    tw = ops.cast(y["entity_weight"], "float32")
    entity = -ops.sum(token_ll * tw) / ops.maximum(ops.sum(ops.cast(tw > 0, "float32")), 1.0)

    def head(label_key, weight_key, logit_key):
        labels = ops.maximum(ops.cast(y[label_key], "int32"), 0)
        w = ops.cast(y[weight_key], "float32")
        ce = keras.losses.sparse_categorical_crossentropy(
            labels, ops.cast(y_pred[logit_key], "float32"), from_logits=True)
        return ops.sum(ce * w) / ops.maximum(ops.sum(ops.cast(w > 0, "float32")), 1.0)

    return (entity,
            head("type_label", "type_weight", "type_logits"),
            head("category_label", "category_weight", "category_logits"))


class MultitaskTrainer(keras.Model):
    """Wraps the inference model for fit(); custom TF train/test steps compute
    the masked multitask loss (pattern from the Keras 3 guide "Customizing what
    happens in fit() with TensorFlow"). Only `net` is saved."""

    def __init__(self, net, loss_weights=(1.0, 1.0, 0.5), **kwargs):
        super().__init__(**kwargs)
        self.net = net
        self.loss_weights = tuple(float(w) for w in loss_weights)
        self.total_tracker = keras.metrics.Mean(name="loss")
        self.entity_tracker = keras.metrics.Mean(name="entity_loss")
        self.type_tracker = keras.metrics.Mean(name="type_loss")
        self.category_tracker = keras.metrics.Mean(name="category_loss")

    def call(self, inputs, training=False):
        return self.net(inputs, training=training)

    @property
    def metrics(self):
        return [self.total_tracker, self.entity_tracker, self.type_tracker, self.category_tracker]

    def _total(self, y, y_pred):
        ent, typ, cat = masked_losses(y, y_pred)
        we, wt, wc = self.loss_weights
        return we * ent + wt * typ + wc * cat, ent, typ, cat

    def _update(self, total, ent, typ, cat):
        self.total_tracker.update_state(total)
        self.entity_tracker.update_state(ent)
        self.type_tracker.update_state(typ)
        self.category_tracker.update_state(cat)
        return {m.name: m.result() for m in self.metrics}

    def train_step(self, data):
        import tensorflow as tf

        x, y = data
        with tf.GradientTape() as tape:
            y_pred = self(x, training=True)
            total, ent, typ, cat = self._total(y, y_pred)
            if self.losses:
                total = total + tf.add_n(self.losses)
        variables = self.trainable_variables
        grads = tape.gradient(total, variables)
        # Unused backbone weights (e.g. ELECTRA pooled_dense) get None grads.
        pairs = [(g, v) for g, v in zip(grads, variables) if g is not None]
        self.optimizer.apply_gradients(pairs)
        return self._update(total, ent, typ, cat)

    def test_step(self, data):
        x, y = data
        y_pred = self(x, training=False)
        return self._update(*self._total(y, y_pred))


def make_optimizer(lr, total_steps, warmup_ratio=0.1, weight_decay=0.01):
    warmup = max(1, int(total_steps * warmup_ratio))
    # Keras 3 CosineDecay: linear warmup from initial_learning_rate to
    # warmup_target over warmup_steps, then cosine decay over decay_steps.
    schedule = keras.optimizers.schedules.CosineDecay(
        initial_learning_rate=0.0,
        decay_steps=max(1, total_steps - warmup),
        alpha=0.0,
        warmup_target=lr,
        warmup_steps=warmup,
    )
    opt = keras.optimizers.AdamW(learning_rate=schedule, weight_decay=weight_decay, clipnorm=1.0)
    opt.exclude_from_weight_decay(var_names=["bias", "gamma", "beta", "layer_norm", "LayerNorm"])
    return opt


# ---------------------------------------------------------------------------
# Batching (numpy) and tf.data
# ---------------------------------------------------------------------------
def to_arrays(enc):
    """Compact numpy form of data.encode_example() output."""
    free = np.zeros(NUM_BIO_LABELS, np.float32)
    free[enc["free_label_ids"]] = 1.0
    return {
        "id": enc["id"],
        "source": enc["source"],
        "ids": np.asarray(enc["token_ids"], np.int32),
        "gold": np.asarray(enc["gold_ids"], np.int32),
        "free": free,
        "type_id": int(enc["type_id"]),
        "category_id": int(enc["category_id"]),
    }


def make_batch(items, pad_id, max_length, source_weights=None, pad_multiple=16, with_labels=True):
    """Pad a list of to_arrays() items into (x, y) numpy dicts."""
    source_weights = source_weights or {}
    b = len(items)
    longest = max(len(it["ids"]) for it in items)
    t = min(max_length, int(math.ceil(longest / pad_multiple) * pad_multiple))
    token_ids = np.full((b, t), pad_id, np.int32)
    mask = np.zeros((b, t), np.int32)
    gold = np.full((b, t), -1, np.int32)
    for i, it in enumerate(items):
        n = len(it["ids"])
        token_ids[i, :n] = it["ids"]
        mask[i, :n] = 1
        if with_labels:
            gold[i, :n] = it["gold"]
    x = {"token_ids": token_ids, "segment_ids": np.zeros((b, t), np.int32), "padding_mask": mask}
    if not with_labels:
        return x
    free = np.stack([it["free"] for it in items])  # [B, E]
    w_src = np.asarray([source_weights.get(it["source"], 1.0) for it in items], np.float32)
    allowed = np.ones((b, t, NUM_BIO_LABELS), np.float32)
    span_tok = (gold >= 0) & (gold != O_ID)
    o_tok = gold == O_ID
    bi, ti = np.nonzero(span_tok)
    allowed[bi, ti, :] = 0.0
    allowed[bi, ti, gold[bi, ti]] = 1.0
    bo, to = np.nonzero(o_tok)
    allowed[bo, to, :] = free[bo]
    informative_o = o_tok & (free.sum(axis=1) < NUM_BIO_LABELS)[:, None]
    entity_weight = (span_tok | informative_o).astype(np.float32) * w_src[:, None]
    type_ids = np.asarray([it["type_id"] for it in items], np.int32)
    cat_ids = np.asarray([it["category_id"] for it in items], np.int32)
    y = {
        "entity_allowed": allowed,
        "entity_weight": entity_weight,
        "type_label": np.maximum(type_ids, 0),
        "type_weight": (type_ids >= 0).astype(np.float32) * w_src,
        "category_label": np.maximum(cat_ids, 0),
        "category_weight": (cat_ids >= 0).astype(np.float32) * w_src,
    }
    return x, y


def length_bucketed_batches(items, batch_size, rng, chunk_batches=50):
    """Shuffle, then sort within chunks by length so batches pad little."""
    items = list(items)
    rng.shuffle(items)
    batches = []
    chunk = batch_size * chunk_batches
    for k in range(0, len(items), chunk):
        part = sorted(items[k:k + chunk], key=lambda it: len(it["ids"]))
        batches.extend(part[j:j + batch_size] for j in range(0, len(part), batch_size))
    rng.shuffle(batches)
    return batches


def tf_dataset(generator_fn):
    """tf.data.Dataset of (x, y) dicts with dynamic batch and sequence dims."""
    import tensorflow as tf

    x_sig = {k: tf.TensorSpec((None, None), tf.int32) for k in INPUT_NAMES}
    y_sig = {
        "entity_allowed": tf.TensorSpec((None, None, NUM_BIO_LABELS), tf.float32),
        "entity_weight": tf.TensorSpec((None, None), tf.float32),
        "type_label": tf.TensorSpec((None,), tf.int32),
        "type_weight": tf.TensorSpec((None,), tf.float32),
        "category_label": tf.TensorSpec((None,), tf.int32),
        "category_weight": tf.TensorSpec((None,), tf.float32),
    }
    ds = tf.data.Dataset.from_generator(generator_fn, output_signature=(x_sig, y_sig))
    return ds.prefetch(tf.data.AUTOTUNE)


def predict_items(net, items, pad_id, max_length, batch_size=32):
    """Run the model over to_arrays() items. Returns a list (same order) of
    dicts with entity_logits [n, E] (n = real length), type_logits,
    category_logits as numpy arrays."""
    order = sorted(range(len(items)), key=lambda i: len(items[i]["ids"]))
    results = [None] * len(items)
    for k in range(0, len(order), batch_size):
        idx = order[k:k + batch_size]
        batch = [items[i] for i in idx]
        x = make_batch(batch, pad_id, max_length, with_labels=False)
        out = net.predict_on_batch(x)
        ent = np.asarray(out["entity_logits"])
        typ = np.asarray(out["type_logits"])
        cat = np.asarray(out["category_logits"])
        for j, i in enumerate(idx):
            n = len(items[i]["ids"])
            results[i] = {"entity_logits": ent[j, :n], "type_logits": typ[j], "category_logits": cat[j]}
    return results


def versions():
    v = {"keras": keras.__version__, "keras_hub": getattr(keras_hub, "__version__", "?")}
    try:
        import tensorflow as tf

        v["tensorflow"] = tf.__version__
    except ImportError:
        pass
    return v
