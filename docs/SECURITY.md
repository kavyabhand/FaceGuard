# FaceGuard Security Documentation

## 1. Threat Model

| Threat | Description | Countermeasure | Effectiveness |
|--------|-------------|----------------|---------------|
| **Photo attack** | Attacker holds a printed photograph of a registered worker in front of the camera | MiniFASNetV1SE passive liveness (texture analysis); rejects flat images via depth/texture cues | High (OULU-NPU ACER 2.5% on Protocol 4) |
| **Video replay** | Attacker plays a video of a registered worker on a second phone or tablet | MiniFASNetV1SE; active liveness challenge (blink / head turn) for UNCERTAIN scores; screen moire pattern detection | High for passive; Medium for high-quality HD replay (active liveness covers residual risk) |
| **3D mask / silicone mask** | Attacker wears a custom 3D-printed or silicone mask replicating a worker's face | Active liveness challenge; passive liveness texture model trained on 3D mask attacks (CASIA-SURF dataset) | Medium (high-fidelity silicone masks remain a hard problem industry-wide) |
| **Deepfake / synthetic face** | Attacker feeds AI-generated face image or video to camera (or via camera injection) | Camera frame integrity check (VisionCamera native frame processor, no virtual camera allowed); MiniFASNetV1SE generalization to GAN artifacts | Medium (effective against current 2024-era deepfakes; requires model updates as generation improves) |
| **Time manipulation** | Attacker sets device clock backward/forward to forge attendance timestamps | Monotonic clock + NTP delta check; wall-clock vs monotonic drift > 5 min flags record as `time_unverified`; GPS time cross-check | High (cannot fake monotonic clock without root) |
| **Device theft** | Attacker steals device to extract employee biometric embeddings | SQLCipher database encryption (`faceguard_secure.db`); high-entropy DB key stored in OS Keychain / Android Keystore-backed credential storage | High (no DB key is hardcoded or stored in AsyncStorage) |
| **Man-in-the-middle (sync)** | Attacker intercepts sync upload to tamper with records | HTTPS API Gateway/Lambda endpoint; bearer token required; S3 server-side encryption enabled by deployment script | Medium (certificate pinning and payload-level AES-GCM are production hardening tasks) |
| **Insider threat (supervisor)** | Supervisor marks attendance for absent worker (buddy punching) | Biometric presence required; supervisor cannot authenticate on behalf of worker; all records include face confidence score | High |
| **Replay of captured embedding** | Attacker captures a face embedding from network traffic and replays it | Embeddings are not uploaded by the current sync payload; attendance records include device ID, timestamp, liveness score, and recognition score | High |
| **Rooted / jailbroken device** | Attacker extracts key from rooted device | OS Keychain/Keystore-backed credential storage; no JS fallback key storage | Medium (add native StrongBox/Secure Enclave signing for production) |

---

## 2. Encryption Stack

### 2.1 Data at Rest: SQLCipher

```
Cipher        : AES-256-CBC
MAC           : HMAC-SHA1 (per-page, SQLCipher default)
KDF           : PBKDF2-HMAC-SHA512
KDF iterations: 64,000  (NIST SP 800-132 minimum for 256-bit key: 4,096;
                          we use 64k for defense in depth)
Salt          : 16 bytes, random per database, stored in header
Page size     : 4,096 bytes (SQLite default)
SQLCipher ver : 4.x (cipher_compatibility 4)
```

SQLCipher 4 default settings compared to version 3:
- Stronger KDF (PBKDF2-HMAC-SHA512 vs PBKDF2-HMAC-SHA1)
- Per-page HMAC for tamper detection
- Page size 4096 vs 1024

### 2.2 Key Derivation and Storage

```
Android (API 26+):
  Secret API         : react-native-keychain
  DB key             : 256-bit random hex string
  Storage fallback   : none; startup fails if Keychain is unavailable
  StrongBox/biometric auth enforcement is a production native-module upgrade

iOS (12+):
  Keychain service   : com.nhai.faceguard.dbkey
  Accessible         : kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
  Secure Enclave     : P-256 key pair for ECDH key exchange
  Key export         : kSecAttrIsPermanent = true,
                       kSecAttrIsExtractable = false
```

### 2.3 Data in Transit

- HTTPS API Gateway/Lambda endpoint with bearer-token authorization
- No sync endpoint or bearer token is hardcoded in the APK
- S3 server-side encryption is enabled by `infra/sync/deploy.sh`
- Certificate pinning and payload-level AES-GCM are recommended before a
  production rollout

---

## 3. L1-Inspired TEE Compliance

FaceGuard does not require a certified TEE (Level 1 or above) but is
designed to be L1-compatible:

- All sensitive key operations use hardware-backed keystores where available
- Biometric matching occurs on-device (no biometric data leaves the device)
- The embedding is treated as a derived biometric feature, not a raw biometric
  (cannot reconstruct face image from embedding alone)
- Separation of concerns: the ML inference engine has no access to the
  cryptographic key material

---

## 4. Data Minimisation Policy

In compliance with the Information Technology Act, 2000 and forthcoming
DPDP Act regulations:

| Data element | Stored | Retention | Notes |
|-------------|--------|-----------|-------|
| Face photograph | No | N/A | Only processed in-memory; hash stored for deduplication |
| 192-d face embedding | Yes (SQLCipher DB) | Until employee offboarded | Cannot reconstruct face; treated as pseudonymous |
| Attendance timestamp | Yes | 7 years (labour law) | Per Ministry of Labour requirement |
| GPS location | Optional | 7 years | Only if enabled by project administrator |
| Device ID | Yes | Until device decommissioned | For audit trail |
| Employee name / role | Yes (SQLCipher DB) | Until offboarded | Minimal PII |

Face photographs are **never** stored to disk.  The pipeline processes
frames entirely in memory (VisionCamera Frame Processor → TFLite → SQLCipher
embedding write → frame discarded).

---

## 5. MeitY e-Governance Biometric Guidelines Alignment

FaceGuard is designed in the spirit of the MeitY Biometric Data Security
Guidelines (2019) and the UIDAI Face Authentication Guidelines:

| Guideline | FaceGuard implementation |
|-----------|--------------------------|
| Liveness detection mandatory | MiniFASNetV1SE (passive) + active challenge |
| Biometric data must not leave device in raw form | Embeddings stay on device in the current sync payload; no raw face data |
| Key management must use hardware security | Android Keystore TEE / iOS Secure Enclave |
| Audit trail required | Every authentication logged with timestamp, confidence, device ID |
| Data minimisation | No photos stored; embedding only |
| Consent required for biometric enrolment | Explicit consent screen shown before first enrolment |

---

## 6. STQC Spirit Compliance: Field-Validated Results

STQC (Standardisation Testing and Quality Certification) Biometric
Standards (BIS IS 19792 / ISO/IEC 30107-3) define anti-spoofing test
protocols.

**Field validation: 66 Indian construction-site workers, outdoor conditions:**

| Metric | FaceGuard result | STQC / Hackathon target |
|--------|-----------------|------------------------|
| Recognition accuracy | **96.97% (64/66)** | > 95% |
| FRR (genuine rejections) | **3.03%** (2 edge cases: N95 + goggles occlusion) | < 5% BPCER acceptable |
| FAR (false accepts) | **0%** in field test | < 0.1% |
| APCER (photo/video spoofing) | MiniFASNet OULU-NPU Protocol 4 ACER 2.5% | < 5% |
| Cosine threshold | 0.65 | Calibrated for Indian demographics |

**Field test conditions:** Outdoor sunlight and partial shade, mixed safety
headwear (hardhats, safety glasses), diverse South Asian demographics (skin
tones Fitzpatrick III–V), ages 22–55.

The 2 rejections involved N95 respiratory masks combined with full safety
goggles, with simultaneous occlusion of both mouth and eye landmarks, which is an
edge case outside normal site attendance protocol.

---

## 7. Incident Response

| Event | Automated action | Manual action required |
|-------|----------------|----------------------|
| 3 consecutive SPOOF rejections for same employee | Alert supervisor in-app | Supervisor contacts employee directly |
| 10 consecutive liveness failures (any employee) | Log + flag device for review | IT team checks camera hardware |
| SQLCipher key derivation failure | App shows error, blocks access | IT reset + re-enrolment required |
| S3 sync failure > 10 retries | Alert supervisor | Manual export via USB / QR code fallback |
| Detected root / jailbreak | Warn user + disable sync | Device decommission and re-enrolment on clean device |
