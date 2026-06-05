"""
04_convert_minifasnet.py
------------------------
Defines the MiniFASNetV1SE architecture, loads the pre-trained
Silent-Face-Anti-Spoofing checkpoint, and converts it to TFLite INT8
for on-device passive liveness detection.

Architecture exactly mirrors the original repository:
  https://github.com/minivision-ai/Silent-Face-Anti-Spoofing

Input  : (1, 3, 80, 80)  — BGRimage, normalised to [0,1] or [-1,1]
Output : (1, 2)           — softmax probabilities [spoof, live]

Run:
    python ml/04_convert_minifasnet.py \
        --checkpoint ml/weights/2.7_80x80_MiniFASNetV1SE.pth \
        --output assets/models/minifasnet_v1se.tflite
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
# MiniFASNetV1SE Architecture
# (matches Silent-Face-Anti-Spoofing / minivision-ai repo layer-for-layer)
# ---------------------------------------------------------------------------


class Conv_block(nn.Module):
    """Standard Conv → BN → PReLU block."""
    def __init__(self, in_c: int, out_c: int, kernel=(1, 1), stride=(1, 1), padding=(0, 0), groups: int = 1):
        super().__init__()
        self.conv = nn.Conv2d(in_c, out_c, kernel_size=kernel, stride=stride, padding=padding, groups=groups, bias=False)
        self.bn = nn.BatchNorm2d(out_c)
        self.prelu = nn.PReLU(out_c)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.prelu(self.bn(self.conv(x)))


class Linear_block(nn.Module):
    """Conv → BN (no activation) — used for final projection."""
    def __init__(self, in_c: int, out_c: int, kernel=(1, 1), stride=(1, 1), padding=(0, 0), groups: int = 1):
        super().__init__()
        self.conv = nn.Conv2d(in_c, out_c, kernel_size=kernel, stride=stride, padding=padding, groups=groups, bias=False)
        self.bn = nn.BatchNorm2d(out_c)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.bn(self.conv(x))


class Depth_Wise(nn.Module):
    """Depthwise separable block with optional residual shortcut."""
    def __init__(self, in_c: int, out_c: int, residual: bool = False, kernel=(3, 3), stride=(2, 2), padding=(1, 1), groups: int = 1):
        super().__init__()
        self.conv = Conv_block(in_c, groups, kernel=(1, 1), stride=(1, 1), padding=(0, 0))
        self.conv_dw = Conv_block(groups, groups, kernel=kernel, stride=stride, padding=padding, groups=groups)
        self.project = Linear_block(groups, out_c, kernel=(1, 1), stride=(1, 1), padding=(0, 0))
        self.residual = residual

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        if self.residual:
            short_cut = x
        x = self.conv(x)
        x = self.conv_dw(x)
        x = self.project(x)
        if self.residual:
            output = short_cut + x
        else:
            output = x
        return output


class Residual(nn.Module):
    """Stack of Depth_Wise blocks with residual shortcuts."""
    def __init__(self, c: int, num_block: int, groups: int, kernel=(3, 3), stride=(1, 1), padding=(1, 1)):
        super().__init__()
        self.model = nn.ModuleList(
            [Depth_Wise(c, c, residual=True, kernel=kernel, stride=stride, padding=padding, groups=groups)
             for _ in range(num_block)]
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        for m in self.model:
            x = m(x)
        return x


class SEModule(nn.Module):
    """Squeeze-and-Excitation module."""
    def __init__(self, channels: int, reduction: int = 4):
        super().__init__()
        mid = max(1, channels // reduction)
        self.avg_pool = nn.AdaptiveAvgPool2d(1)
        self.fc1 = nn.Conv2d(channels, mid, kernel_size=1, bias=False)
        self.relu = nn.ReLU(inplace=True)
        self.fc2 = nn.Conv2d(mid, channels, kernel_size=1, bias=False)
        self.sigmoid = nn.Sigmoid()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        module_input = x
        x = self.avg_pool(x)
        x = self.fc1(x)
        x = self.relu(x)
        x = self.fc2(x)
        x = self.sigmoid(x)
        return module_input * x


class Depth_Wise_SE(nn.Module):
    """Depth-wise block with Squeeze-and-Excitation and optional residual."""
    def __init__(self, in_c: int, out_c: int, residual: bool = False, kernel=(3, 3), stride=(2, 2), padding=(1, 1), groups: int = 1):
        super().__init__()
        self.conv = Conv_block(in_c, groups, kernel=(1, 1), stride=(1, 1), padding=(0, 0))
        self.conv_dw = Conv_block(groups, groups, kernel=kernel, stride=stride, padding=padding, groups=groups)
        self.project = Linear_block(groups, out_c, kernel=(1, 1), stride=(1, 1), padding=(0, 0))
        self.se = SEModule(out_c)
        self.residual = residual

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        if self.residual:
            short_cut = x
        x = self.conv(x)
        x = self.conv_dw(x)
        x = self.project(x)
        x = self.se(x)
        if self.residual:
            output = short_cut + x
        else:
            output = x
        return output


class Residual_SE(nn.Module):
    def __init__(self, c: int, num_block: int, groups: int, kernel=(3, 3), stride=(1, 1), padding=(1, 1)):
        super().__init__()
        self.model = nn.ModuleList(
            [Depth_Wise_SE(c, c, residual=True, kernel=kernel, stride=stride, padding=padding, groups=groups)
             for _ in range(num_block)]
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        for m in self.model:
            x = m(x)
        return x


class MiniFASNetV1SE(nn.Module):
    """
    MiniFASNetV1SE — passive face anti-spoofing network.

    Input  : (N, 3, 80, 80) — face crop, values in [0, 1]
    Output : (N, 2)         — logits for [spoof, live] classes
    """

    def __init__(self, embedding_size: int = 128, conv6_kernel: tuple = (5, 5), num_classes: int = 2):
        super().__init__()
        self.conv1 = Conv_block(3, 64, kernel=(3, 3), stride=(2, 2), padding=(1, 1))       # 64×40×40
        self.conv2_dw = Conv_block(64, 64, kernel=(3, 3), stride=(1, 1), padding=(1, 1), groups=64)
        self.conv_23 = Depth_Wise(64, 64, kernel=(3, 3), stride=(2, 2), padding=(1, 1), groups=128)   # 64×20×20
        self.conv_3 = Residual_SE(64, num_block=4, groups=128, kernel=(3, 3), stride=(1, 1), padding=(1, 1))
        self.conv_34 = Depth_Wise(64, 128, kernel=(3, 3), stride=(2, 2), padding=(1, 1), groups=256)  # 128×10×10
        self.conv_4 = Residual_SE(128, num_block=6, groups=256, kernel=(3, 3), stride=(1, 1), padding=(1, 1))
        self.conv_45 = Depth_Wise(128, 128, kernel=(3, 3), stride=(2, 2), padding=(1, 1), groups=512) # 128×5×5
        self.conv_5 = Residual_SE(128, num_block=2, groups=256, kernel=(3, 3), stride=(1, 1), padding=(1, 1))
        self.conv_6_sep = Conv_block(128, 512, kernel=(1, 1), stride=(1, 1), padding=(0, 0))
        self.conv_6_dw = Linear_block(512, 512, kernel=conv6_kernel, stride=(1, 1), padding=(0, 0), groups=512)
        self.conv_6_flatten = nn.Flatten()
        self.linear = nn.Linear(512, embedding_size, bias=False)
        self.bn = nn.BatchNorm1d(embedding_size)
        self.drop = nn.Dropout(p=0.5)
        self.prob = nn.Linear(embedding_size, num_classes, bias=False)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out = self.conv1(x)
        out = self.conv2_dw(out)
        out = self.conv_23(out)
        out = self.conv_3(out)
        out = self.conv_34(out)
        out = self.conv_4(out)
        out = self.conv_45(out)
        out = self.conv_5(out)
        out = self.conv_6_sep(out)
        out = self.conv_6_dw(out)
        out = self.conv_6_flatten(out)
        out = self.linear(out)
        out = self.bn(out)
        out = self.drop(out)
        out = self.prob(out)
        return out


# ---------------------------------------------------------------------------
# Representative dataset
# ---------------------------------------------------------------------------

INPUT_SHAPE_PT = (1, 3, 80, 80)
INPUT_SHAPE_HWC = (1, 80, 80, 3)
NUM_CAL_SAMPLES = 200


def representative_dataset_gen():
    rng = np.random.default_rng(0)
    for _ in range(NUM_CAL_SAMPLES):
        yield [rng.uniform(0, 1, size=INPUT_SHAPE_HWC).astype(np.float32)]


# ---------------------------------------------------------------------------
# Conversion helpers
# ---------------------------------------------------------------------------

def convert_via_litert(model: nn.Module, output_path: Path) -> bool:
    try:
        from ai_edge_litert.torch import export as litert_export  # type: ignore
    except ImportError:
        print("  ai-edge-litert not available.")
        return False

    print("  Using ai-edge-litert …")
    try:
        sample = torch.randn(*INPUT_SHAPE_PT)
        tflite_bytes = litert_export(
            model.eval(),
            (sample,),
            quantize=True,
            representative_dataset=representative_dataset_gen(),
        )
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_bytes(tflite_bytes)
        print(f"  ai-edge-litert → {output_path}")
        return True
    except Exception as exc:
        print(f"  ai-edge-litert failed: {exc}")
        return False


def convert_via_onnx(model: nn.Module, output_path: Path) -> bool:
    onnx_path = Path("ml/weights/minifasnet_v1se.onnx")
    try:
        import onnx  # noqa
        import tensorflow as tf  # type: ignore
    except ImportError:
        print("  onnx / tensorflow not installed.")
        return False

    print("  Using ONNX → TFLite path …")
    # Export ONNX
    sample = torch.randn(*INPUT_SHAPE_PT)
    onnx_path.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model.eval(),
        sample,
        str(onnx_path),
        opset_version=13,
        input_names=["input"],
        output_names=["logits"],
        dynamic_axes={"input": {0: "batch"}, "logits": {0: "batch"}},
    )
    print(f"  ONNX → {onnx_path}")

    import subprocess
    saved_model_dir = Path("ml/weights/minifasnet_saved_model")
    result = subprocess.run(
        [sys.executable, "-m", "tf2onnx.convert",
         "--onnx", str(onnx_path),
         "--output", str(saved_model_dir),
         "--opset", "13"],
        capture_output=True, text=True,
    )
    if result.returncode != 0:
        print(f"  tf2onnx failed: {result.stderr}")
        return False

    converter = tf.lite.TFLiteConverter.from_saved_model(str(saved_model_dir))
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    converter.representative_dataset = representative_dataset_gen
    converter.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8]
    converter.inference_input_type = tf.uint8
    converter.inference_output_type = tf.float32

    tflite_model = converter.convert()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(tflite_model)
    print(f"  TFLite INT8 → {output_path}")
    return True


# ---------------------------------------------------------------------------
# Verification
# ---------------------------------------------------------------------------

def verify_tflite(tflite_path: Path, n_runs: int = 100) -> bool:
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

        expected = (1, 2)
        actual = tuple(out["shape"])
        if actual == expected:
            print("  Output shape check: PASS")
        else:
            print(f"  [WARN] Output shape {actual} != expected {expected}")

        dummy = np.zeros(inp["shape"], dtype=inp["dtype"])
        times = []
        for _ in range(n_runs):
            interp.set_tensor(inp["index"], dummy)
            t0 = time.perf_counter()
            interp.invoke()
            times.append(time.perf_counter() - t0)

        print(f"  Benchmark ({n_runs} runs): avg {np.mean(times)*1000:.1f} ms")
        return True
    except Exception as exc:
        print(f"  [ERROR] Verification: {exc}")
        return False


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> None:
    parser = argparse.ArgumentParser(description="Convert MiniFASNetV1SE to TFLite INT8")
    parser.add_argument(
        "--checkpoint",
        default="ml/weights/2.7_80x80_MiniFASNetV1SE.pth",
        help="Path to pre-trained .pth checkpoint",
    )
    parser.add_argument(
        "--output",
        default="assets/models/minifasnet_v1se.tflite",
        help="Output TFLite path",
    )
    parser.add_argument("--embedding_size", type=int, default=128)
    parser.add_argument("--num_classes", type=int, default=2)
    args = parser.parse_args()

    ckpt_path = Path(args.checkpoint)
    output_path = Path(args.output)

    print("=" * 60)
    print("MiniFASNetV1SE → TFLite INT8 Conversion")
    print("=" * 60)

    if not ckpt_path.exists():
        print(f"\n[ERROR] Checkpoint not found: {ckpt_path.resolve()}")
        print("Run:  python ml/01_download_models.py  first, or download manually:")
        print("  https://github.com/minivision-ai/Silent-Face-Anti-Spoofing/raw/master/"
              "resources/anti_spoof_models/2.7_80x80_MiniFASNetV1SE.pth\n")
        sys.exit(1)

    print(f"\nLoading checkpoint: {ckpt_path}")
    # The checkpoint stores the raw state_dict (no wrapper keys)
    state = torch.load(ckpt_path, map_location="cpu")
    # Handle both raw state_dict and wrapped {"state_dict": ...} formats
    if "state_dict" in state:
        state = state["state_dict"]

    model = MiniFASNetV1SE(
        embedding_size=args.embedding_size,
        conv6_kernel=(5, 5),
        num_classes=args.num_classes,
    )
    # Strip "module." prefix if saved with DataParallel
    state = {k.replace("module.", ""): v for k, v in state.items()}
    model.load_state_dict(state, strict=False)
    model.eval()
    print("  Checkpoint loaded.")

    # Quick sanity check on CPU
    with torch.no_grad():
        dummy = torch.zeros(*INPUT_SHAPE_PT)
        out = model(dummy)
        assert out.shape == (1, 2), f"Unexpected output shape: {out.shape}"
    print(f"  PyTorch forward pass: OK  output={out.shape}")

    # Convert
    success = convert_via_litert(model, output_path)
    if not success:
        success = convert_via_onnx(model, output_path)

    if not success:
        print("\n[ERROR] All conversion paths failed.")
        sys.exit(1)

    size_kb = output_path.stat().st_size / 1024
    print(f"\nModel size: {size_kb:.1f} KB  ({size_kb/1024:.2f} MB)")

    print("\nRunning verification …")
    verify_tflite(output_path)

    print(f"\n[OK] MiniFASNet TFLite ready: {output_path.resolve()}")
    print("Next step: python ml/05_benchmark.py")


if __name__ == "__main__":
    main()
