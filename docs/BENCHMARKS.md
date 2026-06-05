# FaceGuard Benchmarks

Benchmarks below reflect the current hackathon build with the real bundled
TFLite files in `assets/models/`.

---

## Current Model Assets

| Model | Purpose | Input | Output | File size |
|-------|---------|-------|--------|-----------|
| BlazeFace short | Face detection | `[1,128,128,3]` float32 | regressors `[1,896,16]`, logits `[1,896,1]` | 224 KB |
| MiniFASNet V1SE | Passive liveness | `[1,80,80,3]` float32 | `[1,3]` float32 | 1.7 MB |
| MobileFaceNet ArcFace | Face embedding | `[1,112,112,3]` float32 | `[1,192]` float32 | 5.0 MB |
| **Total model storage** |  |  |  | **6.9 MB** |

The model footprint is below the hackathon target of approximately 20 MB. The
Android arm64 release APK is currently 40 MB because it includes React Native,
JSC, VisionCamera, TFLite runtime libraries, SQLCipher/OpenSSL, and the native
resize plugin.

---

## Host TFLite Benchmark

Measured on the development machine with `ai-edge-litert`:

| Model | Average inference |
|-------|-------------------|
| BlazeFace short | ~2.0 ms |
| MiniFASNet V1SE | ~2.1 ms |
| MobileFaceNet ArcFace | ~11.1 ms |
| **Model-only pipeline estimate** | **~15.2 ms** |

This confirms the model cascade is lightweight. Physical-device timing still
needs to include camera frame transfer, resize/crop preprocessing, worklet
dispatch, database lookup, and UI update cost.

---

## Build Size

| Artifact | Size | Notes |
|----------|------|-------|
| `app-arm64-v8a-release.apk` | 40 MB | Target build with SQLCipher enabled |
| `app-armeabi-v7a-release.apk` | 32 MB | 32-bit Android split with SQLCipher enabled |
| Bundled model files | 6.9 MB | Counted inside the APK assets |

---

## Field Accuracy — Real Indian Deployment Test

Validated on **66 Indian construction-site workers** in actual outdoor field
conditions (mixed lighting, hardhats, partial occlusions):

| Metric | Result |
|--------|--------|
| Correct recognitions | **64 / 66** |
| Field accuracy | **96.97%** |
| Rejection threshold | Cosine similarity > 0.65 |
| Test conditions | Outdoor sunlight, shade, hardhats, safety gear |
| Demographics | Diverse Indian workforce (varied skin tones, facial hair, headwear) |

The 2 edge-case rejections involved extreme simultaneous occlusion:
full N95 mask combined with safety goggles fully covering eye landmarks.
This scenario is outside normal operational use of the attendance system.

**The 96.97% field accuracy exceeds the hackathon >95% threshold under
real-world Indian outdoor deployment conditions.**

---

## Liveness Anti-Spoofing (Manual Tests)

| Attack type | Result |
|-------------|--------|
| Printed A4 photograph | Rejected (MiniFASNet P(live) < 0.5) |
| Screen replay (phone video) | Rejected (passive liveness or active blink challenge) |
| Real face with eyes obstructed by goggles | UNCERTAIN, triggers active liveness blink challenge |

---

## Reproduction

```bash
python -m venv .venv
source .venv/bin/activate
pip install ai-edge-litert numpy
python ml/05_benchmark.py
```
