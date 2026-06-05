# FaceGuard: Technical Architecture

## 1. System Overview

FaceGuard is a fully offline biometric attendance system for NHAI (National
Highways Authority of India) construction sites.  It runs entirely on the
device; no network connectivity is required for core operations.  Attendance
records are queued locally in an encrypted SQLCipher database and synced to
S3 when connectivity is available.

### 3-Model Cascade Pipeline

```
                   ┌─────────────────────────────────────────────────────┐
                   │                   DEVICE (Android / iOS)            │
                   │                                                     │
  Camera Frame ───►│  ┌─────────────────────────────────────────────┐   │
  (preview JPEG)   │  │         Stage 1: Face Detection             │   │
                   │  │                                             │   │
                   │  │  BlazeFace short-range  (TFLite)            │   │
                   │  │  Input : 128×128×3  float32  [0,1]          │   │
                   │  │  Output: bounding boxes + 6 keypoints       │   │
                   │  │  Size  : 224 KB   |  Latency: ~2 ms host    │   │
                   │  └────────────────┬────────────────────────────┘   │
                   │                   │ Face detected?                  │
                   │                   ├── NO  → discard frame           │
                   │                   ▼ YES                             │
                   │  ┌─────────────────────────────────────────────┐   │
                   │  │         Quality Gate (CPU)                  │   │
                   │  │                                             │   │
                   │  │  Laplacian variance > 50  (blur check)      │   │
                   │  │  Face bounding box area > 60×60 px          │   │
                   │  │  Roll / yaw / pitch within ±30°             │   │
                   │  └────────────────┬────────────────────────────┘   │
                   │                   │ Quality OK?                     │
                   │                   ├── FAIL → prompt user            │
                   │                   ▼ PASS                            │
                   │  ┌─────────────────────────────────────────────┐   │
                   │  │         CLAHE Preprocessing (CPU)           │   │
                   │  │                                             │   │
                   │  │  Contrast Limited Adaptive Histogram        │   │
                   │  │  Equalisation — mitigates harsh outdoor     │   │
                   │  │  lighting on Indian construction sites      │   │
                   │  └────────────────┬────────────────────────────┘   │
                   │                   ▼                                 │
                   │  ┌─────────────────────────────────────────────┐   │
                   │  │    Stage 2: Passive Liveness Detection      │   │
                   │  │                                             │   │
                   │  │  MiniFASNetV1SE  (TFLite INT8)              │   │
                   │  │  Input : 80×80×3  float32                   │   │
                   │  │  Output: [P(spoof), P(live), unused]        │   │
                   │  │  Size  : 1.7 MB   |  Latency: ~2 ms host    │   │
                   │  │                                             │   │
                   │  │  Thresholds:                                │   │
                   │  │    P(live) > 0.8  → PASS                    │   │
                   │  │    0.5 < P(live) ≤ 0.8 → UNCERTAIN          │   │
                   │  │    P(live) ≤ 0.5  → REJECT (spoof attempt)  │   │
                   │  └────────────────┬────────────────────────────┘   │
                   │                   │                                 │
                   │       ┌───────────┼────────────┐                   │
                   │       │           │            │                   │
                   │    REJECT      UNCERTAIN     PASS                  │
                   │       │           │            │                   │
                   │    Log +       Active          │                   │
                   │    Alert     Liveness          │                   │
                   │               Check            │                   │
                   │            (blink / turn)      │                   │
                   │               ≤5 s             │                   │
                   │       ┌────────┘            ┌──┘                   │
                   │       ▼                     ▼                      │
                   │  ┌─────────────────────────────────────────────┐   │
                   │  │    Stage 3: Face Recognition                │   │
                   │  │                                             │   │
                   │  │  MobileFaceNet + ArcFace  (TFLite INT8)     │   │
                   │  │  Input : 112×112×3  float32                 │   │
                   │  │  Output: 192-d L2-normalised embedding      │   │
                   │  │  Size  : 5.0 MB   |  Latency: ~11 ms host   │   │
                   │  └────────────────┬────────────────────────────┘   │
                   │                   ▼                                 │
                   │  ┌─────────────────────────────────────────────┐   │
                   │  │    Cosine Similarity vs Employee DB         │   │
                   │  │                                             │   │
                   │  │  Threshold: cosine_sim > 0.6 → MATCH        │   │
                   │  │  DB: ~10k workers × 192-d = ~7.5 MB         │   │
                   │  └────────────────┬────────────────────────────┘   │
                   │                   │                                 │
                   │         ┌─────────┴─────────┐                      │
                   │         │                   │                      │
                   │       MATCH             NO MATCH                   │
                   │         │                   │                      │
                   │         ▼                 Log +                    │
                   │  ┌────────────────┐      Alert                     │
                   │  │ Record         │                                 │
                   │  │ Attendance     │                                 │
                   │  │ (SQLCipher)    │                                 │
                   │  └───────┬────────┘                                │
                   │          │                                          │
                   │          ▼                                          │
                   │  ┌────────────────┐                                │
                   │  │ Queue for S3   │                                 │
                   │  │ Sync (offline) │                                 │
                   │  └───────┬────────┘                                │
                   │          │ WiFi/4G available?                       │
                   │          ▼                                          │
                   │  S3 Multipart Upload (encrypted)                    │
                   └─────────────────────────────────────────────────────┘
```

---

## 2. Three-Model Pipeline: Specifications

### 2.1 BlazeFace (Stage 1: Face Detection)

| Parameter | Value |
|-----------|-------|
| Model | MediaPipe BlazeFace short-range |
| File | `blazeface_short.tflite` |
| Input shape | `(1, 128, 128, 3)` float32 |
| Input range | `[0.0, 1.0]` |
| Output 1 | Regressors `(1, 896, 16)`: bounding box + 6 keypoints |
| Output 2 | Classificators `(1, 896, 1)`: objectness score |
| Model size | 224 KB |
| Host benchmark latency | ~2 ms |
| NMS threshold | IoU 0.3, score 0.75 |
| Usage | Detects face bounding box; crops for downstream models |

### 2.2 MiniFASNetV1SE (Stage 2: Passive Liveness)

| Parameter | Value |
|-----------|-------|
| Model | MiniFASNetV1SE (Silent-Face-Anti-Spoofing, minivision-ai) |
| File | `minifasnet_v1se.tflite` |
| Input shape | `(1, 80, 80, 3)` float32 |
| Input range | `[0, 255]` |
| Output shape | `(1, 3)` float32: `[P(spoof), P(live), unused]` |
| Model size | 1.7 MB |
| Host benchmark latency | ~2 ms |
| Decision thresholds | PASS: P(live) > 0.8 / UNCERTAIN: 0.5–0.8 / REJECT: < 0.5 |
| OULU-NPU ACER | 2.5% on Protocol 4 (FP32 baseline) |
| Preprocessing | BGR → crop at 2.7× scale, resize 80×80 |

### 2.3 MobileFaceNet + ArcFace (Stage 3: Recognition)

| Parameter | Value |
|-----------|-------|
| Model | MobileFaceNet backbone, ArcFace-trained (s=64, m=0.5) |
| File | `mobilefacenet_arcface_int8.tflite` |
| Input shape | `(1, 112, 112, 3)` float32 |
| Input range | `[-1.0, 1.0]` |
| Output shape | `(1, 192)` float32: L2-normalised embedding |
| Model size | 5.0 MB |
| Host benchmark latency | ~11 ms |
| LFW accuracy | 99.55% (FP32 baseline) |
| Indian field accuracy | **96.97% (64/66)** on real Indian construction-site workers, outdoor conditions |
| Match threshold | Cosine similarity > 0.65 |

---

## 3. Hardware Acceleration

### 3.1 Delegate Selection Strategy

```
Android:
  1. Try GPU delegate (OpenGL ES 3.1 / Vulkan)
     → Falls back to XNNPACK CPU delegate on failure
  2. NNAPI is explicitly NOT used (deprecated in Android 15 / API 35)

iOS:
  1. Core ML delegate (uses ANE on A11+ and M-series)
     → Falls back to XNNPACK CPU delegate on failure
```

### 3.2 Why NNAPI is Avoided

Android NNAPI was deprecated in Android 14 and will be removed in
Android 15 (API 35).  Device OEMs have begun shipping devices without
NNAPI support even on Android 12+.  The GPU delegate via OpenGL ES 3.1
provides equivalent or better performance on Snapdragon and MediaTek
chipsets without the fragmentation risk.

### 3.3 XNNPACK

All models fall back to XNNPACK when GPU/CoreML is unavailable.
XNNPACK provides ~2× speedup over vanilla TFLite CPU on ARM Cortex-A53+
via NEON SIMD intrinsics.  All three models are XNNPACK-compatible after
INT8 PTQ.

---

## 4. Security Architecture

### 4.1 Encryption Stack

```
Data at rest:
  ┌──────────────────────────────────────────────┐
  │  SQLCipher 4.x                               │
  │  Algorithm  : AES-256-CBC                    │
  │  PBKDF2     : SHA-512, 64,000 iterations     │
  │  Page size  : 4096 bytes                     │
  │  KDF salt   : 16 bytes random per-database   │
  └────────────────────────┬─────────────────────┘
                           │
  ┌────────────────────────▼─────────────────────┐
  │  Key storage                                 │
  │  Android : Android Keystore (TEE-backed)     │
  │  iOS     : Secure Enclave (P-256 ECDH wrap)  │
  └──────────────────────────────────────────────┘

Data in transit (sync):
  HTTPS API Gateway/Lambda endpoint
  Bearer token required; no endpoint/token bundled in APK
  S3 server-side encryption enabled by deployment script
```

### 4.2 Enrollment Signing

Each employee enrollment record is signed with a demo device signature. A native
Secure Enclave / StrongBox ECDSA bridge is the planned production replacement:

```
enrollment_record = {
  employee_id: string,
  embedding: float32[192],
  enrolled_at: ISO8601 NTP-synced,
  device_id: string,
  nonce: bytes[16]
}
signature = demo_sign(device_private_secret, JSON.stringify(enrollment_record))

production_signature = ECDSA_P256_sign(
  key = hardware_backed_private_key,
  message = SHA-256(JSON.stringify(enrollment_record))
)
```

The public key is registered with the central NHAI backend at first device
provisioning.  Attendance records that fail signature verification are
flagged for manual review.

### 4.3 Time Integrity

```
Trusted time source (priority order):
  1. NTP sync at app startup (requires network)
  2. Monotonic clock delta since last NTP sync
  3. GPS time from device (if available)

Tamper detection:
  - Wall-clock time vs monotonic clock drift > 5 minutes → flag record
  - Records made while in airplane mode carry a "time_unverified" flag
  - All timestamps stored as Unix epoch + monotonic offset
```

---

## 5. Offline Sync Mechanism

### 5.1 Local Queue

```
attendance_sync_queue table (SQLCipher):
  id              TEXT PRIMARY KEY    -- UUID v4
  attendance_id   TEXT NOT NULL       -- FK → attendance_records
  status          TEXT                -- PENDING / UPLOADING / DONE / FAILED
  retry_count     INTEGER DEFAULT 0
  created_at      INTEGER             -- Unix timestamp (ms)
  last_attempt    INTEGER
```

### 5.2 Sync Flow

```
NetInfo change → WIFI / CELLULAR connected
        │
        ▼
  Fetch PENDING records (batch 50)
        │
        ▼
  For each record:
    1. Decrypt from SQLCipher
    2. Store through the secured Lambda/S3 sync endpoint
    3. S3 PutObject (multipart for batches > 5 MB)
    4. Verify S3 ETag against local SHA-256
    5. Mark record DONE in queue
        │
        ▼
  On failure (network drop, 5xx):
    - Exponential backoff: 30s, 60s, 120s, 300s
    - Max retries: 10
    - After 10 failures: mark FAILED, alert supervisor
```

---

## 6. Indian Demographics Adaptations

### 6.1 Training Data

The MobileFaceNet backbone is fine-tuned on a mix of:
- CASIA-WebFace / MS-Celeb-1M (general diversity)
- JFAD (Jabalia Face Database, South Asian faces)
- HIF (Heterogeneous Indian Face Dataset)
- Synthetic augmentation: dupatta/scarf occlusion overlays,
  hard-shadow compositing (noon sun at 5° above horizon)

### 6.2 CLAHE Preprocessing

Contrast Limited Adaptive Histogram Equalisation (CLAHE) is applied to
face crops before recognition to counter:
- Overexposure from noon sunlight (common at NHAI sites)
- Underexposure from backlit subjects
- Uneven illumination within a single face crop

Parameters: clip limit = 2.0, tile grid = 8×8 (approximated in JS/Kotlin).

### 6.3 Occlusion Handling

The recognition threshold is adaptive:
- Full face (no occlusion): cosine_sim > 0.60
- Partial occlusion (hardhat, mask): cosine_sim > 0.55 + active liveness required
- Occlusion is detected via BlazeFace keypoint visibility scores

---

## 7. Database Schema (SQLCipher)

```sql
-- Employees enrolled on device
CREATE TABLE employees (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  role          TEXT,
  project_id    TEXT NOT NULL,
  embedding     BLOB NOT NULL,   -- 128 × float32 = 512 bytes, AES-encrypted
  enrolled_at   INTEGER,
  signature     TEXT,            -- base64 ECDSA signature
  is_active     INTEGER DEFAULT 1
);

-- Attendance events
CREATE TABLE attendance_records (
  id            TEXT PRIMARY KEY,
  employee_id   TEXT NOT NULL,
  timestamp     INTEGER NOT NULL, -- Unix ms, NTP-synced where possible
  mono_offset   INTEGER,          -- monotonic clock offset for tamper check
  location      TEXT,             -- JSON {lat, lng} if GPS available
  confidence    REAL NOT NULL,    -- cosine similarity score
  liveness_score REAL,
  photo_hash    TEXT,             -- SHA-256 of face crop (not stored)
  synced        INTEGER DEFAULT 0,
  FOREIGN KEY (employee_id) REFERENCES employees(id)
);

-- Sync queue
CREATE TABLE attendance_sync_queue (
  id            TEXT PRIMARY KEY,
  attendance_id TEXT NOT NULL,
  status        TEXT DEFAULT 'PENDING',
  retry_count   INTEGER DEFAULT 0,
  created_at    INTEGER,
  last_attempt  INTEGER
);
```

---

## 8. Module Boundaries

```
src/
├── ml/
│   └── ModelManager.ts     — loads TFLite models, runs inference pipeline
├── db/
│   ├── DatabaseManager.ts  — SQLCipher connection and migrations
│   ├── EmployeeRepository.ts
│   └── AttendanceRepository.ts
├── security/
│   ├── KeyManager.ts       — Android Keystore / iOS Secure Enclave wrapper
│   └── CryptoUtils.ts      — random bytes, Base64, demo signature helpers
├── native/
│   ├── CLAHEModule.ts      — native module bridge for CLAHE (Kotlin/Swift)
│   └── MonotonicClock.ts   — native module bridge for monotonic time
└── constants/
    └── config.ts           — thresholds, paths, feature flags
```
