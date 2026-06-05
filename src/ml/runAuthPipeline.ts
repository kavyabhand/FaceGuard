/**
 * JS-thread face auth pipeline — runs BlazeFace → MiniFASNet → MobileFaceNet
 * on RGB pixels from a camera snapshot (no VisionCamera worklets required).
 */

import type { TensorflowModel } from 'react-native-fast-tflite';
import { CONFIG } from '../constants/config';
import {
  detectFaceRobust,
  type BoundingBox,
  type FaceDetectionResult,
} from './BlazeFaceDetector';
import { Logger } from '../utils/Logger';
import { checkLivenessRobust } from './MiniFASNetLiveness';
import { extractEmbedding } from './MobileFaceNetRecognizer';
import {
  checkImageQuality,
  computeLaplacianVariance,
  cropAndResize,
} from './Preprocessor';
import type { RgbImage } from '../utils/snapshotImage';

export type PipelineStage =
  | 'no_face'
  | 'quality_fail'
  | 'spoof'
  | 'uncertain'
  | 'ready'
  | 'error';

export type PipelineResult = {
  stage: PipelineStage;
  message?: string;
  box?: BoundingBox;
  livenessScore?: number;
  embedding?: Float32Array;
  livenessMethod?: string;
};

type PipelineOptions = {
  /** Skip strict brightness/sharpness gates (preview snapshots). */
  relaxedQuality?: boolean;
  /** Skip Laplacian gate entirely (enrollment snapshots are often soft). */
  skipQualityCheck?: boolean;
};

function uint8ToFloat01(rgb: Uint8Array): Float32Array {
  const out = new Float32Array(rgb.length);
  for (let i = 0; i < rgb.length; i++) {
    out[i] = rgb[i] / 255;
  }
  return out;
}

function uint8ToFloat255(rgb: Uint8Array): Float32Array {
  const out = new Float32Array(rgb.length);
  for (let i = 0; i < rgb.length; i++) {
    out[i] = rgb[i];
  }
  return out;
}

/**
 * Crop upper-center region where the enrollment/attendance oval sits.
 */
function focusCropForFaceOval(
  pixels: Uint8Array,
  width: number,
  height: number,
): { pixels: Uint8Array; width: number; height: number } {
  const regionH = Math.floor(height * 0.78);
  const size = Math.min(width, regionH);
  const cropX = Math.floor((width - size) / 2);
  const cropY = Math.floor(height * 0.06);
  const cropped = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) {
    const srcY = Math.min(height - 1, cropY + y);
    for (let x = 0; x < size; x++) {
      const srcX = Math.min(width - 1, cropX + x);
      const srcIdx = (srcY * width + srcX) * 3;
      const dstIdx = (y * size + x) * 3;
      cropped[dstIdx] = pixels[srcIdx];
      cropped[dstIdx + 1] = pixels[srcIdx + 1];
      cropped[dstIdx + 2] = pixels[srcIdx + 2];
    }
  }
  return { pixels: cropped, width: size, height: size };
}

/** Center square crop (full frame — fallback when oval crop misses). */
function centerSquareCrop(
  pixels: Uint8Array,
  width: number,
  height: number,
): { pixels: Uint8Array; width: number; height: number } {
  const size = Math.min(width, height);
  const cropX = Math.floor((width - size) / 2);
  const cropY = Math.floor((height - size) / 2);
  const cropped = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) {
    const srcY = Math.min(height - 1, cropY + y);
    for (let x = 0; x < size; x++) {
      const srcX = Math.min(width - 1, cropX + x);
      const srcIdx = (srcY * width + srcX) * 3;
      const dstIdx = (y * size + x) * 3;
      cropped[dstIdx] = pixels[srcIdx];
      cropped[dstIdx + 1] = pixels[srcIdx + 1];
      cropped[dstIdx + 2] = pixels[srcIdx + 2];
    }
  }
  return { pixels: cropped, width: size, height: size };
}

function flipRgbHorizontal(
  pixels: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const out = new Uint8Array(pixels.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const srcIdx = (y * width + x) * 3;
      const dstX = width - 1 - x;
      const dstIdx = (y * width + dstX) * 3;
      out[dstIdx] = pixels[srcIdx];
      out[dstIdx + 1] = pixels[srcIdx + 1];
      out[dstIdx + 2] = pixels[srcIdx + 2];
    }
  }
  return out;
}

function mirrorBox(box: BoundingBox): BoundingBox {
  return { x1: 1 - box.x2, y1: box.y1, x2: 1 - box.x1, y2: box.y2 };
}

function runBlazeOnSquare(
  blaze: TensorflowModel,
  square: { pixels: Uint8Array; width: number; height: number },
  mirror: boolean,
): FaceDetectionResult | null {
  const pixels = mirror
    ? flipRgbHorizontal(square.pixels, square.width, square.height)
    : square.pixels;

  const blazeCrop = cropAndResize(
    pixels,
    square.width,
    square.height,
    { x1: 0, y1: 0, x2: 1, y2: 1 },
    CONFIG.BLAZEFACE_INPUT_SIZE,
  );

  const attempts: Float32Array[] = [
    uint8ToFloat01(blazeCrop),
    uint8ToFloat255(blazeCrop),
  ];

  let tooSmall: FaceDetectionResult | null = null;
  let bestConf = -1;
  let best: FaceDetectionResult | null = null;

  for (const input of attempts) {
    const detection = detectFaceRobust(blaze, input);
    if (detection != null && detection.detected) {
      if (detection.confidence > bestConf) {
        bestConf = detection.confidence;
        best = mirror
          ? { ...detection, box: mirrorBox(detection.box) }
          : detection;
      }
    } else if (detection != null && !detection.detected && detection.tooSmall) {
      tooSmall = detection;
    }
  }

  return best ?? tooSmall;
}

function runBlazeDetect(
  blaze: TensorflowModel,
  image: RgbImage,
): FaceDetectionResult | null {
  const crops = [
    focusCropForFaceOval(image.pixels, image.width, image.height),
    centerSquareCrop(image.pixels, image.width, image.height),
  ];

  let tooSmall: FaceDetectionResult | null = null;

  for (const square of crops) {
    for (const mirror of [false, true]) {
      const detection = runBlazeOnSquare(blaze, square, mirror);
      if (detection?.detected) {
        return detection;
      }
      if (detection != null && !detection.detected && detection.tooSmall) {
        tooSmall = detection;
      }
    }
  }

  return tooSmall;
}

function checkSnapshotQuality(
  pixels: Uint8Array,
  width: number,
  height: number,
  relaxed: boolean,
  skip: boolean,
): { pass: boolean; message?: string } {
  if (skip) {
    return { pass: true };
  }
  if (!relaxed) {
    const q = checkImageQuality(pixels, width, height);
    return { pass: q.pass, message: q.message };
  }

  const sharpness = computeLaplacianVariance(pixels, width, height);
  if (sharpness < CONFIG.SNAPSHOT_LAPLACIAN_VARIANCE_MIN) {
    Logger.debug(
      'runAuthPipeline',
      `snapshot sharpness ${sharpness.toFixed(1)} < ${CONFIG.SNAPSHOT_LAPLACIAN_VARIANCE_MIN}`,
    );
    return {
      pass: false,
      message: 'Hold steady and ensure your face is in the oval.',
    };
  }
  return { pass: true };
}

/**
 * Enrollment: detect face and return a single MobileFaceNet embedding.
 */
export function runEnrollmentEmbedding(
  blaze: TensorflowModel,
  recognizer: TensorflowModel,
  image: RgbImage,
  options: PipelineOptions = { relaxedQuality: true },
): PipelineResult {
  try {
    const quality = checkSnapshotQuality(
      image.pixels,
      image.width,
      image.height,
      options.relaxedQuality ?? false,
      options.skipQualityCheck ?? false,
    );
    if (!quality.pass) {
      return { stage: 'quality_fail', message: quality.message ?? 'Image quality too low' };
    }

    const detection = runBlazeDetect(blaze, image);
    if (detection == null) {
      return { stage: 'no_face', message: 'No face detected — center your face in the oval' };
    }
    if (!detection.detected) {
      return {
        stage: 'quality_fail',
        message: detection.tooSmall
          ? 'Move closer so your face fills the oval'
          : 'No face detected — center your face in the oval',
      };
    }

    const square = focusCropForFaceOval(image.pixels, image.width, image.height);
    const recogCrop = cropAndResize(
      square.pixels,
      square.width,
      square.height,
      detection.box,
      CONFIG.MOBILEFACENET_INPUT_SIZE,
    );
    const recogInput = new Float32Array(recogCrop.length);
    for (let i = 0; i < recogCrop.length; i++) {
      recogInput[i] = recogCrop[i] / 127.5 - 1;
    }
    const embedding = extractEmbedding(recognizer, recogInput);
    return { stage: 'ready', box: detection.box, embedding };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { stage: 'error', message };
  }
}

/**
 * Attendance: full detect → liveness → embedding pipeline.
 */
export function runAttendancePipeline(
  blaze: TensorflowModel,
  liveness: TensorflowModel,
  recognizer: TensorflowModel,
  image: RgbImage,
  options: PipelineOptions = { relaxedQuality: true },
): PipelineResult {
  try {
    const quality = checkSnapshotQuality(
      image.pixels,
      image.width,
      image.height,
      options.relaxedQuality ?? false,
      options.skipQualityCheck ?? false,
    );
    if (!quality.pass) {
      return { stage: 'quality_fail', message: quality.message ?? 'Image quality too low' };
    }

    const detection = runBlazeDetect(blaze, image);
    if (detection == null) {
      return { stage: 'no_face', message: 'Position your face in the oval' };
    }
    if (!detection.detected) {
      return {
        stage: 'quality_fail',
        message: detection.tooSmall
          ? 'Move closer to the camera'
          : 'Position your face in the oval',
      };
    }

    const square = focusCropForFaceOval(image.pixels, image.width, image.height);
    const liveCrop = cropAndResize(
      square.pixels,
      square.width,
      square.height,
      detection.box,
      CONFIG.MINIFASNET_INPUT_SIZE,
    );
    const liveResult = checkLivenessRobust(liveness, liveCrop);
    Logger.debug(
      'runAuthPipeline',
      `liveness real=${liveResult.realProb.toFixed(3)} decision=${liveResult.decision}`,
    );
    if (liveResult.realProb < CONFIG.LIVENESS_REJECT_THRESHOLD) {
      return { stage: 'spoof', livenessScore: liveResult.realProb, box: detection.box };
    }
    // Passive-only on device: uncertain scores still proceed to recognition.

    const recogCrop = cropAndResize(
      square.pixels,
      square.width,
      square.height,
      detection.box,
      CONFIG.MOBILEFACENET_INPUT_SIZE,
    );
    const recogInput = new Float32Array(recogCrop.length);
    for (let i = 0; i < recogCrop.length; i++) {
      recogInput[i] = recogCrop[i] / 127.5 - 1;
    }
    const embedding = extractEmbedding(recognizer, recogInput);
    return {
      stage: 'ready',
      box: detection.box,
      livenessScore: liveResult.realProb,
      embedding,
      livenessMethod: 'passive',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { stage: 'error', message };
  }
}
