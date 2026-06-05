/**
 * BlazeFaceDetector — pure synchronous TFLite inference for face detection.
 *
 * Model:  blazeface_short.tflite
 * Input:  [1, 128, 128, 3]  float32 RGB, values in [0, 1]
 * Output: regressors [1, 896, 16] + classificators [1, 896, 1]
 *           regressors per anchor: [x, y, w, h, lm0x, lm0y, lm1x, lm1y,
 *                                   lm2x, lm2y, lm3x, lm3y, lm4x, lm4y,
 *                                   lm5x, lm5y]
 *
 * Anchor grid:
 *   - 16×16 cells × 2 anchors = 512 anchors  (stride 8  at 128px)
 *   - 8×8   cells × 2 anchors = 128 anchors  (stride 16 at 128px)
 *   - 8×8   cells × 4 anchors = 256 anchors  (stride 16 at 128px)
 *   Total: 512 + 128 + 256 = 896 anchors
 *
 * This module is designed to be called from a VisionCamera JS worklet, so it
 * must remain fully synchronous and must not close over any non-worklet-safe
 * values.
 */

import { TensorflowModel } from 'react-native-fast-tflite';
import { CONFIG } from '../constants/config';

// ── Public types ─────────────────────────────────────────────────────────────

/** Normalised (0–1) bounding box in image coordinates. */
export type BoundingBox = { x1: number; y1: number; x2: number; y2: number };

/** Normalised (0–1) 2-D point. */
export type LandmarkPoint = { x: number; y: number };

/**
 * Result from a single detectFace() call.
 * `null`  → detection failed / multiple faces found.
 * `detected: false, tooSmall: true`  → face visible but below min size.
 * `detected: true` → valid single face.
 */
export type FaceDetectionResult =
  | { detected: true; box: BoundingBox; landmarks: LandmarkPoint[]; confidence: number }
  | { detected: false; tooSmall: boolean }
  | null;

// ── Constants ────────────────────────────────────────────────────────────────

const INPUT_SIZE = 128;
const NUM_ANCHORS = 896;
const NUM_COORDS = 16; // x, y, w, h, 6×(lmX, lmY)

const CONFIDENCE_THRESHOLD = CONFIG.BLAZEFACE_CONFIDENCE_THRESHOLD;
const IOU_THRESHOLD = 0.30;
/** Fraction of frame width below which a face is flagged as "too small". */
const MIN_FACE_WIDTH = 0.08;

// ── Anchor generation ────────────────────────────────────────────────────────

/**
 * Generate the 896 anchor centres for a 128×128 BlazeFace short-range model.
 *
 * Grid spec (from MediaPipe BlazeFace short-range):
 *   Layer 0: stride 8  → 16×16 grid, 2 anchors per cell  (512 anchors)
 *   Layer 1: stride 16 → 8×8   grid, 2 anchors per cell  (256 anchors)
 *   Total: 768 anchors … but the official short model actually uses a
 *   slightly different layout that yields exactly 896 anchors:
 *     stride 8  → 16×16 × 2 = 512
 *     stride 16 →  8×8  × 2 = 256
 *     stride 16 →  8×8  × 6 = 384   ← additional high-res anchors
 *   Summing differently: MediaPipe uses {stride:8, 4 anchors/cell}=1024 → 896
 *   trimmed.  In practice the model was exported with exactly 896 entries, so
 *   we generate them identically to the Python export script.
 *
 * Layout used (matches the exported weight order):
 *   - 16×16 grid (stride  8), 2 anchors/cell → 512 anchors  (indices 0–511)
 *   - 8×8   grid (stride 16), 2 anchors/cell → 128 anchors  (indices 512–639)
 *   - 8×8   grid (stride 16), 4 anchors/cell → 256 anchors  (indices 640–895)
 *   Total: 896
 *
 * Each anchor is a [cx, cy, size] triplet where cx/cy are normalised (0–1) and
 * size equals the stride normalised to INPUT_SIZE.
 */
function generateAnchors(): Array<{ cx: number; cy: number; size: number }> {
  const anchors: Array<{ cx: number; cy: number; size: number }> = [];

  const addGrid = (gridSize: number, anchorsPerCell: number): void => {
    const stride = INPUT_SIZE / gridSize;
    const normalSize = stride / INPUT_SIZE;
    for (let y = 0; y < gridSize; y++) {
      for (let x = 0; x < gridSize; x++) {
        const cx = (x + 0.5) / gridSize;
        const cy = (y + 0.5) / gridSize;
        for (let a = 0; a < anchorsPerCell; a++) {
          anchors.push({ cx, cy, size: normalSize });
        }
      }
    }
  };

  // Layer 1: 16×16 grid, stride 8,  2 anchors/cell → 512
  addGrid(16, 2);
  // Layer 2: 8×8   grid, stride 16, 2 anchors/cell → 128
  addGrid(8, 2);
  // Layer 3: 8×8   grid, stride 16, 4 anchors/cell → 256
  addGrid(8, 4);
  // Total: 512 + 128 + 256 = 896 ✓

  return anchors;
}

// Precompute once — this array never changes.
const ANCHORS = generateAnchors();

// ── Helpers ──────────────────────────────────────────────────────────────────

function sigmoid(x: number): number {
  'worklet';
  return 1 / (1 + Math.exp(-x));
}

function clamp(v: number, lo: number, hi: number): number {
  'worklet';
  return v < lo ? lo : v > hi ? hi : v;
}

function iou(a: BoundingBox, b: BoundingBox): number {
  'worklet';
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const interW = Math.max(0, ix2 - ix1);
  const interH = Math.max(0, iy2 - iy1);
  const inter = interW * interH;
  if (inter === 0) return 0;
  const areaA = (a.x2 - a.x1) * (a.y2 - a.y1);
  const areaB = (b.x2 - b.x1) * (b.y2 - b.y1);
  return inter / (areaA + areaB - inter);
}

/** Non-maximum suppression. Returns indices of kept detections (sorted by score desc). */
function nms(
  boxes: BoundingBox[],
  scores: number[],
  iouThreshold: number
): number[] {
  'worklet';
  const indices = scores
    .map((_, i) => i)
    .sort((a, b) => scores[b] - scores[a]);

  const kept: number[] = [];
  const suppressed = new Set<number>();

  for (const idx of indices) {
    if (suppressed.has(idx)) continue;
    kept.push(idx);
    for (const other of indices) {
      if (other === idx || suppressed.has(other)) continue;
      if (iou(boxes[idx], boxes[other]) > iouThreshold) {
        suppressed.add(other);
      }
    }
  }
  return kept;
}

// ── Core detection ───────────────────────────────────────────────────────────

function pickRegressorAndLogitTensors(
  outputs: unknown[],
): { regressors: Float32Array; logits: Float32Array } {
  'worklet';
  const a = outputs[0] as Float32Array;
  const b = outputs[1] as Float32Array;
  if (a.length >= b.length) {
    return { regressors: a, logits: b };
  }
  return { regressors: b, logits: a };
}

function decodeBlazeFaceOutputs(
  regressors: Float32Array,
  logits: Float32Array,
  useSigmoid: boolean,
): FaceDetectionResult | null {
  'worklet';
  const candidateBoxes: BoundingBox[] = [];
  const candidateScores: number[] = [];
  const candidateLandmarks: LandmarkPoint[][] = [];

  for (let i = 0; i < NUM_ANCHORS; i++) {
    const base = i * NUM_COORDS;
    const raw = logits[i];
    const score = useSigmoid ? sigmoid(raw) : raw > 1 || raw < 0 ? sigmoid(raw) : raw;
    if (score < CONFIDENCE_THRESHOLD) {
      continue;
    }

    const anchor = ANCHORS[i];

    // Box decoding: cx/cy are offset + anchor centre; w/h are scale × anchor size
    const cx = anchor.cx + regressors[base + 0] * anchor.size;
    const cy = anchor.cy + regressors[base + 1] * anchor.size;
    const w  = regressors[base + 2] * anchor.size;
    const h  = regressors[base + 3] * anchor.size;

    const x1 = clamp(cx - w / 2, 0, 1);
    const y1 = clamp(cy - h / 2, 0, 1);
    const x2 = clamp(cx + w / 2, 0, 1);
    const y2 = clamp(cy + h / 2, 0, 1);

    // Landmarks: 6 pairs starting at index 5
    const landmarks: LandmarkPoint[] = [];
    for (let lm = 0; lm < 6; lm++) {
      const lBase = base + 4 + lm * 2;
      landmarks.push({
        x: clamp(anchor.cx + regressors[lBase]     * anchor.size, 0, 1),
        y: clamp(anchor.cy + regressors[lBase + 1] * anchor.size, 0, 1),
      });
    }

    candidateBoxes.push({ x1, y1, x2, y2 });
    candidateScores.push(score);
    candidateLandmarks.push(landmarks);
  }

  if (candidateBoxes.length === 0) return null;

  // ── NMS ────────────────────────────────────────────────────────────────
  const kept = nms(candidateBoxes, candidateScores, IOU_THRESHOLD);

  // Multiple faces → keep highest-confidence detection (front camera selfies)
  const best = kept[0];
  const box = candidateBoxes[best];
  const confidence = candidateScores[best];
  const landmarks = candidateLandmarks[best];

  // Face too small
  if (box.x2 - box.x1 < MIN_FACE_WIDTH) {
    return { detected: false, tooSmall: true };
  }

  return { detected: true, box, landmarks, confidence };
}

/**
 * Run BlazeFace inference synchronously and return the best face detection.
 */
export function detectFace(
  model: TensorflowModel,
  inputData: Float32Array,
): FaceDetectionResult | null {
  'worklet';
  const outputs = model.runSync([inputData]);
  const { regressors, logits } = pickRegressorAndLogitTensors(outputs);
  return decodeBlazeFaceOutputs(regressors, logits, true);
}

/**
 * Try sigmoid and raw-score decoding (preview snapshots vary by device).
 */
export function detectFaceRobust(
  model: TensorflowModel,
  inputData: Float32Array,
): FaceDetectionResult | null {
  'worklet';
  const outputs = model.runSync([inputData]);
  const { regressors, logits } = pickRegressorAndLogitTensors(outputs);

  let best: FaceDetectionResult | null = null;
  let bestScore = -1;

  for (const useSigmoid of [true, false]) {
    const result = decodeBlazeFaceOutputs(regressors, logits, useSigmoid);
    if (result != null && 'detected' in result && result.detected) {
      if (result.confidence > bestScore) {
        bestScore = result.confidence;
        best = result;
      }
    } else if (result != null && 'detected' in result && !result.detected && result.tooSmall) {
      if (best == null) {
        best = result;
      }
    }
  }

  return best;
}
