# FaceGuard ML Pipeline

This directory contains all scripts to train, convert, and benchmark the
three on-device AI models used by FaceGuard.

## Models

| Model | Task | Input | Output | Size |
|-------|------|-------|--------|------|
| BlazeFace short-range | Face detection | 128×128×3 | Regressors + logits | 224 KB |
| MiniFASNetV1SE | Passive liveness | 80×80×3 | `[spoof, live, unused]` scores | 1.7 MB |
| MobileFaceNet + ArcFace | Face recognition | 112×112×3 | 192-d L2-normalised embedding | 5.0 MB |

## Prerequisites

- Python 3.10+
- CUDA-capable GPU (recommended for training, not required for conversion)
- ~8 GB RAM
- ~20 GB disk for training datasets

```bash
# Create a virtual environment
python -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate

# Install dependencies
pip install -r ml/requirements.txt
```

## Step-by-Step Instructions

### Step 1: Download pre-trained weights

```bash
python ml/01_download_models.py
```

This downloads:
- `ml/weights/blazeface_short_range.tflite` from the MediaPipe assets bucket
- `ml/weights/2.7_80x80_MiniFASNetV1SE.pth` from the Silent-Face-Anti-Spoofing GitHub repo

If a download fails (e.g. the MiniFASNet URL returns 404), the script prints
manual download instructions.

**MobileFaceNet** backbone does not have a freely-redistributable URL.
Follow the printed instructions to download it from the InsightFace model zoo.

### Step 2: Fine-tune MobileFaceNet (optional but recommended)

Fine-tuning requires a labelled face dataset.  Recommended:

| Dataset | Identities | Images | Notes |
|---------|-----------|--------|-------|
| CASIA-WebFace | 10,575 | 494,414 | Academic license |
| MS-Celeb-1M | 100,000 | 10M | Academic license |
| JFAD | ~1,000 | ~8,000 | Indian faces, free |
| HIF | ~200 | ~2,000 | Heterogeneous Indian faces |

Dataset layout expected:
```
data/
└── faces/
    ├── person_0001/
    │   ├── img001.jpg
    │   └── img002.jpg
    └── person_0002/
        └── ...
```

```bash
python ml/02_finetune_mobilefacenet.py \
    --data data/faces \
    --epochs 30 \
    --batch_size 128
```

Saves best checkpoint to `ml/weights/mobilefacenet_arcface_indian.pth`.

If you skip this step and use a generic pre-trained MobileFaceNet, accuracy
on Indian faces in harsh outdoor lighting will be lower (~90-92% vs >95%).

### Step 3: Convert MobileFaceNet to TFLite INT8

```bash
python ml/03_convert_to_tflite.py \
    --checkpoint ml/weights/mobilefacenet_arcface_indian.pth \
    --output assets/models/mobilefacenet_arcface_int8.tflite
```

The script tries `ai-edge-litert` first, falls back to `onnx → tf2onnx → TFLite`.
Output is a TFLite model. The current bundled model is 5.0 MB and emits a
192-dimensional embedding.

### Step 4: Convert MiniFASNet to TFLite INT8

```bash
python ml/04_convert_minifasnet.py \
    --checkpoint ml/weights/2.7_80x80_MiniFASNetV1SE.pth \
    --output assets/models/minifasnet_v1se.tflite
```

### Step 5: Benchmark

```bash
python ml/05_benchmark.py
```

Runs 100 inferences per model and prints a formatted table.

### Step 6: Sanity check

```bash
python ml/test_models.py
```

Prints `PASS` / `FAIL` for each model.  Exit code 0 = all pass.

## File Layout

```
ml/
├── requirements.txt
├── 01_download_models.py
├── 02_finetune_mobilefacenet.py
├── 03_convert_to_tflite.py
├── 04_convert_minifasnet.py
├── 05_benchmark.py
├── test_models.py
├── weights/                     (created by scripts, gitignored)
│   ├── blazeface_short_range.tflite
│   ├── 2.7_80x80_MiniFASNetV1SE.pth
│   ├── mobilefacenet_arcface_indian.pth
│   └── *.onnx  (intermediate)
└── README.md
```

## Notes on INT8 Quantisation

Post-Training Quantisation (PTQ) is used for MiniFASNet and MobileFaceNet.
The representative dataset consists of 200 random tensors drawn from N(0,1)
reshaped to the correct input dimensions.  For production, replace this with
real face crops from the target deployment environment (NHAI construction
sites) to maximise accuracy retention after quantisation.

Expected accuracy drop from FP32 to INT8: ~0.3-0.5% on LFW for MobileFaceNet.

## Troubleshooting

**`ai_edge_litert` import error**: Install with `pip install ai-edge-litert`.
If unavailable for your platform, the scripts fall back to the ONNX path
which requires `pip install tensorflow tf2onnx`.

**CUDA out of memory**: Reduce `--batch_size` in script 02.

**Download 404**: The MiniFASNet URL occasionally returns 404 on GitHub's
CDN.  Try the direct releases URL or clone the repo and copy the .pth file:
```bash
git clone https://github.com/minivision-ai/Silent-Face-Anti-Spoofing
cp Silent-Face-Anti-Spoofing/resources/anti_spoof_models/2.7_80x80_MiniFASNetV1SE.pth ml/weights/
```
