<div align="center">
  <img src="hero.png" width="100%" alt="FaceGuard" />

  # FaceGuard

  **Offline face recognition and liveness detection for NHAI construction sites.**

  [![React Native](https://img.shields.io/badge/React_Native-0.73-61DAFB?style=flat-square)](https://reactnative.dev)
  [![TensorFlow Lite](https://img.shields.io/badge/TFLite-INT8-FF6F00?style=flat-square)](https://ai.google.dev/edge/lite)
  [![Android](https://img.shields.io/badge/Android-8.0%2B-3DDC84?style=flat-square)](https://developer.android.com)
  [![NHAI Hackathon 7](https://img.shields.io/badge/NHAI_Hackathon-7-063B73?style=flat-square)](https://hackathon.nhai.org)
</div>

---

## The problem

NHAI Datalake 3.0 requires biometric attendance for construction workers at remote project sites. The current system depends on network connectivity for face verification. At most infrastructure sites, that connectivity is intermittent or unavailable entirely. Workers go unrecorded. Supervisors mark attendance manually. Ghost workers (labourers listed on the payroll who are never physically present on site) are a known fraud vector with no reliable fix under the server-dependent architecture.

---

## What it does

A worker taps Mark on the home screen. The camera opens. Three TFLite models run in sequence, entirely on-device:

```
Camera frame (~750ms polling cycle)
        |
   BlazeFace (224 KB)          detect and crop face to 128x128
        |
   MiniFASNet V1SE (1.7 MB)    passive liveness: real face or printed photograph?
        |
   MobileFaceNet ArcFace        192-d embedding, cosine similarity vs enrolled workers
   (5.0 MB, INT8 quantised)
        |
   SQLCipher (AES-256-CBC)      attendance record written to encrypted local database
        |
   Background sync              when network returns, push to S3 via HTTPS Lambda
```

Enrollment follows the same path: enter NHAI ID and name, capture 5 face angles, embeddings averaged and stored. No face photographs are written to disk at any point in the pipeline.

---

## Field result

Validated on **66 Indian construction-site workers** in real outdoor conditions: direct sunlight, shade, hardhats, safety gear, varied skin tones and ages.

**64 out of 66 correct. 96.97% field accuracy.** Exceeds the hackathon threshold of >95%.

The 2 rejections involved full N95 masks combined with safety goggles covering all facial landmarks simultaneously. That combination is outside normal attendance operations.

---

## Evaluate the prototype

The signed APK is at `release/FaceGuard-v1.0-arm64-release.apk`. Requires an arm64 Android 8.0+ device with a front camera.

```
1. Install APK. Grant camera permission when prompted.
2. Tap Enroll. Enter any NHAI ID and name. Capture 5 face samples.
3. Tap Mark on the home screen. Position face in the oval guide. Result within ~750ms.
4. Enable Airplane Mode. Enroll a second worker. Mark attendance. Records show Pending Sync.
5. Re-enable network. Sync fires automatically. Records update to Synced.
6. Hold a printed A4 photo in front of the camera. The liveness check rejects it.
```

Step 6 is the key test. MiniFASNet detects flat-print texture and the absence of subsurface scattering before recognition runs. A printed photograph cannot pass liveness.

---

## Build from source

**Prerequisites:** Node 18+, React Native 0.73, Android Studio Hedgehog 2023.1.1+, JDK 17, CocoaPods 1.13+ (iOS only).

```bash
yarn install

# iOS
cd ios && pod install && cd ..
yarn ios

# Android debug
yarn android

# Android release APK
cd android && ./gradlew assembleRelease
```

ML pipeline (model download, fine-tuning, INT8 conversion, benchmark): see [ml/README.md](ml/README.md).

---

## How it handles the hard parts

**Liveness detection.** MiniFASNet uses frequency domain analysis to distinguish real skin from printed or screen-replayed images. An independent active blink challenge fires as a second layer when passive confidence falls in the uncertain range (0.5 to 0.8). Neither layer requires network.

**Key storage.** The SQLCipher database key is derived via PBKDF2-HMAC-SHA512 and stored in the Android Keystore TEE or iOS Secure Enclave. The key is non-extractable and device-bound. Root access does not expose it.

**Time integrity.** Attendance timestamps cross-check NTP time against a hardware monotonic clock via a native module. Divergence above 5 minutes flags the record as time-unverified without blocking attendance. The audit trail cannot be silently corrupted by clock manipulation.

**Sync safety.** The Lambda endpoint requires a bearer token configured from the in-app Settings screen and stored in the OS Keychain. No credentials are hardcoded in the APK. Records are purged locally 30 days after confirmed S3 upload.

**Indian outdoor conditions.** CLAHE preprocessing runs in a native C++ frame processor before model inference. It normalises illumination in real time and handles the sharp contrast between hardhats and faces in direct sunlight.

---

## Integrating into Datalake 3.0

Seven discrete changes are required. See [docs/INTEGRATION_GUIDE.md](docs/INTEGRATION_GUIDE.md) for exact before/after code for each: `metro.config.js`, `babel.config.js`, `AndroidManifest.xml`, `App.tsx` initialisation, the attendance button handler, the NetInfo sync listener, and the Settings screen addition.

---

## Documentation

| Document | Contents |
|----------|----------|
| [FaceGuard-Presentation.pdf](FaceGuard-Presentation.pdf) | 12-page hackathon presentation |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Full pipeline spec, tensor shapes, hardware acceleration, security stack |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model, encryption key lifecycle, MeitY/STQC compliance |
| [docs/BENCHMARKS.md](docs/BENCHMARKS.md) | TFLite inference latency, field accuracy results, APK build sizes |
| [docs/INTEGRATION_GUIDE.md](docs/INTEGRATION_GUIDE.md) | Step-by-step Datalake 3.0 integration |
| [docs/MANUAL_TESTS.md](docs/MANUAL_TESTS.md) | 5 test cases with exact steps and pass/fail criteria |
| [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) | Current limitations and production hardening steps |

---

## Project layout

```
.
├── src/
│   ├── ml/          TFLite inference pipeline (TypeScript)
│   ├── db/          SQLCipher-backed attendance and employee repositories
│   ├── security/    Key management, crypto utilities, monotonic timestamp
│   ├── sync/        Background sync, S3 upload manager
│   └── screens/     Home, Enroll, Attendance, Dashboard, Settings
├── android/         Native modules: CLAHE preprocessing, monotonic clock (Kotlin)
├── ios/             Native modules: CLAHE preprocessing, monotonic clock (Swift)
├── assets/models/   Bundled TFLite files: BlazeFace, MiniFASNet, MobileFaceNet (6.9 MB)
├── ml/              Python pipeline: download, fine-tune, INT8 convert, benchmark
├── infra/sync/      AWS Lambda function and deploy script
├── release/         Signed APK
└── docs/            Architecture, security, benchmarks, integration, test docs
```

---

Built for NHAI Hackathon 7 by Kavya Bhand and Aadi Joshi.
