"""Fine-tune the multitask transaction encoder (entities + type + category).

    python train.py --emails data/emails.jsonl --finee data/finee_weak.jsonl
    python train.py --backbone bert_small_en_uncased --epochs 6 --lr 1e-4
    python train.py --init-weights artifacts/mlm/backbone.weights.h5     # after pretrain_mlm.py
    python train.py --mode separate     # NER+type model and category model, for comparison only

Data mixing: every epoch uses all email training examples plus a fresh random
sample of --finee-per-epoch FinEE weak examples whose losses are multiplied by
--finee-weight. Email data is split leave-banks-out by sender_domain; the test
sets (test_seen / test_unseen) contain ONLY real emails, never FinEE.

Outputs (in --out, default artifacts/): model.keras, train_config.json,
splits.json, history.json, data_report.json.

--mode separate trains two models with the same architecture: one with the
entity + type losses only, one with the category loss only
(artifacts/separate/{ner_type,category}/model.keras). It exists to check
whether multitask learning hurts any head (evaluate.py --model ... --category-model ...).
export_onnx.py only exports a multitask model (single ONNX file, the server
contract); if separate wins clearly, retrain multitask with adjusted
--*-loss-weight values rather than shipping two models.
"""

import argparse
import collections
import datetime
import json
import math
import os
import random
import sys

import data as data_lib
from labels import MAX_LENGTH


def parse_args(argv=None):
    from model_def import BACKBONES, DEFAULT_BACKBONE  # noqa: F401 (validates import early)

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--backbone", default=DEFAULT_BACKBONE,
                    help=f"KerasHub preset ({', '.join(BACKBONES)}) or a local preset dir")
    ap.add_argument("--init-weights", default=None, help="backbone weights from pretrain_mlm.py")
    ap.add_argument("--resume-from", default=None,
                    help="continue training a saved model.keras (e.g. artifacts_v0/model.keras) instead of "
                         "building a new one; --backbone must be the one it was trained with")
    ap.add_argument("--no-strip-accents", action="store_true",
                    help="keep the preset's strip_accents=False instead of overriding it to True")
    ap.add_argument("--emails", default="data/emails.jsonl")
    ap.add_argument("--finee", default="data/finee_weak.jsonl")
    ap.add_argument("--extra-train", default=None,
                    help="more labelled emails (e.g. data/synth_emails.jsonl) used for TRAINING ONLY, "
                         "never for val/test, so real-email evaluation stays honest")
    ap.add_argument("--out", default="artifacts")
    ap.add_argument("--mode", choices=("multitask", "separate"), default="multitask")
    ap.add_argument("--epochs", type=int, default=8)
    ap.add_argument("--batch-size", type=int, default=16)
    ap.add_argument("--lr", type=float, default=None, help="default depends on backbone")
    ap.add_argument("--warmup-ratio", type=float, default=0.1)
    ap.add_argument("--weight-decay", type=float, default=0.01)
    ap.add_argument("--dropout", type=float, default=0.1)
    ap.add_argument("--patience", type=int, default=2, help="early stopping patience (epochs)")
    ap.add_argument("--max-length", type=int, default=MAX_LENGTH)
    ap.add_argument("--finee-weight", type=float, default=0.3, help="loss multiplier for FinEE examples")
    ap.add_argument("--finee-per-epoch", type=int, default=20000, help="FinEE examples sampled per epoch")
    ap.add_argument("--val-include-finee", action="store_true",
                    help="also use FinEE validation rows for early stopping (default: only when there is no email val data)")
    ap.add_argument("--entity-loss-weight", type=float, default=1.0)
    ap.add_argument("--type-loss-weight", type=float, default=1.0)
    ap.add_argument("--category-loss-weight", type=float, default=0.5)
    ap.add_argument("--reference-aug-prob", type=float, default=0.5,
                    help="prob. of replacing scrubbed X-runs in TRANSACTION_REFERENCE spans with random digits")
    ap.add_argument("--seed", type=int, default=13)
    ap.add_argument("--unseen-domain-frac", type=float, default=0.2)
    ap.add_argument("--val-frac", type=float, default=0.1)
    ap.add_argument("--test-frac", type=float, default=0.1)
    ap.add_argument("--finee-val-frac", type=float, default=0.02)
    ap.add_argument("--test-domains", nargs="*", default=None,
                    help="explicit held-out (unseen) sender domains for the leave-banks-out test")
    ap.add_argument("--max-tokenizer-mismatch", type=float, default=0.005,
                    help="abort if more than this share of texts tokenize differently in the reference tokenizer")
    ap.add_argument("--jit-compile", action="store_true", help="XLA (recompiles per padded length)")
    return ap.parse_args(argv)


def load_data(args):
    emails = data_lib.load_examples(args.emails, source="email") if os.path.exists(args.emails) else []
    finee = data_lib.load_examples(args.finee, source="finee") if os.path.exists(args.finee) else []
    if not emails and not finee:
        sys.exit(f"no data: neither {args.emails} nor {args.finee} exists")
    if not emails:
        print("WARNING: no email data -- training on FinEE only. The test set (real emails only) "
              "is empty, so evaluate.py cannot pass the go/no-go gates.")
    return emails, finee


def alignment_stats(encoded):
    st = collections.Counter()
    lost = collections.Counter()
    for e in encoded:
        rep = e["align_report"]
        st["examples"] += 1
        st["truncated_examples"] += int(e["truncated"])
        st["boundary_tokens"] += rep["boundary_tokens"]
        st["span_conflicts"] += rep["conflicts"]
        for sp in rep["spans_without_tokens"]:
            lost[sp["label"]] += 1
    return {**dict(st), "spans_lost_to_truncation": dict(lost)}


def train_one(args, mode_name, loss_weights, net_out_dir, enc_items, splits, ref, aug_examples,
              tokenizer_info):
    import keras

    import model_def as md

    lr = args.lr or md.BACKBONES.get(args.backbone, (None, None, 1e-4))[2]
    if args.resume_from:
        # Custom layers are registered by importing model_def above.
        net = keras.saving.load_model(args.resume_from, compile=False)
        print(f"[{mode_name}] resuming from {args.resume_from}")
    else:
        backbone = md.load_backbone(args.backbone, args.init_weights)
        net = md.build_model(backbone, dropout=args.dropout)
    trainer = md.MultitaskTrainer(net, loss_weights=loss_weights, name=f"trainer_{mode_name}")

    email_train = [i for i in splits["train"] if i in enc_items]
    finee_train = [i for i in splits["finee_train"] if i in enc_items]
    val_ids = [i for i in splits["val"] if i in enc_items]
    if args.val_include_finee or not val_ids:
        val_ids += [i for i in splits["finee_val"] if i in enc_items]
    n_finee = min(len(finee_train), args.finee_per_epoch)
    steps = max(1, math.ceil((len(email_train) + n_finee) / args.batch_size))
    total_steps = steps * args.epochs
    source_weights = {"email": 1.0, "finee": args.finee_weight}
    pad_id = ref.pad_id

    def train_gen():
        rng = random.Random(args.seed)
        while True:
            items = []
            for i in email_train:
                ex = aug_examples.get(i)
                if ex is not None:
                    aug = data_lib.augment_reference_digits(ex, rng, args.reference_aug_prob)
                    if aug is not ex:
                        items.append(md.to_arrays(data_lib.encode_example(aug, ref, args.max_length)))
                        continue
                items.append(enc_items[i])
            items += [enc_items[i] for i in data_lib.sample_finee(finee_train, n_finee, rng)]
            for batch in md.length_bucketed_batches(items, args.batch_size, rng):
                yield md.make_batch(batch, pad_id, args.max_length, source_weights)

    val_items = [enc_items[i] for i in val_ids]

    def val_gen():
        for batch in md.length_bucketed_batches(val_items, args.batch_size, random.Random(0)):
            yield md.make_batch(batch, pad_id, args.max_length, source_weights)

    trainer.compile(
        optimizer=md.make_optimizer(lr, total_steps, args.warmup_ratio, args.weight_decay),
        jit_compile=bool(args.jit_compile),
    )
    callbacks = []
    if val_items:
        callbacks.append(keras.callbacks.EarlyStopping(
            monitor="val_loss", mode="min", patience=args.patience, restore_best_weights=True))
    print(f"[{mode_name}] train: {len(email_train)} email + {n_finee}/{len(finee_train)} FinEE per epoch, "
          f"{steps} steps/epoch, val: {len(val_items)}, lr {lr}, loss weights {loss_weights}")
    history = trainer.fit(
        md.tf_dataset(train_gen),
        epochs=args.epochs,
        steps_per_epoch=steps,
        validation_data=md.tf_dataset(val_gen) if val_items else None,
        callbacks=callbacks,
        verbose=2,
    )
    os.makedirs(net_out_dir, exist_ok=True)
    model_path = os.path.join(net_out_dir, "model.keras")
    net.save(model_path)
    hist = {k: [float(v) for v in vals] for k, vals in history.history.items()}
    data_lib.write_json(os.path.join(net_out_dir, "history.json"), hist)
    print(f"[{mode_name}] saved {model_path}")
    return {"model": model_path, "lr": lr, "loss_weights": list(loss_weights),
            "steps_per_epoch": steps, "epochs_run": len(hist.get("loss", [])), "val_examples": len(val_items),
            "best_val_loss": min(hist["val_loss"]) if "val_loss" in hist else None,
            "tokenizer": tokenizer_info}


def main(argv=None):
    args = parse_args(argv)
    import keras

    import model_def as md

    md.check_backend()
    keras.utils.set_random_seed(args.seed)
    os.makedirs(args.out, exist_ok=True)

    emails, finee = load_data(args)
    splits = data_lib.make_splits(
        emails, finee, seed=args.seed, unseen_domain_frac=args.unseen_domain_frac,
        val_frac=args.val_frac, test_frac=args.test_frac, finee_val_frac=args.finee_val_frac,
        test_domains=args.test_domains)
    extra = data_lib.load_examples(args.extra_train, source="email") if args.extra_train else []
    if extra:
        splits["train"] = sorted(set(splits["train"]) | {e["id"] for e in extra})
        splits["extra_train_file"] = args.extra_train
    print("splits:", {k: len(v) for k, v in splits.items() if isinstance(v, list)})
    print("unseen (held-out) sender domains:", splits["unseen_domains"])
    data_lib.write_json(os.path.join(args.out, "splits.json"), splits)

    # Tokenizer: real KerasHub tokenizer + verified pure-Python reference (offsets).
    tok = md.load_tokenizer(args.backbone, strip_accents=not args.no_strip_accents)
    tok_info = md.tokenizer_settings(tok)
    ref = md.make_reference_tokenizer(tok)
    by_id = data_lib.index_by_id(extra, emails, finee)  # a real email wins over a same-text extra
    used_ids = [i for k in ("train", "val", "test_seen", "test_unseen", "finee_train", "finee_val")
                for i in splits[k]]
    texts = [by_id[i]["text"] for i in used_ids]
    ok, tok_report = md.verify_reference_tokenizer(tok, ref, texts)
    print(f"tokenizer check: {tok_report['mismatches']}/{tok_report['checked']} mismatches")
    data_lib.write_json(os.path.join(args.out, "tokenizer_check.json"), {**tok_report, "settings": tok_info})
    if tok_report["mismatch_rate"] > args.max_tokenizer_mismatch:
        sys.exit("reference tokenizer disagrees with KerasHub on too many texts; "
                 "see tokenizer_check.json (KerasHub version change?)")
    good_ids = [i for i, flag in zip(used_ids, ok) if flag]

    encoded = [data_lib.encode_example(by_id[i], ref, args.max_length) for i in good_ids]
    enc_items = {e["id"]: md.to_arrays(e) for e in encoded}
    aug_examples = {i: by_id[i] for i in splits["train"]
                    if i in enc_items and any(s["label"] == "TRANSACTION_REFERENCE" for s in by_id[i]["spans"])}
    data_report = {
        "emails": len(emails), "finee": len(finee),
        "dropped_tokenizer_mismatch": len(used_ids) - len(good_ids),
        "alignment_email": alignment_stats([e for e in encoded if e["source"] == "email"]),
        "alignment_finee": alignment_stats([e for e in encoded if e["source"] == "finee"]),
        "summary_email": data_lib.summarize(emails),
        "summary_finee": data_lib.summarize(finee),
    }
    data_lib.write_json(os.path.join(args.out, "data_report.json"), data_report)

    if args.mode == "multitask":
        runs = {"multitask": train_one(
            args, "multitask",
            (args.entity_loss_weight, args.type_loss_weight, args.category_loss_weight),
            args.out, enc_items, splits, ref, aug_examples, tok_info)}
    else:
        runs = {
            "ner_type": train_one(args, "ner_type", (args.entity_loss_weight, args.type_loss_weight, 0.0),
                                  os.path.join(args.out, "separate", "ner_type"),
                                  enc_items, splits, ref, aug_examples, tok_info),
            "category": train_one(args, "category", (0.0, 0.0, 1.0),
                                  os.path.join(args.out, "separate", "category"),
                                  enc_items, splits, ref, aug_examples, tok_info),
        }

    config = {
        "created": datetime.datetime.now().isoformat(timespec="seconds"),
        "mode": args.mode,
        "backbone": args.backbone,
        "init_weights": args.init_weights,
        "strip_accents": not args.no_strip_accents,
        "max_length": args.max_length,
        "tokenizer": tok_info,
        "data": {
            "emails": args.emails if emails else None,
            "emails_sha256": data_lib.file_sha256(args.emails) if emails else None,
            "finee": args.finee if finee else None,
            "finee_sha256": data_lib.file_sha256(args.finee) if finee else None,
        },
        "hyperparameters": {k: v for k, v in vars(args).items()
                            if k not in ("emails", "finee", "out", "backbone", "init_weights")},
        "runs": runs,
        "versions": md.versions(),
        "splits_file": os.path.join(args.out, "splits.json"),
    }
    data_lib.write_json(os.path.join(args.out, "train_config.json"), config)
    print(json.dumps({k: {kk: vv for kk, vv in v.items() if kk != "tokenizer"} for k, v in runs.items()}, indent=2))
    print("next: python baseline.py && python evaluate.py")


if __name__ == "__main__":
    main()
