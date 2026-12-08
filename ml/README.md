# Transaction encoder: offline training toolkit

This toolkit trains the small encoder that the noteit server uses on bank, card and UPI alert
emails. The encoder does four things:

* classifies the transaction type (11 classes),
* assigns a spending category (5 classes),
* extracts 11 entity types, tagged per token with BIO labels,
* exposes the final hidden states, which the server uses for per-user kNN on merchant tokens.

The toolkit is **offline only and never deployed**. Its output is `model.onnx` plus a
manifest. The Node server loads them with `onnxruntime-node`.

Hard rules this toolkit is built around:

* **ML first.** Production has no bank-specific parsers, no regex field extraction and no
  external LLM APIs. Regexes appear here only in offline data preparation, for example to find
  a labelled amount's character span.
* **Data policy.** Training data comes only from two sources:
  * the developer's own exported emails plus emails donated directly by consenting people,
    hand-labelled in Label Studio;
  * the public Apache-2.0 FinEE dataset (see `NOTICE`).

  Users' Gmail data must never be used to train this shared model, in any form: not for
  labelling, not for MLM pretraining, not for evaluation.

## Files

| File | Purpose | Needs TF? |
|---|---|---|
| `labels.py` | Single source of truth for label lists and their order, the I/O names and the gates | no |
| `textutil.py` | Length-preserving whitespace normalization, scrubbing checks, sender domain | no |
| `wordpiece.py` | Reference WordPiece tokenizer **with character offsets** (mirrors KerasHub exactly) | no |
| `align.py` | Span validation, char-span to BIO alignment, partial-label sets, BIO decoding | no |
| `data.py` | JSONL schema, deterministic leave-banks-out splits, encoding, augmentation | no |
| `metrics.py` | Span P/R/F1, amount-group confusion, macro-F1, ECE, temperature fit, gates | no (numpy) |
| `prepare_finee.py` | FinEE to weak JSONL (+ optional MLM text), with a quality report | no (`datasets`) |
| `prepare_emails.py` | Label Studio export to JSONL, validation, scrubbing refusal | no |
| `preannotate.py` | Optional GLiNER zero-shot pre-annotation, producing Label Studio predictions | no (`gliner`) |
| `pretrain_mlm.py` | Optional domain-adaptive MLM continued pretraining | yes |
| `model_def.py` | Backbone and tokenizer loading, multitask model, masked losses, batching | yes |
| `train.py` | Fine-tuning (multitask, or separate for comparison) | yes |
| `baseline.py` | TF-IDF + LogisticRegression baseline (type and category) | no (sklearn) |
| `evaluate.py` | Test metrics, calibration and go/no-go gates | yes |
| `export_onnx.py` | ONNX export, int8 quantization, parity, manifest, tokenizer parity | yes |
| `LABELING_GUIDE.md` | Label Studio config and labelling and scrubbing rules | |

## 1. Setup

```powershell
cd d:\projects\noteit\ml
py -3.12 -m venv .venv            # Python 3.11 or 3.12 recommended
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:KERAS_BACKEND = "tensorflow"  # model_def.py also sets this by default
```

Version notes (December 2026):

* `requirements.txt` pins TensorFlow 2.21. On Linux and macOS, keras-hub 0.34 needs
  `tensorflow-text`, which is pinned to the same TF minor version.
* keras-hub 0.34 needs `keras>=3.16`.
* Keras' ONNX export with the TF backend needs `tf2onnx>=1.17`.
* Native Windows TensorFlow is **CPU-only**. For GPU, use WSL2 or Colab.
* On Windows, `tensorflow-text` is not installed and KerasHub uses its pure-Python tokenizer.
  The token ids are the same.

**Colab (GPU) option.** Upload `ml/` and `data/` to a GPU runtime, run
`pip install -r requirements.txt`, then run the same commands. Upload donated emails only if the
donors' consent covers processing on a cloud GPU. Otherwise, train on Colab with FinEE plus your
own emails only, or train locally on CPU: ELECTRA-small trains on CPU in hours, not days.

## 2. Collect and scrub emails

1. Export your own bank, card and UPI alert emails, plus emails from consenting donors. Keep a
   consent log.
2. Convert HTML to text with **the same converter the server uses**. This keeps the training text
   and the text seen in production alike. In Takeout, export only the label holding your alerts, then:
   ```powershell
   python mbox_extract.py "Takeout/Mail/Bank alerts.mbox" data/raw_parts.jsonl
   node email_text.js data/raw_parts.jsonl data/raw_unscrubbed.jsonl   # runs the server's own converter
   ```
   `email_text.js` writes `{"text", "sender_domain"}` lines and drops what the server would never
   show the model (OTP mail, unparseable senders, lookalike scripts). Scrub the result next.
3. Scrub as described in [LABELING_GUIDE.md §1](LABELING_GUIDE.md#1-scrubbing-before-anything-is-imported-into-label-studio):
   * names become fake names;
   * account and card numbers become `XX1234`;
   * runs of 9+ digits are masked to the last 4 digits (`textutil.mask_long_digit_runs`);
   * email addresses are removed;
   * amounts, dates and merchants are kept.
4. Write `data/raw_scrubbed.jsonl`, one email per line:
   `{"text": "...", "sender_domain": "hdfcbank.net"}`. The sender domain comes from the From
   address and is used for leave-banks-out evaluation.

## 3. Label in Label Studio

```powershell
python preannotate.py --input data/raw_scrubbed.jsonl --out data/ls_tasks.json             # GLiNER suggestions (pip install gliner)
python preannotate.py --input data/raw_scrubbed.jsonl --out data/ls_tasks.json --no-model  # plain tasks
```

Create the project with the XML in `LABELING_GUIDE.md`, import `data/ls_tasks.json`, label, then
**Export → JSON** to `data/exports/`. Then convert:

```powershell
python prepare_emails.py --input data/exports/project-1.json --mlm-out data/emails_mlm.txt
```

This writes `data/emails.jsonl`, with all heads labelled and `source: "email"`, and
`data/emails_report.json`. The script refuses tasks that are not scrubbed (any 9+ digit run or
email address), tasks with invalid spans (out of range, splitting a word or number, overlapping),
and tasks missing a type or a required category. Fix refused tasks in Label Studio and re-export.

## 4. Prepare FinEE weak labels

```powershell
python prepare_finee.py --emit-mlm   # -> data/finee_weak.jsonl, data/finee_report.json, data/finee_mlm.txt
```

Add `--revision <commit>` to pin the dataset for reproducibility. The report counts the rows
dropped for each reason. FinEE has known label noise, so the filters are strict:

* Keep only English, ASCII-dominant text.
* The labelled amount must occur **exactly once** in the text, after normalizing Indian digit
  grouping. This drops the roughly 13% of hallucinated amounts.
* The debit/credit label must agree with the verbs in the text. This drops P2P debits mislabelled
  "credit".
* OTP, request, advance-notice, failure, card-bill, statement and promo messages are dropped.
* Type mapping: debit becomes `EXPENSE`; credit becomes `INCOME`; refund becomes `REFUND`.
* Category mapping:
  * food becomes Food;
  * grocery, bills, healthcare, emi and transport become Needs;
  * shopping, entertainment and travel become Wants;
  * investment becomes Investments;
  * transfer becomes Others.

  The category is kept only for EXPENSE rows whose merchant string occurs in the text, and
  salary and cashback categories are dropped.

Only `TRANSACTION_AMOUNT` is marked as labelled in FinEE rows; see *Masked losses* below.

## 5. Optional: domain MLM pretraining

```powershell
python pretrain_mlm.py --text-files data/finee_mlm.txt data/emails_mlm.txt --epochs 3
# -> artifacts/mlm/backbone.weights.h5
```

This uses standard BERT masking (15%; 80/10/10) with `keras_hub.layers.MaskedLMHead` tied to the
token embedding. Only the backbone weights are kept. The ELECTRA discriminator was not pretrained
with MLM, so keep this step only if `evaluate.py` improves. Use the same `--no-strip-accents`
setting here and in `train.py`.

## 6. Train

```powershell
python train.py                                     # ELECTRA-small, multitask
python train.py --backbone bert_small_en_uncased    # or distil_bert_base_en_uncased
python train.py --init-weights artifacts/mlm/backbone.weights.h5
python train.py --test-domains icicibank.com sbi.co.in   # pin the held-out banks
```

The run writes `artifacts/model.keras`, `train_config.json`, `splits.json`, `history.json`,
`data_report.json` and `tokenizer_check.json`.

Main flags:

| Flag | Default | Effect |
|---|---|---|
| `--epochs` | 8 | Number of epochs. |
| `--batch-size` | 16 | Batch size. |
| `--lr` | per backbone | 2e-4 for ELECTRA-small, 1e-4 for BERT-small, 5e-5 for DistilBERT. |
| `--finee-weight` | 0.3 | Loss multiplier for FinEE rows. |
| `--finee-per-epoch` | 20000 | FinEE rows sampled each epoch. |
| `--patience` | 2 | Early stopping on email validation loss. |
| `--entity/type/category-loss-weight` | 1 / 1 / 0.5 | Loss weight of each head. |
| `--mode separate` | | Trains an NER+type model and a category-only model with the same architecture. |

`--mode separate` is for **comparison only**. Evaluate the pair with
`evaluate.py --model artifacts/separate/ner_type/model.keras --category-model artifacts/separate/category/model.keras --report-name eval_report_separate.json`.
`export_onnx.py` exports only a multitask model, because the server loads one ONNX file. If the
separate models win clearly, retrain the multitask model with different loss weights.

### How training works

* **Splits** (`data.make_splits`, deterministic):
  * Email is split leave-banks-out by `sender_domain`. Held-out domains form `test_unseen`; the
    other domains are hashed into train, val and `test_seen`.
  * **The test sets contain only real emails, never FinEE.**
  * FinEE is split into `finee_train` and `finee_val` only.
* **Tokenization and alignment.** KerasHub's tokenizer returns no character offsets, so
  `wordpiece.py` re-implements it with offsets. `train.py` compares its ids with the real
  KerasHub tokenizer on every text and aborts if more than 0.5% differ.
* **Spans to BIO.** Spans become BIO tags by character overlap: the first sub-token gets B-,
  later sub-tokens and tokens get I-. `[CLS]`, `[SEP]` and `[PAD]` are masked out.
* **Masked losses.** Every example has `masks` that say which heads and entity types are
  labelled.
  * Type and category losses use per-example weights: mask times source weight, averaged over
    the labelled examples.
  * Entity loss uses a **partial-label** objective: `-log Σ_{allowed} p(label)`. A token inside a
    labelled span has exactly one allowed label. A token outside every labelled span may be `O`
    **or any B-/I- of an unlabelled type**. FinEE's unlabelled balances and dates are therefore
    never treated as `O`.
  * Tokens whose allowed set is "anything" get weight 0. With fully labelled emails, this reduces
    to ordinary cross-entropy.
* **Reference augmentation.** Masked `XXXXXXXX5572` runs inside `TRANSACTION_REFERENCE` spans are
  randomly re-digitized during training (`--reference-aug-prob`), because production references
  are unmasked.

## 7. Baseline, evaluation and go/no-go

```powershell
python baseline.py          # -> artifacts/baseline_report.json (TF-IDF word+char + LogisticRegression)
python evaluate.py          # -> artifacts/eval_report.json, artifacts/calibration.json
```

`evaluate.py` reports results for seen banks (`test_seen`), unseen banks (`test_unseen`) and all:

* entity exact-span P/R/F1 per type (spans truncated by `maxLength` count as misses);
* a confusion matrix among the four money types;
* type macro-F1 and per-class metrics;
* category accuracy;
* ECE before and after temperature scaling. One temperature per head is fitted on the **email
  validation** set.

**Gates.** All of these must pass, with enough test support (`--min-support-*`). Otherwise the
result is NO-GO.

| Gate | Threshold |
|---|---|
| TRANSACTION_AMOUNT F1, seen banks | ≥ 0.98 |
| TRANSACTION_AMOUNT F1, unseen banks | ≥ 0.93 |
| Amount ↔ balance/limit confusion | < 1% |
| NON_FINANCIAL predicted as EXPENSE | < 0.5% |
| Beat the baseline (when `baseline_report.json` exists) | type macro-F1 and category accuracy each at least `--baseline-margin` (0.02) higher |

`export_onnx.py` refuses NO-GO models unless you pass `--allow-no-go`, which is meant for server
integration tests only.

## 8. Export

```powershell
python export_onnx.py --quantize none  # fp32 (~64 MB). Measured 2026-12-08 on ELECTRA-small: dynamic int8
                                       # changed 8% of token labels, --per-channel int8 still 4%, so fp32 it is
```

The export runs these steps:

1. Export fp32 ONNX. It tries Keras 3 `model.export(..., format="onnx")` first. If that fails, it
   uses `tf.function` with `tf2onnx.convert.from_function`, and then SavedModel with the
   `tf2onnx` CLI.
2. Apply dynamic int8 quantization (`onnxruntime.quantization.quantize_dynamic`; MatMul weights;
   the task heads are excluded).
3. Open the model in onnxruntime and read the **actual** input and output names and dtypes for the
   manifest.
4. Run a parity check against Keras on up to 50 validation emails, batch 1 and unpadded, as the
   server runs them. The check fails if any logit differs by more than 1e-2. Argmax agreement and
   the cosine of `hidden` are also reported, in `artifacts/parity_report.json`.
5. Write `artifacts/export/`:
   * `model.onnx`
   * `vocab.txt`
   * `manifest.json`
   * `tokenizer_parity.json`: 38 strings with the exact KerasHub ids, including `[CLS]`/`[SEP]`,
     and reference offsets.
6. Print the sha256 of `model.onnx`.

Int8 dynamic quantization of a transformer can exceed a 1e-2 logit tolerance. If it does, try
`--per-channel` first. If parity still fails, ship fp32 with `--quantize none` (ELECTRA-small fp32
is about 55 MB).

## 9. Install into the server

```powershell
New-Item -ItemType Directory -Force d:\projects\noteit\ml-models\txn-encoder
Copy-Item d:\projects\noteit\ml\artifacts\export\* d:\projects\noteit\ml-models\txn-encoder\
# set the hash printed by export_onnx.py in the server environment (.env):
#   GMAIL_MODEL_SHA256=<sha256 of model.onnx>
```

Restart the server. The sha256 is **not** stored in `manifest.json`; the server pins it through
`GMAIL_MODEL_SHA256`. Every re-export changes the hash, so update the variable together with the
files.

## 10. Server-side contract (what the Node side must reproduce)

* **Text normalization before tokenizing.** Map every Unicode space separator (category Zs, such
  as U+00A0 NBSP or U+202F) to `' '`, and map Zl/Zp to `'\n'`. This is
  `textutil.normalize_text`; it keeps the text the same length.
  * Why: the KerasHub pre-tokenizer splits only on ASCII whitespace, so `Rs.\u00a0500` would
    otherwise tokenize to `[UNK]`. `tokenizer_parity.json` includes un-normalized NBSP cases that
    show this.
* **Tokenizer.**
  * `manifest.lowercase` and `manifest.stripAccents` are read from the actual tokenizer. The
    KerasHub presets ship `strip_accents=false`; this toolkit overrides it to **true** by default
    (`--no-strip-accents` keeps the preset value).
  * The pipeline, in the order KerasHub runs it:
    1. Strip accents: NFD, then drop Mn.
    2. Split on `[ \t\n\r\f]`, Cc and Cf. The delimiter is dropped.
    3. Split on ASCII punctuation, Unicode P* and CJK. The delimiter is kept as its own word.
    4. Per word, NFKC_Casefold.
    5. Greedy longest-match WordPiece with `##`. A whole word becomes `[UNK]` if it cannot be
       matched or is longer than 100 UTF-8 bytes.
  * Verify the Node tokenizer against `tokenizer_parity.json`.
* **Packing.**
  * `[CLS]` + first `maxLength-2` word pieces + `[SEP]`; anything beyond is truncated.
  * `segment_ids` are all 0.
  * `padding_mask` is 1 for real tokens and 0 for padding.
  * Every input is fed with the dtype in `manifest.inputDtypes`: int32 as trained (Keras inputs
    are int32, `padding_mask` included).
  * Sequence length is dynamic, so no padding is needed for batch size 1.
* **Outputs.**
  * `entity_logits` has shape [B,T,23] in `entityLabels` order, `type_logits` [B,11],
    `category_logits` [B,5], and `hidden` [B,T,H] (H = 256 for ELECTRA-small).
  * Apply `softmax(logits / manifest.temperature.<head>)`.
  * Decode BIO conlleval-style: an I- that does not continue a span starts a new one. Map token
    spans back to characters with the WordPiece offsets.
* **Money spans** hold digits, commas and decimals only. The currency marker is outside the span.

## 11. API notes and uncertainties

Checked against keras-hub v0.31, v0.34 and master, Keras master, and the Hugging Face preset
configs:

* Preset names exist as written: `electra_small_discriminator_uncased_en`,
  `bert_small_en_uncased`, `distil_bert_base_en_uncased`.
* `ElectraBackbone` and `BertBackbone` take `token_ids`, `segment_ids` and `padding_mask` (all
  int32) and return `{"sequence_output", "pooled_output"}`.
* `DistilBertBackbone` takes no `segment_ids` and returns a tensor.
  `model_def.TieUnusedInput` keeps `segment_ids` wired into the graph so the ONNX model still
  exposes it. `export_onnx.py` fails loudly if any input is missing.
* `Tokenizer.from_preset(name, strip_accents=True)` overrides the stored config, because
  `preset_utils` merges the keyword arguments into the config.
* Newer KerasHub tokenizers run a pure-Python path when called eagerly and the TF graph path
  inside `tf.function` or `tf.data`. `tokenizer_parity.json` records both when tensorflow-text is
  available.

Not verified here, because TensorFlow is not installed on the authoring machine:

* The ONNX input and output names produced by each exporter. Nothing hard-codes them: they are
  read back from onnxruntime.
* Whether `model.export(format="onnx")` accepts `opset_version` (there is a fallback without it).
* tf2onnx 1.17 compatibility with TF 2.21.
* Keras 3 `CosineDecay(warmup_target=..., warmup_steps=...)`.
* GLiNER's `predict_entities` output keys.

Run a short smoke test first:

```powershell
python prepare_finee.py --limit 3000
python train.py --epochs 1 --finee-per-epoch 500
python export_onnx.py --allow-no-go --quantize none
```
