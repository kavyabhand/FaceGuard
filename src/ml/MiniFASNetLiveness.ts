/**
 * MiniFASNetLiveness — passive liveness detection using MiniFASNet v1-SE.
 *
 * Model:  minifasnet_v1se.tflite
 * Input:  [1, 80, 80, 3]  uint8
 * Output: [1, 3]          float32  → [spoof_prob, real_prob, unused]
 *
 * Thresholds are sourced from CONFIG so they can be tuned centrally without
 * touching inference code:
 *   realProb > LIVENESS_PASS_THRESHOLD     → 'pass'
 *   realProb ≥ LIVENESS_UNCERTAIN_THRESHOLD → 'uncertain' (prompt retry)
 *   realProb < LIVENESS_UNCERTAIN_THRESHOLD → 'reject'
 *
 * This function is synchronous and worklet-safe.
 */

import { TensorflowModel } from 'react-native-fast-tflite';
import { CONFIG } from '../constants/config';

// ── Public types ─────────────────────────────────────────────────────────────

export type LivenessDecision = 'pass' | 'uncertain' | 'reject';

export type LivenessResult = {
  /** Probability in [0, 1] that the frame is a genuine live face. */
  realProb: number;
  /** Probability in [0, 1] that the frame is a spoofing attempt. */
  spoofProb: number;
  /** High-level verdict for the calling pipeline stage. */
  decision: LivenessDecision;
};

// ── Core inference ───────────────────────────────────────────────────────────

/**
 * Run MiniFASNet liveness inference synchronously.
 *
 * @param model     Loaded TFLite MiniFASNet model.
 * @param faceData  80×80×3 uint8 cropped and resized face region (RGB).
 * @returns         LivenessResult with probabilities and decision.
 */
function parseLivenessScores(scores: Float32Array): { spoofProb: number; realProb: number } {
  if (!scores || scores.length < 2) {
    return { spoofProb: 1, realProb: 0 };
  }

  const s0 = scores[0];
  const s1 = scores[1];
  const sum = s0 + s1;

  // Logits or unnormalised outputs — softmax over spoof/live pair.
  if (sum > 1.05 || sum < 0.95 || s0 < 0 || s1 < 0) {
    const e0 = Math.exp(s0);
    const e1 = Math.exp(s1);
    const denom = e0 + e1 || 1;
    return { spoofProb: e0 / denom, realProb: e1 / denom };
  }

  const spoofProb = Math.max(0, Math.min(1, s0));
  const realProb = Math.max(0, Math.min(1, s1));
  return { spoofProb, realProb };
}

function decisionFromProbs(realProb: number): LivenessDecision {
  if (realProb > CONFIG.LIVENESS_PASS_THRESHOLD) {
    return 'pass';
  }
  if (realProb >= CONFIG.LIVENESS_UNCERTAIN_THRESHOLD) {
    return 'uncertain';
  }
  return 'reject';
}

export function checkLiveness(
  model: TensorflowModel,
  faceData: Float32Array,
): LivenessResult {
  'worklet';
  const outputs = model.runSync([faceData]);
  const scores = outputs[0] as Float32Array;
  const { spoofProb, realProb } = parseLivenessScores(scores);
  return { realProb, spoofProb, decision: decisionFromProbs(realProb) };
}

/**
 * Run liveness with both [0,1] and [0,255] inputs — TFLite quant models vary.
 * Picks the run with the highest live probability (best for phone snapshots).
 */
export function checkLivenessRobust(
  model: TensorflowModel,
  faceRgb: Uint8Array,
): LivenessResult {
  const float01 = new Float32Array(faceRgb.length);
  const float255 = new Float32Array(faceRgb.length);
  for (let i = 0; i < faceRgb.length; i++) {
    float01[i] = faceRgb[i] / 255;
    float255[i] = faceRgb[i];
  }

  const a = checkLiveness(model, float01);
  const b = checkLiveness(model, float255);
  return a.realProb >= b.realProb ? a : b;
}
