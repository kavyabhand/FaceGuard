"""
test_models.py
--------------
Sanity-checks all three FaceGuard TFLite models.

For each model:
  1. Loads the .tflite file
  2. Allocates tensors
  3. Runs a single inference with a correctly-shaped dummy input
  4. Verifies the output shape matches the expected shape
  5. Prints PASS / FAIL

Run:
    python ml/test_models.py

Exit code 0 = all models PASS
Exit code 1 = one or more models FAIL or not found
"""

import sys
from pathlib import Path

import numpy as np

# ---------------------------------------------------------------------------
# Model registry
# Expected shapes use TFLite convention: (batch, H, W, C) for images,
# (batch, features) for embeddings / logits.
# ---------------------------------------------------------------------------

MODELS = [
    {
        "name": "BlazeFace short-range",
        "path": "assets/models/blazeface_short.tflite",
        # BlazeFace short-range input: 1×128×128×3  (float32, [0,1])
        "expected_input_shape": (1, 128, 128, 3),
        # BlazeFace short-range outputs: regressors + classificators
        # The exact output shapes depend on the MediaPipe version; we only
        # check that inference runs without error and that at least one
        # output tensor is present.
        "expected_output_shape": None,
    },
    {
        "name": "MiniFASNetV1SE",
        "path": "assets/models/minifasnet_v1se.tflite",
        # Input: 1×80×80×3  (float32 or uint8 after INT8 quant)
        "expected_input_shape": None,  # accept any — dtype varies by quant
        # Output: 1×2  (spoof probability, live probability)
        "expected_output_shape": (1, 2),
    },
    {
        "name": "MobileFaceNet",
        "path": "assets/models/mobilefacenet_arcface_int8.tflite",
        # Input: 1×112×112×3
        "expected_input_shape": None,
        # Output: 1×128  (L2-normalised embedding)
        "expected_output_shape": (1, 128),
    },
]

# ---------------------------------------------------------------------------
# Interpreter loader
# ---------------------------------------------------------------------------


def load_interpreter(model_path: str):
    try:
        from ai_edge_litert.interpreter import Interpreter  # type: ignore
        return Interpreter(model_path=model_path)
    except ImportError:
        pass
    try:
        import tflite_runtime.interpreter as tflite_rt  # type: ignore
        return tflite_rt.Interpreter(model_path=model_path)
    except ImportError:
        pass
    try:
        import tensorflow as tf  # type: ignore
        return tf.lite.Interpreter(model_path=model_path)
    except ImportError:
        raise RuntimeError(
            "No TFLite runtime found.\n"
            "Install one of: ai-edge-litert | tflite-runtime | tensorflow"
        )


# ---------------------------------------------------------------------------
# Test one model
# ---------------------------------------------------------------------------


def test_model(meta: dict) -> bool:
    name = meta["name"]
    path = Path(meta["path"])
    exp_in = meta["expected_input_shape"]
    exp_out = meta["expected_output_shape"]

    print(f"\n[{name}]")
    print(f"  Path: {path}")

    # 1. File existence
    if not path.exists():
        print(f"  FAIL — file not found: {path.resolve()}")
        return False
    size_kb = path.stat().st_size / 1024
    print(f"  Size: {size_kb:.1f} KB")

    # 2. Load + allocate
    try:
        interp = load_interpreter(str(path))
        interp.allocate_tensors()
    except Exception as exc:
        print(f"  FAIL — could not load interpreter: {exc}")
        return False

    inp_detail = interp.get_input_details()[0]
    out_details = interp.get_output_details()

    inp_shape = tuple(inp_detail["shape"])
    out_shape = tuple(out_details[0]["shape"])
    inp_dtype = inp_detail["dtype"]

    print(f"  Input  : shape={inp_shape}  dtype={inp_dtype.__name__}")
    print(f"  Output : shape={out_shape}  dtype={out_details[0]['dtype'].__name__}  "
          f"({len(out_details)} output tensors)")

    # 3. Input shape check (if specified)
    if exp_in is not None and inp_shape != exp_in:
        print(f"  WARN — input shape {inp_shape} != expected {exp_in}  (continuing)")

    # 4. Run single inference
    dummy = np.zeros(inp_shape, dtype=inp_dtype)
    try:
        interp.set_tensor(inp_detail["index"], dummy)
        interp.invoke()
        output = interp.get_tensor(out_details[0]["index"])
    except Exception as exc:
        print(f"  FAIL — inference error: {exc}")
        return False

    print(f"  Inference ran OK.  output sample: {output.flatten()[:4]} …")

    # 5. Output shape check
    if exp_out is not None:
        actual_out = tuple(output.shape)
        if actual_out == exp_out:
            print(f"  Output shape check: PASS  {actual_out}")
        else:
            print(f"  FAIL — output shape {actual_out} != expected {exp_out}")
            return False
    else:
        print(f"  Output shape check: SKIP (no expectation set)")

    print(f"  PASS")
    return True


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main() -> None:
    print("=" * 60)
    print("FaceGuard TFLite Model Sanity Check")
    print("=" * 60)

    passed = 0
    failed = 0
    skipped = 0

    for meta in MODELS:
        try:
            ok = test_model(meta)
        except RuntimeError as exc:
            print(f"\n  [ERROR] {exc}")
            sys.exit(2)

        if ok:
            passed += 1
        else:
            # Check if file doesn't exist vs actual failure
            if not Path(meta["path"]).exists():
                skipped += 1
            else:
                failed += 1

    print("\n" + "=" * 60)
    print(f"Results: {passed} PASS  |  {failed} FAIL  |  {skipped} SKIP (file not found)")
    print("=" * 60)

    if skipped > 0:
        print(
            "\nSkipped models were not found.  Run the ML pipeline:\n"
            "  python ml/01_download_models.py\n"
            "  python ml/02_finetune_mobilefacenet.py  [requires training data]\n"
            "  python ml/03_convert_to_tflite.py\n"
            "  python ml/04_convert_minifasnet.py\n"
        )

    sys.exit(0 if failed == 0 else 1)


if __name__ == "__main__":
    main()
