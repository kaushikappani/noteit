"""
Builds a tiny FAKE transaction model that follows the real export contract
(input/output names, dtypes, shapes, label lists in manifest.json) so the Node
inference path can be tested without TensorFlow or a trained model.

It "understands" nothing: each vocabulary token is wired to one fixed BIO label,
the type head always says EXPENSE and the category head always says Food.

    pip install onnx numpy
    python make_fake_model.py <out_dir>
"""
import json
import os
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

ENTITY_TYPES = [
    "TRANSACTION_AMOUNT", "AVAILABLE_BALANCE", "AVAILABLE_CREDIT_LIMIT", "TOTAL_CREDIT_LIMIT", "MERCHANT",
    "TRANSACTION_DATE", "PAYMENT_METHOD", "PAYMENT_CHANNEL", "BANK_NAME", "CARD_IDENTIFIER", "TRANSACTION_REFERENCE",
]
ENTITY_LABELS = ["O"] + [f"{p}-{t}" for t in ENTITY_TYPES for p in ("B", "I")]
TYPE_LABELS = [
    "EXPENSE", "INCOME", "REFUND", "REVERSAL", "FAILED_TRANSACTION", "PENDING_TRANSACTION", "INVESTMENT",
    "BILL_PAYMENT", "STATEMENT", "NON_FINANCIAL", "MERCHANT_RECEIPT",
]
CATEGORY_LABELS = ["Needs", "Wants", "Food", "Investments", "Others"]

# token -> entity label it always gets
VOCAB = {
    "[PAD]": "O", "[UNK]": "O", "[CLS]": "O", "[SEP]": "O",
    "rs": "B-TRANSACTION_AMOUNT", ".": "I-TRANSACTION_AMOUNT", "450": "I-TRANSACTION_AMOUNT",
    "debited": "O", "to": "O", "swiggy": "B-MERCHANT", "on": "O",
    "08": "B-TRANSACTION_DATE", "-": "I-TRANSACTION_DATE", "12": "I-TRANSACTION_DATE", "26": "I-TRANSACTION_DATE",
    "avl": "O", "bal": "O", "12000": "B-AVAILABLE_BALANCE", "card": "O", "xx": "B-CARD_IDENTIFIER", "##9876": "I-CARD_IDENTIFIER",
}


def main(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    tokens = list(VOCAB.keys())
    E = len(ENTITY_LABELS)
    emb = np.zeros((len(tokens), E), dtype=np.float32)
    for i, t in enumerate(tokens):
        emb[i, ENTITY_LABELS.index(VOCAB[t])] = 10.0

    type_bias = np.zeros((len(TYPE_LABELS),), dtype=np.float32)
    type_bias[TYPE_LABELS.index("EXPENSE")] = 6.0
    cat_bias = np.zeros((len(CATEGORY_LABELS),), dtype=np.float32)
    cat_bias[CATEGORY_LABELS.index("Food")] = 6.0

    inits = [
        numpy_helper.from_array(emb, "emb"),
        numpy_helper.from_array(np.eye(E, dtype=np.float32), "w_ent"),
        numpy_helper.from_array(np.zeros((E, len(TYPE_LABELS)), dtype=np.float32), "w_type"),
        numpy_helper.from_array(type_bias, "b_type"),
        numpy_helper.from_array(np.zeros((E, len(CATEGORY_LABELS)), dtype=np.float32), "w_cat"),
        numpy_helper.from_array(cat_bias, "b_cat"),
        numpy_helper.from_array(np.array([-1], dtype=np.int64), "axis_last"),
        numpy_helper.from_array(np.array([1], dtype=np.int64), "axis_time"),
        numpy_helper.from_array(np.array(0.0, dtype=np.float32), "zero"),
    ]
    nodes = [
        helper.make_node("Gather", ["emb", "token_ids"], ["g"], axis=0),
        helper.make_node("Cast", ["padding_mask"], ["mask_f"], to=TensorProto.FLOAT),
        helper.make_node("Unsqueeze", ["mask_f", "axis_last"], ["mask_u"]),
        helper.make_node("Mul", ["g", "mask_u"], ["gm"]),
        helper.make_node("Cast", ["segment_ids"], ["seg_f"], to=TensorProto.FLOAT),
        helper.make_node("Mul", ["seg_f", "zero"], ["seg_0"]),
        helper.make_node("Unsqueeze", ["seg_0", "axis_last"], ["seg_u"]),
        helper.make_node("Add", ["gm", "seg_u"], ["hidden"]),
        helper.make_node("MatMul", ["hidden", "w_ent"], ["entity_logits"]),
        helper.make_node("ReduceMean", ["hidden", "axis_time"], ["pooled"], keepdims=0),
        helper.make_node("MatMul", ["pooled", "w_type"], ["t0"]),
        helper.make_node("Add", ["t0", "b_type"], ["type_logits"]),
        helper.make_node("MatMul", ["pooled", "w_cat"], ["c0"]),
        helper.make_node("Add", ["c0", "b_cat"], ["category_logits"]),
    ]
    graph = helper.make_graph(
        nodes, "fake_txn_encoder",
        [
            helper.make_tensor_value_info("token_ids", TensorProto.INT32, [1, "T"]),
            helper.make_tensor_value_info("segment_ids", TensorProto.INT32, [1, "T"]),
            helper.make_tensor_value_info("padding_mask", TensorProto.BOOL, [1, "T"]),
        ],
        [
            helper.make_tensor_value_info("entity_logits", TensorProto.FLOAT, [1, "T", E]),
            helper.make_tensor_value_info("type_logits", TensorProto.FLOAT, [1, len(TYPE_LABELS)]),
            helper.make_tensor_value_info("category_logits", TensorProto.FLOAT, [1, len(CATEGORY_LABELS)]),
            helper.make_tensor_value_info("hidden", TensorProto.FLOAT, [1, "T", E]),
        ],
        initializer=inits,
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 18)], producer_name="noteit-fake")
    model.ir_version = 9
    onnx.checker.check_model(model)
    onnx.save(model, os.path.join(out_dir, "model.onnx"))

    with open(os.path.join(out_dir, "vocab.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(tokens) + "\n")
    manifest = {
        "version": "fake-test-model",
        "onnxFile": "model.onnx",
        "vocabFile": "vocab.txt",
        "lowercase": True,
        "stripAccents": True,
        "maxLength": 64,
        "dynamicLength": True,
        "specialTokens": {"cls": "[CLS]", "sep": "[SEP]", "pad": "[PAD]", "unk": "[UNK]"},
        "inputs": {"tokenIds": "token_ids", "segmentIds": "segment_ids", "paddingMask": "padding_mask"},
        "inputDtypes": {"tokenIds": "int32", "segmentIds": "int32", "paddingMask": "bool"},
        "outputs": {"entityLogits": "entity_logits", "typeLogits": "type_logits", "categoryLogits": "category_logits", "hidden": "hidden"},
        "entityLabels": ENTITY_LABELS,
        "typeLabels": TYPE_LABELS,
        "categoryLabels": CATEGORY_LABELS,
        "temperature": {"entity": 1.0, "type": 1.0, "category": 1.0},
        "thresholds": {"typeFloor": 0.5, "extractionFloor": 0.4, "review": 0.8, "knnSimilarity": 0.9},
    }
    with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print("wrote", out_dir)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "fake-model"))
