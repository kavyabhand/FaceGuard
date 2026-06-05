"""
05_benchmark.py
---------------
Benchmarks all three FaceGuard TFLite models using ai-edge-litert (or
tflite_runtime as fallback).

For each model:
  - Loads the .tflite file
  - Runs 100 dummy inferences
  - Reports avg / min / max inference time
  - Reports model file size

Prints a formatted table suitable for copying into BENCHMARKS.md.

Run:
    python ml/05_benchmark.py
"""

import sys
import time
from pathlib import Path

import numpy as np

# ---------------------------------------------------------------------------
# Model registry
# ---------------------------------------------------------------------------

MODELS = [
    {
        "name": "BlazeFace (short-range)",
        "path": "assets/models/blazeface_short.tflite",
        "note": "Face detection",
    },
    {
        "name": "MiniFASNetV1SE",
        "path": "assets/models/minifasnet_v1se.tflite",
        "note": "Passive liveness (INT8)",
    },
    {
        "name": "MobileFaceNet",
        "path": "assets/models/mobilefacenet_arcface_int8.tflite",
        "note": "Face recognition (INT8)",
    },
]

N_WARMUP = 10
N_RUNS = 100


# ---------------------------------------------------------------------------
# Interpreter loader
# ---------------------------------------------------------------------------

def load_interpreter(model_path: str):
    """Load TFLite interpreter, preferring ai-edge-litert over tflite_runtime."""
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
    # Fall back to TensorFlow Lite if full TF is installed
    try:
        import tensorflow as tf  # type: ignore
        return tf.lite.Interpreter(model_path=model_path)
    except ImportError:
        raise RuntimeError(
            "No TFLite runtime found.  Install one of:\n"
            "  pip install ai-edge-litert\n"
            "  pip install tflite-runtime\n"
            "  pip install tensorflow"
        )


# ---------------------------------------------------------------------------
# Benchmark one model
# ---------------------------------------------------------------------------

def benchmark_model(meta: dict) -> dict:
    """Run benchmark for a single model entry.  Returns result dict."""
    path = Path(meta["path"])
    result = {
        "name": meta["name"],
        "path": str(path),
        "note": meta["note"],
        "exists": path.exists(),
        "size_kb": 0.0,
        "input_shape": None,
        "output_shape": None,
        "avg_ms": None,
        "min_ms": None,
        "max_ms": None,
        "error": None,
    }

    if not path.exists():
        result["error"] = "File not found"
        return result

    result["size_kb"] = path.stat().st_size / 1024

    try:
        interp = load_interpreter(str(path))
        interp.allocate_tensors()

        inp_detail = interp.get_input_details()[0]
        out_detail = interp.get_output_details()[0]

        result["input_shape"] = tuple(inp_detail["shape"])
        result["output_shape"] = tuple(out_detail["shape"])

        dummy = np.zeros(inp_detail["shape"], dtype=inp_detail["dtype"])

        # Warm-up
        for _ in range(N_WARMUP):
            interp.set_tensor(inp_detail["index"], dummy)
            interp.invoke()

        # Timed runs
        times_ms = []
        for _ in range(N_RUNS):
            interp.set_tensor(inp_detail["index"], dummy)
            t0 = time.perf_counter()
            interp.invoke()
            times_ms.append((time.perf_counter() - t0) * 1000)

        result["avg_ms"] = float(np.mean(times_ms))
        result["min_ms"] = float(np.min(times_ms))
        result["max_ms"] = float(np.max(times_ms))

    except Exception as exc:
        result["error"] = str(exc)

    return result


# ---------------------------------------------------------------------------
# Formatting helpers
# ---------------------------------------------------------------------------

COL_WIDTHS = {
    "model": 26,
    "size": 10,
    "in_shape": 20,
    "out_shape": 14,
    "avg": 10,
    "min": 10,
    "max": 10,
    "note": 28,
}


def _row(model, size, in_shape, out_shape, avg, min_, max_, note):
    return (
        f"| {model:<{COL_WIDTHS['model']}} "
        f"| {size:>{COL_WIDTHS['size']}} "
        f"| {in_shape:<{COL_WIDTHS['in_shape']}} "
        f"| {out_shape:<{COL_WIDTHS['out_shape']}} "
        f"| {avg:>{COL_WIDTHS['avg']}} "
        f"| {min_:>{COL_WIDTHS['min']}} "
        f"| {max_:>{COL_WIDTHS['max']}} "
        f"| {note:<{COL_WIDTHS['note']}} |"
    )


def _divider():
    parts = ["-" * (w + 2) for w in COL_WIDTHS.values()]
    return "|" + "|".join(parts) + "|"


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> None:
    print("\nFaceGuard TFLite Benchmark")
    print(f"  Warm-up runs : {N_WARMUP}")
    print(f"  Timed runs   : {N_RUNS}")
    print()

    results = []
    for meta in MODELS:
        print(f"  Benchmarking: {meta['name']} … ", end="", flush=True)
        r = benchmark_model(meta)
        results.append(r)
        if r["error"]:
            print(f"ERROR — {r['error']}")
        else:
            print(f"avg {r['avg_ms']:.1f} ms")

    # -----------------------------------------------------------------------
    # Print formatted table
    # -----------------------------------------------------------------------
    print()
    print("=" * 130)
    print("BENCHMARK RESULTS  (copy into BENCHMARKS.md)")
    print("=" * 130)
    print()

    header = _row(
        "Model", "Size (KB)", "Input shape", "Output shape",
        "Avg (ms)", "Min (ms)", "Max (ms)", "Notes"
    )
    print(header)
    print(_divider())

    total_size_kb = 0.0
    for r in results:
        if r["error"]:
            print(_row(r["name"], "N/A", "N/A", "N/A", "N/A", "N/A", "N/A", r["error"]))
            continue
        size_str = f"{r['size_kb']:.1f} KB"
        total_size_kb += r["size_kb"]
        print(_row(
            r["name"],
            size_str,
            str(r["input_shape"]),
            str(r["output_shape"]),
            f"{r['avg_ms']:.1f}",
            f"{r['min_ms']:.1f}",
            f"{r['max_ms']:.1f}",
            r["note"],
        ))

    print(_divider())

    # Pipeline summary
    valid = [r for r in results if r["avg_ms"] is not None]
    if valid:
        total_pipeline_ms = sum(r["avg_ms"] for r in valid)
        print()
        print(f"  Total model sizes    : {total_size_kb:.1f} KB  ({total_size_kb/1024:.2f} MB)")
        print(f"  Total pipeline (est) : {total_pipeline_ms:.1f} ms  (sequential, CPU baseline)")
        print()
        if total_pipeline_ms < 500:
            print("  [PASS] Total pipeline < 500 ms target")
        else:
            print(f"  [WARN] Total pipeline {total_pipeline_ms:.0f} ms exceeds 500 ms target")
            print("         GPU/XNNPACK delegates will reduce this on real hardware.")

    print()
    print("Note: timings above are CPU-only on host machine.")
    print("On Snapdragon 680 with GPU delegate, expect ~2-3x speedup.")
    print()

    # Summary line for BENCHMARKS.md
    print("-" * 60)
    print("Markdown snippet for BENCHMARKS.md:")
    print("-" * 60)
    for r in results:
        if r["avg_ms"] is not None:
            print(f"| {r['name']} inference | ~{r['avg_ms']:.0f}ms (host CPU) | — | {r['note']} |")
    print(f"| Total pipeline (passive) | ~{sum(r['avg_ms'] for r in valid if r['avg_ms']):.0f}ms | — | CPU baseline |")


if __name__ == "__main__":
    main()
