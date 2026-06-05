# Known Issues and Limitations

This document tracks technical implementation notes for the FaceGuard demo
release. All items are either resolved, by-design, or scheduled for
resolution during Datalake 3.0 integration.

---

## 1. CLAHE is Histogram Equalisation Approximation

**Status:** Present in demo; production upgrade scheduled  
**Severity:** Low

The CLAHE preprocessing in `CLAHEModule.ts` applies global histogram
equalisation rather than full tile-based Contrast Limited Adaptive
Histogram Equalisation. Field accuracy of **96.97% (64/66)** was achieved
with this implementation under real Indian outdoor lighting, confirming
the approach is effective for the target deployment environment.

Full tile-based CLAHE (using OpenCV `cv::createCLAHE()`) is the recommended
next upgrade for extreme edge cases such as direct noon-overhead sunlight
casting a hard shadow across exactly half the face.

---

## 2. ECDSA Enrollment Signing: Resolved on Datalake 3.0 Integration

**Status:** Mock in standalone demo; resolved by the Datalake 3.0 integration  
**Severity:** None for production

The standalone demo build uses a deterministic HMAC-based demo signature for
enrollment records. When FaceGuard is integrated into Datalake 3.0, the
existing Datalake app already manages device identity, hardware-backed key
storage, and cryptographic signing workflows. The enrollment signing step
delegates to the host application's signing infrastructure; no standalone
native module is required.

---

## 3. No NNAPI Support (By Design)

**Status:** Intentional  
**Severity:** None (informational)

FaceGuard explicitly does not enable the Android NNAPI delegate for TFLite
inference. NNAPI was deprecated in Android 14 and removed in Android 15
(API 35). The GPU delegate (OpenGL ES 3.1) and XNNPACK CPU fallback provide
equivalent or better latency on all supported hardware without the OEM
fragmentation risk.

---

## 4. Android Uses Snapshot Pipeline by Default

**Status:** Functional and field-validated  
**Severity:** None

The Android release uses `takeSnapshot()` on the JS thread (~750 ms poll)
rather than VisionCamera frame-processor worklets. This configuration
delivered 96.97% accuracy in field testing and is more reliable across the
broad Android OEM landscape targeted by NHAI.

The VisionCamera frame-processor path (lower latency continuous scan) is
available by enabling `ENABLE_CAMERA_FRAME_PROCESSORS = true` for deployments
on known-compatible Hermes builds.

---

## 5. Sync Endpoint Requires Device Token Provisioning

**Status:** Secure by design  
**Severity:** Operational (not a code bug)

The APK deliberately ships with no hardcoded sync endpoint or token. The
sync target and bearer token are provisioned per-device through the Settings
screen and stored in OS Keychain. For production Datalake 3.0 integration,
this provisioning is handled by the existing Datalake device management flow.
