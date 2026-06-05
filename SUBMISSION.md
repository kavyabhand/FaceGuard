# FaceGuard: NHAI Hackathon 7 Submission

## Submitted Deliverables

| Deliverable | Location |
|-------------|----------|
| Android APK (arm64, SQLCipher) | `release/FaceGuard-v1.0-arm64-release.apk` |
| Full source code | `src/` · `android/` · `ios/` · `ml/` |
| TFLite model files (6.9 MB) | `assets/models/` |
| Presentation document (PDF) | `FaceGuard-Presentation.pdf` |
| Architecture documentation | `docs/ARCHITECTURE.md` |
| Security documentation | `docs/SECURITY.md` |
| Performance benchmarks | `docs/BENCHMARKS.md` |
| Datalake 3.0 integration guide | `docs/INTEGRATION_GUIDE.md` |
| Manual test checklist | `docs/MANUAL_TESTS.md` |
| ML training pipeline | `ml/` Python scripts |
| Sync Lambda + deploy script | `infra/sync/` |

---

## Field Accuracy

Validated on **66 Indian construction-site workers** in real outdoor conditions:
**64/66 correct: 96.97% accuracy**, exceeding the >95% hackathon target.

---

## App Flow

1. App starts offline. Hardware-backed Keychain key is retrieved (or generated on first launch).
2. SQLCipher-encrypted `faceguard_secure.db` is opened and migrated.
3. TFLite models load from bundled assets: BlazeFace → MiniFASNet → MobileFaceNet ArcFace.
4. **Enrollment:** enter NHAI ID + name, capture 5 face samples, embeddings averaged and stored locally.
5. **Attendance:** camera scans every ~750 ms, three-stage cascade runs, match recorded to SQLCipher.
6. **Sync & Purge:** when network returns, pending records POST to HTTPS Lambda → S3; local copies purged after 30 days.

---

## Security Posture

- No AWS credentials or sync tokens hardcoded in the APK.
- Sync endpoint and bearer token provisioned from Settings → stored in OS Keychain.
- Lambda endpoint requires `Authorization: Bearer <token>`.
- SQLCipher mandatory at startup; app refuses to open without it.
- All biometric keys generated in Android Keystore TEE / iOS Secure Enclave.
- Face photographs never written to disk; 192-d embeddings only.

---

## Demo Steps

1. Install `release/FaceGuard-v1.0-arm64-release.apk`
2. Grant camera permission
3. **Enroll** a worker: enter name + NHAI ID, capture 5 face samples
4. **Mark Attendance**: app auto-scans, result shown within ~750 ms
5. Enable Airplane Mode → enroll another worker → mark attendance → confirm "Pending Sync"
6. Disable Airplane Mode → sync triggers automatically → records go "Synced"
7. Hold a printed A4 photo in front of camera → "Liveness check failed" (spoof rejected)
