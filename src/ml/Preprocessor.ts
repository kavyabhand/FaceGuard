/**
 * Preprocessor — image quality gating and model-specific crop/resize.
 *
 * Responsibilities:
 *   1. checkImageQuality()        → reject over/underexposed or blurry frames
 *   2. computeLaplacianVariance() → Laplacian-based sharpness metric
 *   3. cropAndResize()            → nearest-neighbour crop + resize for model inputs
 *
 * All functions are pure and synchronous so they can run inside a VisionCamera
 * frame processor worklet.
 *
 * Pixel format assumption throughout: packed RGB uint8, 3 bytes per pixel,
 * row-major, no padding between rows.
 */

import { CONFIG } from '../constants/config';
import { BoundingBox } from './BlazeFaceDetector';

// ── Public types ─────────────────────────────────────────────────────────────

export type QualityCheck = {
  pass: boolean;
  reason?: 'blurry' | 'overexposed' | 'underexposed' | 'face_too_small' | 'face_off_center';
  message?: string;
};

// ProcessedFrame is returned by higher-level pipeline code that calls all three
// helpers; we export the type here so screen components can reference it.
export type ProcessedFrame = {
  /** 128×128×3 uint8 input for BlazeFace. */
  blazeInput: Uint8Array;
  /** 80×80×3 uint8 input for MiniFASNet. */
  livenessInput: Uint8Array;
  /** 112×112×3 uint8 input for MobileFaceNet. */
  recognizerInput: Uint8Array;
  /** Laplacian variance of the full frame — stored for telemetry. */
  sharpnessScore: number;
  /** Normalised bounding box of the detected face. */
  faceBox: BoundingBox;
};

// ── Sharpness ────────────────────────────────────────────────────────────────

/**
 * Estimate image sharpness via the variance of the discrete Laplacian.
 *
 * Algorithm:
 *   1. Convert to greyscale using ITU-R BT.601 luma coefficients.
 *   2. Apply a 3×3 cross Laplacian kernel (no diagonals) to each interior pixel.
 *   3. Return the variance of the absolute Laplacian response values.
 *
 * A higher value indicates a sharper image.  Empirically, faces acceptable for
 * recognition have variance ≥ CONFIG.LAPLACIAN_VARIANCE_MIN (default 100).
 *
 * @param pixels  Packed RGB uint8 array, length = width × height × 3.
 * @param width   Image width in pixels.
 * @param height  Image height in pixels.
 * @returns       Laplacian variance (sharpness score).
 */
export function computeLaplacianVariance(
  pixels: Uint8Array,
  width: number,
  height: number
): number {
  const n = width * height;

  // Step 1: greyscale
  const gray = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const base = i * 3;
    gray[i] = 0.299 * pixels[base] + 0.587 * pixels[base + 1] + 0.114 * pixels[base + 2];
  }

  // Step 2: Laplacian over interior pixels, accumulate for variance
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      // 4-connected Laplacian: top + bottom + left + right − 4×centre
      const lap = Math.abs(
        gray[idx - width] +
          gray[idx + width] +
          gray[idx - 1] +
          gray[idx + 1] -
          4 * gray[idx]
      );
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }

  if (count === 0) return 0;
  const mean = sum / count;
  // Variance = E[x²] − (E[x])²
  return sumSq / count - mean * mean;
}

// ── Quality gating ───────────────────────────────────────────────────────────

/**
 * Reject frames that are too bright, too dark, or too blurry for reliable
 * face recognition.  Should be called before expensive model inference.
 *
 * @param pixels  Packed RGB uint8 array.
 * @param width   Frame width in pixels.
 * @param height  Frame height in pixels.
 * @returns       QualityCheck result.
 */
export function checkImageQuality(
  pixels: Uint8Array,
  width: number,
  height: number
): QualityCheck {
  const pixelCount = pixels.length / 3;

  // Brightness check: average luma across all pixels
  let totalBrightness = 0;
  for (let i = 0; i < pixels.length; i += 3) {
    totalBrightness +=
      0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
  }
  const avgBrightness = totalBrightness / pixelCount;

  if (avgBrightness > 220) {
    return {
      pass: false,
      reason: 'overexposed',
      message: 'Too bright. Find shade.',
    };
  }
  if (avgBrightness < 30) {
    return {
      pass: false,
      reason: 'underexposed',
      message: 'Too dark. Improve lighting.',
    };
  }

  // Sharpness check
  const sharpness = computeLaplacianVariance(pixels, width, height);
  if (sharpness < CONFIG.LAPLACIAN_VARIANCE_MIN) {
    return {
      pass: false,
      reason: 'blurry',
      message: 'Blurry image — wipe camera lens or improve lighting.',
    };
  }

  return { pass: true };
}

// ── Crop and resize ──────────────────────────────────────────────────────────

/**
 * Crop the face region from a full frame and resize it to targetSize×targetSize.
 *
 * A padding margin (CONFIG.FACE_PADDING_RATIO) is added around the normalised
 * bounding box before cropping so that contextual pixels (ears, chin) are
 * included — this improves liveness and recognition accuracy.
 *
 * Resize algorithm: nearest-neighbour (integer floor sampling).  This is fast
 * and sufficient for uint8 model inputs where sub-pixel accuracy is not needed.
 *
 * @param pixels      Packed RGB uint8 array of the source frame.
 * @param frameWidth  Source frame width in pixels.
 * @param frameHeight Source frame height in pixels.
 * @param box         Normalised (0–1) bounding box from BlazeFace.
 * @param targetSize  Square output size in pixels (e.g. 80, 112, 128).
 * @returns           Packed RGB uint8 array of length targetSize × targetSize × 3.
 */
export function cropAndResize(
  pixels: Uint8Array,
  frameWidth: number,
  frameHeight: number,
  box: BoundingBox,
  targetSize: number
): Uint8Array {
  const padding = CONFIG.FACE_PADDING_RATIO;

  // Expand bounding box by padding fraction, clamped to frame bounds.
  const x1 = Math.max(0,            (box.x1 - padding) * frameWidth);
  const y1 = Math.max(0,            (box.y1 - padding) * frameHeight);
  const x2 = Math.min(frameWidth,   (box.x2 + padding) * frameWidth);
  const y2 = Math.min(frameHeight,  (box.y2 + padding) * frameHeight);

  const cropW = x2 - x1;
  const cropH = y2 - y1;

  const result = new Uint8Array(targetSize * targetSize * 3);

  for (let dy = 0; dy < targetSize; dy++) {
    for (let dx = 0; dx < targetSize; dx++) {
      // Map destination pixel back to source coordinates (floor for nearest-neighbour)
      const srcX = Math.min(
        Math.floor(x1 + (dx / targetSize) * cropW),
        frameWidth - 1
      );
      const srcY = Math.min(
        Math.floor(y1 + (dy / targetSize) * cropH),
        frameHeight - 1
      );

      const srcIdx = (srcY * frameWidth + srcX) * 3;
      const dstIdx = (dy * targetSize + dx) * 3;

      result[dstIdx]     = pixels[srcIdx];
      result[dstIdx + 1] = pixels[srcIdx + 1];
      result[dstIdx + 2] = pixels[srcIdx + 2];
    }
  }

  return result;
}
