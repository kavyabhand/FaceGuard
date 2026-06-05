"""
03_convert_to_tflite.py
-----------------------
Converts the fine-tuned MobileFaceNet PyTorch checkpoint to an INT8
quantised TFLite model for on-device inference.

Conversion strategy (in order of preference):
  1. ai-edge-litert (litert_torch) — Google's official PyTorch→LiteRT path
  2. torch.onnx.export → onnxruntime → TensorFlow SavedModel → TFLite

INT8 Post-Training Quantisation uses a representative dataset of random
tensors (face-shaped inputs drawn from N(0,1)).

Run:
    python ml/03_convert_to_tflite.py \
        --checkpoint ml/weights/mobilefacenet_arcface_indian.pth \
        --output assets/models/mobilefacenet_arcface_int8.tflite

Outputs:
  assets/models/mobilefacenet_arcface_int8.tflite
"""

import argparse
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

# ---------------------------------------------------------------------------
# Reuse MobileFaceNet definition from script 02
# ---------------------------------------------------------------------------
# We re-define the architecture here so this script is self-contained.


class DepthwiseSeparableConv(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, stride: int = 1) -> None:
        super().__init__()
        self.dw = nn.Conv2d(in_ch, in_ch, 3, stride=stride, padding=1, groups=in_ch, bias=False)
        self.bn_dw = nn.BatchNorm2d(in_ch)
        self.pw = nn.Conv2d(in_ch, out_ch, 1, bias=False)
        self.bn_pw = nn.BatchNorm2d(out_ch)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = F.relu(self.bn_dw(self.dw(x)), inplace=True)
        return F.relu(self.bn_pw(self.pw(x)), inplace=True)


class Bottleneck(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, stride: int, expand: int) -> None:
        super().__init__()
        mid = in_ch * expand
        self.use_res = stride == 1 and in_ch == out_ch
        layers: list[nn.Module] = []
        if expand != 1:
            layers += [nn.Conv2d(in_ch, mid, 1, bias=False), nn.BatchNorm2d(mid), nn.ReLU6(inplace=True)]
        layers += [
            nn.Conv2d(mid, mid, 3, stride=stride, padding=1, groups=mid, bias=False),
            nn.BatchNorm2d(mid),
            nn.ReLU6(inplace=True),
            nn.Conv2d(mid, out_ch, 1, bias=False),
            nn.BatchNorm2d(out_ch),
        ]
        self.conv = nn.Sequential(*layers)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return x + self.conv(x) if self.use_res else self.conv(x)


class MobileFaceNet(nn.Module):
    def __init__(self, embedding_dim: int = 192) -> None:
        super().__init__()
        self.embedding_dim = embedding_dim
        self.stem = nn.Sequential(
            nn.Conv2d(3, 64, 3, stride=2, padding=1, bias=False),
            nn.BatchNorm2d(64),
            nn.ReLU6(inplace=True),
        )
        self.dw_sep = DepthwiseSeparableConv(64, 64, stride=1)
        self.bottlenecks = nn.Sequential(
            *self._make_layer(64, 64, stride=2, expand=2, repeat=5),
            *self._make_layer(64, 128, stride=2, expand=4, repeat=1),
            *self._make_layer(128, 128, stride=1, expand=2, repeat=6),
            *self._make_layer(128, 128, stride=2, expand=4, repeat=1),
            *self._make_layer(128, 128, stride=1, expand=2, repeat=2),
        )
        self.pw_conv = nn.Sequential(
            nn.Conv2d(128, 512, 1, bias=False),
            nn.BatchNorm2d(512),
            nn.ReLU6(inplace=True),
        )
        self.global_dw = nn.Sequential(
            nn.Conv2d(512, 512, kernel_size=7, groups=512, bias=False),
            nn.BatchNorm2d(512),
        )
        self.embedding = nn.Sequential(
            nn.Flatten(),
            nn.Linear(512, embedding_dim, bias=False),
            nn.BatchNorm1d(embedding_dim),
        )

    @staticmethod
    def _make_layer(in_ch, out_ch, stride, expand, repeat):
        layers = [Bottleneck(in_ch, out_ch, stride, expand)]
        for _ in range(1, repeat):
            layers.append(Bottleneck(out_ch, out_ch, 1, expand))
        return layers

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.stem(x)
        x = self.dw_sep(x)
        x = self.bottlenecks(x)
        x = self.pw_conv(x)
        x = self.global_dw(x)
        x = self.embedding(x)
        return F.normalize(x, p=2, dim=1)


# ---------------------------------------------------------------------------
# Representative dataset for INT8 calibration
# ---------------------------------------------------------------------------

NUM_CALIBRATION_SAMPLES = 200
INPUT_SHAPE = (1, 3, 112, 112)
INPUT_SHAPE_HWC = (1, 112, 112, 3)


def representative_dataset_gen():
    """Yield batches of random face-shaped tensors for PTQ calibration."""
    rng = np.random.default_rng(42)
    for _ in range(NUM_CALIBRATION_SAMPLES):
        sample = rng.standard_normal(INPUT_SHAPE_HWC).astype(np.float32)
        yield [sample]


# ---------------------------------------------------------------------------
# Conversion path 1: ai-edge-litert
# ---------------------------------------------------------------------------

def convert_via_litert(model: MobileFaceNet, output_path: Path) -> bool:
    """Attempt conversion using ai-edge-litert (litert_torch)."""
    try:
        import ai_edge_litert  # noqa: F401
        from ai_edge_litert.torch import export as litert_export  # type: ignore
    except ImportError:
        print("  ai-edge-litert not installed or litert_torch not available.")
        return False

    print("  Using ai-edge-litert conversion path …")
    try:
        sample_input = torch.randn(*INPUT_SHAPE)
        tflite_model = litert_export(
            model.eval(),
            (sample_input,),
            quantize=True,
            representative_dataset=representative_dataset_gen(),
        )
        output_path.parent.mkdir(parents=True, exist_ok=True)
        with open(output_path, "wb") as f:
            f.write(tflite_model)
        print(f"  ai-edge-litert conversion succeeded → {output_path}")
        return True
    except Exception as exc:
        print(f"  ai-edge-litert conversion failed: {exc}")
        return False


# ---------------------------------------------------------------------------
# Conversion path 2: PyTorch → ONNX → TFLite via TensorFlow
# ---------------------------------------------------------------------------

def convert_via_onnx_tf(model: MobileFaceNet, output_path: Path, onnx_path: Path) -> bool:
    """PyTorch → ONNX → TF SavedModel → TFLite INT8."""
    try:
        import onnx  # noqa: F401
        import onnxruntime  # noqa: F401
    except ImportError:
        print("  onnx / onnxruntime not installed.")
        return False

    try:
        import tensorflow as tf  # type: ignore
        import tf2onnx  # noqa: F401  type: ignore
    except ImportError:
        print("  tensorflow / tf2onnx not installed — cannot complete ONNX→TFLite path.")
        print("  Install with: pip install tensorflow tf2onnx")
        return False

    print("  Using ONNX → TFLite fallback path …")

    # Step 1: PyTorch → ONNX
    sample_input = torch.randn(*INPUT_SHAPE)
    onnx_path.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model.eval(),
        sample_input,
        str(onnx_path),
        opset_version=13,
        input_names=["input"],
        output_names=["embedding"],
        dynamic_axes={"input": {0: "batch"}, "embedding": {0: "batch"}},
        do_constant_folding=True,
    )
    print(f"  ONNX exported → {onnx_path}")

    # Step 2: ONNX → TF SavedModel via tf2onnx CLI
    import subprocess

    saved_model_dir = onnx_path.parent / "mobilefacenet_saved_model"
    result = subprocess.run(
        [
            sys.executable, "-m", "tf2onnx.convert",
            "--onnx", str(onnx_path),
            "--output", str(saved_model_dir),
            "--opset", "13",
        ],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        print(f"  tf2onnx conversion failed:\n{result.stderr}")
        return False
    print(f"  SavedModel written → {saved_model_dir}")

    # Step 3: TF SavedModel → TFLite INT8
    converter = tf.lite.TFLiteConverter.from_saved_model(str(saved_model_dir))
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    converter.representative_dataset = representative_dataset_gen
    converter.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8]
    converter.inference_input_type = tf.int8
    converter.inference_output_type = tf.float32  # keep embeddings as float

    tflite_model = converter.convert()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "wb") as f:
        f.write(tflite_model)
    print(f"  TFLite INT8 written → {output_path}")
    return True


# ---------------------------------------------------------------------------
# Verification
# ---------------------------------------------------------------------------

def verify_tflite(tflite_path: Path, n_runs: int = 100) -> bool:
    """Load TFLite model, verify output shape [1, 192], benchmark n_runs."""
    try:
        try:
            from ai_edge_litert.interpreter import Interpreter  # type: ignore
        except ImportError:
            import tflite_runtime.interpreter as tflite_rt  # type: ignore
            Interpreter = tflite_rt.Interpreter

        interp = Interpreter(model_path=str(tflite_path))
        interp.allocate_tensors()
        inp = interp.get_input_details()[0]
        out = interp.get_output_details()[0]

        print(f"  Input  shape : {inp['shape']}  dtype={inp['dtype'].__name__}")
        print(f"  Output shape : {out['shape']}  dtype={out['dtype'].__name__}")

        # Shape check
        expected_out = (1, 192)
        actual_out = tuple(out["shape"])
        if actual_out != expected_out:
            print(f"  [WARN] Unexpected output shape: {actual_out} (expected {expected_out})")
        else:
            print(f"  Output shape check: PASS")

        # Benchmark
        dummy = np.zeros(inp["shape"], dtype=inp["dtype"])
        times = []
        for _ in range(n_runs):
            interp.set_tensor(inp["index"], dummy)
            t0 = time.perf_counter()
            interp.invoke()
            times.append(time.perf_counter() - t0)

        avg_ms = np.mean(times) * 1000
        print(f"  Benchmark ({n_runs} runs): avg {avg_ms:.1f} ms/inference")
        return True

    except Exception as exc:
        print(f"  [ERROR] Verification failed: {exc}")
        return False


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> None:
    parser = argparse.ArgumentParser(description="Convert MobileFaceNet to TFLite INT8")
    parser.add_argument(
        "--checkpoint",
        type=str,
        default="ml/weights/mobilefacenet_arcface_indian.pth",
        help="Path to PyTorch checkpoint",
    )
    parser.add_argument(
        "--output",
        type=str,
        default="assets/models/mobilefacenet_arcface_int8.tflite",
        help="Output TFLite path",
    )
    parser.add_argument("--embedding_dim", type=int, default=192)
    args = parser.parse_args()

    ckpt_path = Path(args.checkpoint)
    output_path = Path(args.output)
    onnx_path = Path("ml/weights/mobilefacenet.onnx")

    print("=" * 60)
    print("MobileFaceNet → TFLite INT8 Conversion")
    print("=" * 60)

    # Load model
    if not ckpt_path.exists():
        print(f"\n[ERROR] Checkpoint not found: {ckpt_path.resolve()}")
        print("Run script 02_finetune_mobilefacenet.py first, or place a")
        print("pre-trained checkpoint at the path above.\n")
        sys.exit(1)

    print(f"\nLoading checkpoint: {ckpt_path}")
    device = torch.device("cpu")  # conversion always on CPU
    ckpt = torch.load(ckpt_path, map_location=device)
    embedding_dim = ckpt.get("embedding_dim", args.embedding_dim)

    model = MobileFaceNet(embedding_dim=embedding_dim)
    model.load_state_dict(ckpt["model_state_dict"])
    model.eval()
    print(f"  Embedding dim : {embedding_dim}")

    # Try ai-edge-litert first, fall back to ONNX path
    success = convert_via_litert(model, output_path)
    if not success:
        print("\n  Falling back to ONNX → TFLite path …")
        success = convert_via_onnx_tf(model, output_path, onnx_path)

    if not success:
        print("\n[ERROR] All conversion paths failed.")
        print(
            "Manual conversion option:\n"
            "  1. Export ONNX manually:\n"
            "       torch.onnx.export(model, dummy_input, 'model.onnx', opset_version=13)\n"
            "  2. Use Netron to inspect the graph.\n"
            "  3. Use tflite_model_maker or MediaPipe Model Maker for quantisation.\n"
        )
        sys.exit(1)

    # Report file size
    size_kb = output_path.stat().st_size / 1024
    print(f"\nModel size: {size_kb:.1f} KB  ({size_kb / 1024:.2f} MB)")

    # Verify
    print("\nRunning verification …")
    ok = verify_tflite(output_path, n_runs=100)

    if ok:
        print(f"\n[OK] TFLite model ready: {output_path.resolve()}")
        print("Next step: python ml/04_convert_minifasnet.py")
    else:
        print("\n[WARN] Verification had issues — check output above.")


if __name__ == "__main__":
    main()
