/**
 * Central configuration constants for NHAI FaceGuard.
 *
 * All numeric thresholds, model parameters, database settings, and cloud
 * configuration are declared here as a single `as const` object so that
 * TypeScript infers the narrowest possible literal types throughout the app.
 */
export const CONFIG = {
  // ── Liveness detection ───────────────────────────────────────────────────
  /** MiniFASNet score above which a frame is confidently considered live. */
  LIVENESS_PASS_THRESHOLD: 0.50,
  /** MiniFASNet score below PASS but above this value — retry scan (passive only). */
  LIVENESS_UNCERTAIN_THRESHOLD: 0.32,
  /** Below this score attendance is treated as spoof (printed/screen replay). */
  LIVENESS_REJECT_THRESHOLD: 0.22,

  // ── Face recognition ─────────────────────────────────────────────────────
  /** Cosine-similarity threshold for declaring a face match. */
  RECOGNITION_MATCH_THRESHOLD: 0.65,

  // ── Blink / passive-liveness ─────────────────────────────────────────────
  /** Eye-aspect-ratio value below which an eye is considered closed. */
  EAR_BLINK_THRESHOLD: 0.25,
  /** Consecutive frames both eyes must be closed to count as a blink. */
  EAR_BLINK_CONSECUTIVE_FRAMES: 3,

  // ── Active-liveness challenge ────────────────────────────────────────────
  /** Milliseconds before an active-liveness challenge times out. */
  ACTIVE_LIVENESS_TIMEOUT_MS: 5000,
  /** Normalised nose-tip horizontal shift required to count as a head turn. */
  HEAD_TURN_RATIO_THRESHOLD: 0.15,
  /** Require blink or head-turn after passive MiniFASNet (hackathon mandatory). */
  ENABLE_ACTIVE_LIVENESS: true,
  /** Poll interval while an active challenge is running (ms). */
  ACTIVE_LIVENESS_POLL_MS: 280,

  // ── Image-quality checks ─────────────────────────────────────────────────
  /** Minimum Laplacian variance to accept a frame as sufficiently sharp. */
  LAPLACIAN_VARIANCE_MIN: 100,
  /** Relaxed sharpness gate for preview snapshots (UI overlay reduces variance). */
  SNAPSHOT_LAPLACIAN_VARIANCE_MIN: 12,
  /** BlazeFace score threshold (lower = easier detection on phone snapshots). */
  BLAZEFACE_CONFIDENCE_THRESHOLD: 0.35,
  /** Fractional padding added around the detected face bounding box. */
  FACE_PADDING_RATIO: 0.10,

  // ── Model input dimensions ───────────────────────────────────────────────
  /** Square input size (px) expected by the BlazeFace detector. */
  BLAZEFACE_INPUT_SIZE: 128,
  /** Square input size (px) expected by MiniFASNet v1-SE. */
  MINIFASNET_INPUT_SIZE: 80,
  /** Square input size (px) expected by MobileFaceNet / ArcFace. */
  MOBILEFACENET_INPUT_SIZE: 112,
  /** Dimensionality of the bundled MobileFaceNet embedding output. */
  EMBEDDING_DIMENSION: 192,

  // ── Local database ───────────────────────────────────────────────────────
  /** SQLite database filename written to the app's Documents directory. */
  DB_NAME: 'faceguard_secure.db',
  /** Byte length of the BLOB column that stores one serialised embedding. */
  EMBEDDING_BLOB_SIZE: 768,

  // ── Cloud sync ───────────────────────────────────────────────────────────
  /** Number of attendance records uploaded per S3 multipart-upload batch. */
  SYNC_BATCH_SIZE: 50,
  /**
   * Back-off intervals (ms) between successive sync retry attempts.
   * Corresponds to roughly 30 s → 2 min → 10 min → 1 h.
   */
  SYNC_RETRY_INTERVALS_MS: [30000, 120000, 600000, 3600000] as const,
  /** Delete locally synced records this many days after successful upload. */
  PURGE_AFTER_SYNC_DAYS: 30,
  /**
   * Maximum duration (ms) the device may operate without a fresh NTP sync
   * before attendance timestamps are flagged as potentially untrustworthy.
   * Default: 24 hours.
   */
  MAX_OFFLINE_TIME_WITHOUT_NTP_MS: 86400000,

  // ── AWS ──────────────────────────────────────────────────────────────────
  /** AWS region that hosts the attendance S3 bucket. */
  AWS_REGION: process.env.AWS_REGION ?? 'ap-south-1',
  /** Target S3 bucket name is backend-owned; the demo Lambda ignores this. */
  AWS_S3_BUCKET: process.env.AWS_S3_BUCKET ?? '',
  /**
   * Optional API Gateway/Lambda endpoint that receives sync batches and writes
   * them to S3. Leave empty for fully offline demos; configure in Settings for
   * connected sync-and-purge testing.
   */
  SYNC_UPLOAD_ENDPOINT:
    process.env.SYNC_UPLOAD_ENDPOINT ?? '',

  // ── Camera ───────────────────────────────────────────────────────────────
  /** Target frame-rate for the VisionCamera preview session. */
  CAMERA_FPS: 30,
  /**
   * Run BlazeFace detection only on every N-th frame to reduce CPU pressure
   * while keeping perceived latency low.
   */
  FACE_DETECTION_INTERVAL_FRAMES: 2,

  // ── Demo / model bootstrap ──────────────────────────────────────────────
  /** Validate and warm up bundled TFLite assets during app bootstrap. */
  ENABLE_NATIVE_MODEL_BOOTSTRAP: true,
  /**
   * VisionCamera frame-processor worklets (requires Hermes + worklets-core).
   * When false, attendance/enrollment use takeSnapshot() on the JS thread instead.
   */
  ENABLE_CAMERA_FRAME_PROCESSORS: false,
  /**
   * Poll the camera preview with takeSnapshot() and run TFLite on the JS thread.
   * Reliable on Android without worklets; required when frame processors are off.
   */
  ENABLE_SNAPSHOT_PIPELINE: true,
  /** Interval between automatic attendance scans (ms). */
  SNAPSHOT_SCAN_INTERVAL_MS: 750,
} as const;
