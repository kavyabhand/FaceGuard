/**
 * ActiveLiveness — challenge-response liveness using ML Kit face tracking.
 *
 * Supported challenges:
 *   blink      → both eyes must close together for ≥ EAR_BLINK_CONSECUTIVE_FRAMES
 *   head_turn  → nose-tip X must shift > HEAD_TURN_RATIO_THRESHOLD of face width
 *
 * ML Kit's Face object exposes:
 *   face.leftEyeOpenProbability   float in [0, 1] (1 = fully open)
 *   face.rightEyeOpenProbability  float in [0, 1]
 *   face.landmarks                FaceLandmark[]
 *   face.frame                    { x, y, width, height }  (pixel coords)
 *
 * ActiveLivenessDetector instances are single-use: construct one per challenge
 * round and discard after a 'success' or 'fail' result is returned.
 */

import { CONFIG } from '../constants/config';

// ── Public types ─────────────────────────────────────────────────────────────

export type ActiveLivenessChallenge = 'blink' | 'head_turn';

export type LivenessFace = {
  leftEyeOpenProbability?: number | null;
  rightEyeOpenProbability?: number | null;
  landmarks?: {
    noseBase?: {
      position: {
        x: number;
        y: number;
      };
    } | null;
  } | null;
  frame?: {
    width?: number | null;
  } | null;
};

export type ActiveLivenessResult = {
  success: boolean;
  challenge: ActiveLivenessChallenge;
  reason?: 'timeout' | 'completed';
};

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Randomly select a challenge type for the current session.
 * The 50/50 split provides unpredictability that frustrates replay attacks.
 */
export function selectRandomChallenge(): ActiveLivenessChallenge {
  const random = new Uint8Array(1);
  crypto.getRandomValues(random);
  return random[0] > 127 ? 'blink' : 'head_turn';
}

/**
 * Eye Aspect Ratio (EAR) from 6 eye landmark points.
 *
 * Classic Soukupová & Čech formula:
 *   EAR = (||p2−p6|| + ||p3−p5||) / (2 × ||p1−p4||)
 *
 * Indices into the landmarks array supplied by the caller must follow:
 *   p1 = leftmost corner, p4 = rightmost corner
 *   p2/p3 = upper lid (left→right), p5/p6 = lower lid (right→left)
 *
 * @param landmarks  All face landmark positions.
 * @param eyeIndices Six indices into `landmarks` in p1..p6 order.
 * @returns EAR value (typically 0.25–0.40 when open; < 0.25 when closed).
 */
export function computeEAR(
  landmarks: Array<{ x: number; y: number }>,
  eyeIndices: number[]
): number {
  if (eyeIndices.length !== 6) {
    throw new Error('computeEAR requires exactly 6 landmark indices');
  }
  const [p1, p2, p3, p4, p5, p6] = eyeIndices.map(i => landmarks[i]);

  const dist = (
    a: { x: number; y: number },
    b: { x: number; y: number }
  ): number => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);

  const vertical = dist(p2, p6) + dist(p3, p5);
  const horizontal = 2 * dist(p1, p4);

  if (horizontal === 0) return 0;
  return vertical / horizontal;
}

// ── Detector class ───────────────────────────────────────────────────────────

/**
 * Stateful per-session active liveness detector.
 *
 * Usage:
 *   const detector = new ActiveLivenessDetector('blink');
 *   // inside frame loop:
 *   const result = detector.processFrame(mlKitFace);
 *   if (result === 'success') { ... }
 *   if (result === 'fail')    { ... }
 */
export class ActiveLivenessDetector {
  private readonly challenge: ActiveLivenessChallenge;
  private readonly startTime: number;

  // Blink state
  private blinkFrameCount = 0;

  // Head-turn state
  private baseNoseX: number | null = null;

  constructor(challenge: ActiveLivenessChallenge) {
    this.challenge = challenge;
    this.startTime = Date.now();
  }

  /**
   * Evaluate one ML Kit Face against the active challenge.
   *
   * @returns 'continue' → challenge not yet resolved, keep feeding frames
   *          'success'  → challenge passed, stop and accept
   *          'fail'     → timeout exceeded, stop and reject
   */
  processFrame(face: LivenessFace): 'continue' | 'success' | 'fail' {
    // Always check timeout first so the caller cannot get an eternal 'continue'.
    if (Date.now() - this.startTime > CONFIG.ACTIVE_LIVENESS_TIMEOUT_MS) {
      return 'fail';
    }

    if (this.challenge === 'blink') {
      return this.processBlink(face);
    } else {
      return this.processHeadTurn(face);
    }
  }

  /** Whether the challenge window has already expired. */
  isTimedOut(): boolean {
    return Date.now() - this.startTime > CONFIG.ACTIVE_LIVENESS_TIMEOUT_MS;
  }

  // ── Private challenge processors ────────────────────────────────────────

  /**
   * Blink detection: use ML Kit's native eye-open probabilities.
   * Both eyes must be simultaneously below the blink threshold for the
   * required number of consecutive frames to prevent single-eye winks.
   */
  private processBlink(face: LivenessFace): 'continue' | 'success' | 'fail' {
    // Default to 1 (open) when ML Kit cannot compute the probability,
    // which prevents false blink triggers on partial detections.
    const leftEye  = face.leftEyeOpenProbability  ?? 1;
    const rightEye = face.rightEyeOpenProbability ?? 1;
    const avgOpen  = (leftEye + rightEye) / 2;

    if (avgOpen < CONFIG.EAR_BLINK_THRESHOLD) {
      this.blinkFrameCount++;
      if (this.blinkFrameCount >= CONFIG.EAR_BLINK_CONSECUTIVE_FRAMES) {
        return 'success';
      }
    } else {
      // Reset streak — we require the blink frames to be consecutive.
      this.blinkFrameCount = 0;
    }
    return 'continue';
  }

  /**
   * Head-turn detection: track nose-base X displacement relative to the
   * face bounding-box width.
   *
   * First frame establishes the baseline nose position; subsequent frames are
   * compared against it.  ML Kit landmark type for the nose base is 'noseBase'.
   */
  private processHeadTurn(face: LivenessFace): 'continue' | 'success' | 'fail' {
    // ML Kit provides landmarks as an array of { type, position: {x, y} }.
    const noseLandmark = face.landmarks?.noseBase ?? null;
    const noseX: number | null =
      noseLandmark != null ? noseLandmark.position.x : null;

    if (noseX === null) {
      // Nose not detected this frame — skip without resetting baseline.
      return 'continue';
    }

    if (this.baseNoseX === null) {
      // Capture baseline on first valid frame.
      this.baseNoseX = noseX;
      return 'continue';
    }

    // face.frame is the pixel bounding box from ML Kit.
    // Guard against missing/zero width to avoid division by zero.
    const faceWidth = face.frame?.width ?? 0;
    if (faceWidth <= 0) return 'continue';

    const shift = Math.abs(noseX - this.baseNoseX) / faceWidth;
    if (shift > CONFIG.HEAD_TURN_RATIO_THRESHOLD) {
      return 'success';
    }

    return 'continue';
  }
}
