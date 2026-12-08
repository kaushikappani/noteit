"""(Optional) Domain-adaptive masked-LM continued pretraining of the backbone.

    python prepare_finee.py --emit-mlm                        # data/finee_mlm.txt
    python prepare_emails.py --input ... --mlm-out data/emails_mlm.txt
    python pretrain_mlm.py --text-files data/finee_mlm.txt data/emails_mlm.txt
    python train.py --init-weights artifacts/mlm/backbone.weights.h5

Text files: one document per line (only English FinEE texts and scrubbed
emails of the developer / consenting donors -- never app users' Gmail data).

Standard BERT masking (15% of word pieces; 80% [MASK], 10% random, 10% kept)
with a keras_hub.layers.MaskedLMHead tied to the backbone's token embedding.
Only the BACKBONE weights are saved (the MLM head is discarded).

Note for ELECTRA: the discriminator was pretrained with replaced-token
detection, not MLM; continued MLM still adapts it to bank vocabulary but the
gain is less certain than for BERT -- keep it only if evaluate.py improves.
"""

import argparse
import math
import os
import random
import sys

from labels import MASK_TOKEN


def mask_tokens(ids, rng, mask_id, vocab_size, special_ids, rate=0.15, max_predictions=20,
                random_low=1000):
    """BERT-style masking of one packed sequence (Python lists).

    Returns (masked_ids, positions, original_ids). Special tokens are never
    selected. random_low: lowest id used for random replacement (BERT/ELECTRA
    uncased vocabs keep [unusedX]/specials below ~1000).
    """
    candidates = [i for i, t in enumerate(ids) if t not in special_ids]
    if not candidates:
        return list(ids), [], []
    n = min(max_predictions, max(1, int(round(len(candidates) * rate))))
    positions = sorted(rng.sample(candidates, n))
    masked = list(ids)
    originals = []
    low = random_low if vocab_size > random_low * 2 else 0
    for p in positions:
        originals.append(ids[p])
        r = rng.random()
        if r < 0.8:
            masked[p] = mask_id
        elif r < 0.9:
            masked[p] = rng.randrange(low, vocab_size)
    return masked, positions, originals


def read_texts(paths, limit=0):
    texts = []
    for p in paths:
        with open(p, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    texts.append(line)
                    if limit and len(texts) >= limit:
                        return texts
    return texts


def main(argv=None):
    import model_def as md

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--text-files", nargs="+", required=True)
    ap.add_argument("--backbone", default=md.DEFAULT_BACKBONE)
    ap.add_argument("--no-strip-accents", action="store_true")
    ap.add_argument("--out", default="artifacts/mlm/backbone.weights.h5")
    ap.add_argument("--max-length", type=int, default=128)
    ap.add_argument("--max-predictions", type=int, default=20)
    ap.add_argument("--mask-rate", type=float, default=0.15)
    ap.add_argument("--epochs", type=int, default=3)
    ap.add_argument("--batch-size", type=int, default=64)
    ap.add_argument("--lr", type=float, default=1e-4)
    ap.add_argument("--limit", type=int, default=0, help="max documents (debugging)")
    ap.add_argument("--seed", type=int, default=13)
    args = ap.parse_args(argv)

    import keras
    import keras_hub
    import numpy as np
    import tensorflow as tf

    md.check_backend()
    keras.utils.set_random_seed(args.seed)
    texts = read_texts(args.text_files, args.limit)
    if not texts:
        sys.exit("no texts")
    tok = md.load_tokenizer(args.backbone, strip_accents=not args.no_strip_accents)
    vocab = tok.get_vocabulary()
    vocab_size = len(vocab)
    cls_id, sep_id, pad_id = vocab.index("[CLS]"), vocab.index("[SEP]"), vocab.index("[PAD]")
    mask_id = vocab.index(MASK_TOKEN)
    special = {cls_id, sep_id, pad_id, mask_id}
    print(f"tokenizing {len(texts)} documents ...")
    seqs = [[cls_id] + ids[: args.max_length - 2] + [sep_id] for ids in md.keras_hub_ids(tok, texts)]
    seqs = [s for s in seqs if len(s) > 3]

    backbone = md.load_backbone(args.backbone)
    uses_segments = md.backbone_uses_segment_ids(backbone)
    token_ids = keras.Input(shape=(None,), dtype="int32", name="token_ids")
    segment_ids = keras.Input(shape=(None,), dtype="int32", name="segment_ids")
    padding_mask = keras.Input(shape=(None,), dtype="int32", name="padding_mask")
    mask_positions = keras.Input(shape=(None,), dtype="int32", name="mask_positions")
    bb_in = {"token_ids": token_ids, "padding_mask": padding_mask}
    if uses_segments:
        bb_in["segment_ids"] = segment_ids
    out = backbone(bb_in)
    seq = out["sequence_output"] if isinstance(out, dict) else out
    # MaskedLMHead(vocabulary_size, token_embedding, intermediate_activation, ...)
    # gathers `mask_positions` and projects with the tied (reversible) embedding.
    logits = keras_hub.layers.MaskedLMHead(
        vocabulary_size=vocab_size,
        token_embedding=backbone.token_embedding,
        intermediate_activation="gelu",
        name="mlm_head",
    )(seq, mask_positions=mask_positions)
    inputs = {"token_ids": token_ids, "padding_mask": padding_mask, "mask_positions": mask_positions}
    if uses_segments:
        inputs["segment_ids"] = segment_ids
    model = keras.Model(inputs, logits)

    steps = max(1, math.ceil(len(seqs) / args.batch_size))
    opt = md.make_optimizer(args.lr, steps * args.epochs)
    model.compile(
        optimizer=opt,
        loss=keras.losses.SparseCategoricalCrossentropy(from_logits=True),
        weighted_metrics=["sparse_categorical_accuracy"],
    )

    def gen():
        rng = random.Random(args.seed)
        while True:
            order = list(range(len(seqs)))
            rng.shuffle(order)
            for k in range(0, len(order), args.batch_size):
                batch = [seqs[i] for i in order[k:k + args.batch_size]]
                t = int(math.ceil(max(len(s) for s in batch) / 16) * 16)
                b = len(batch)
                tid = np.full((b, t), pad_id, np.int32)
                pm = np.zeros((b, t), np.int32)
                pos = np.zeros((b, args.max_predictions), np.int32)
                lab = np.zeros((b, args.max_predictions), np.int32)
                w = np.zeros((b, args.max_predictions), np.float32)
                for i, s in enumerate(batch):
                    masked, p, orig = mask_tokens(s, rng, mask_id, vocab_size, special,
                                                  args.mask_rate, args.max_predictions)
                    tid[i, :len(s)] = masked
                    pm[i, :len(s)] = 1
                    pos[i, :len(p)] = p
                    lab[i, :len(p)] = orig
                    w[i, :len(p)] = 1.0
                x = {"token_ids": tid, "padding_mask": pm, "mask_positions": pos}
                if uses_segments:
                    x["segment_ids"] = np.zeros_like(tid)
                yield x, lab, w

    x_sig = {k: tf.TensorSpec((None, None), tf.int32) for k in inputs}
    ds = tf.data.Dataset.from_generator(gen, output_signature=(
        x_sig, tf.TensorSpec((None, None), tf.int32), tf.TensorSpec((None, None), tf.float32)))
    model.fit(ds.prefetch(tf.data.AUTOTUNE), epochs=args.epochs, steps_per_epoch=steps, verbose=2)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    backbone.save_weights(args.out)
    print(f"saved backbone weights to {args.out}")
    print(f"next: python train.py --backbone {args.backbone} --init-weights {args.out}")


if __name__ == "__main__":
    main()
