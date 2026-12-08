# Installed transaction model

Put the files produced by `ml/export_onnx.py` here:

- `model.onnx` — the fp32 model (~64 MB; int8 lost too much accuracy). Loading it adds ~175 MB of RAM
  to the server process, which is tight on Render's free 512 MB plan.
- `vocab.txt` — tokenizer vocabulary
- `manifest.json` — input/output names, labels, temperatures, thresholds
- `tokenizer_parity.json` — lets `npm test` prove the Node tokenizer matches training

Then set `GMAIL_MODEL_SHA256` to the sha256 that the export script printed. In
production the server refuses to load a model whose hash doesn't match.

Until a model is here, Gmail can be linked but no drafts are created.
