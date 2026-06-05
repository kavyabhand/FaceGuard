/**
 * Google ML Kit face detection for active liveness (blink / head turn).
 * Runs offline on still frames from the camera snapshot path.
 */

import FaceDetection, { type Face } from '@react-native-ml-kit/face-detection';
import type { LivenessFace } from './ActiveLiveness';

function normalizeImageUrl(path: string): string {
  if (path.startsWith('file://') || path.startsWith('http')) {
    return path;
  }
  return `file://${path}`;
}

export function mlKitFaceToLivenessFace(face: Face): LivenessFace {
  return {
    leftEyeOpenProbability: face.leftEyeOpenProbability,
    rightEyeOpenProbability: face.rightEyeOpenProbability,
    landmarks: {
      noseBase: face.landmarks?.noseBase ?? null,
    },
    frame: { width: face.frame.width },
  };
}

/** Pick the largest detected face (primary subject in the oval). */
function selectPrimaryFace(faces: Face[]): Face | null {
  if (faces.length === 0) {
    return null;
  }
  return faces.reduce((best, face) => {
    const area = face.frame.width * face.frame.height;
    const bestArea = best.frame.width * best.frame.height;
    return area > bestArea ? face : best;
  });
}

/**
 * Detect one face with eye-open probabilities and nose landmark for active liveness.
 */
export async function detectPrimaryFaceForLiveness(
  imagePath: string,
): Promise<LivenessFace | null> {
  const faces = await FaceDetection.detect(normalizeImageUrl(imagePath), {
    performanceMode: 'fast',
    landmarkMode: 'all',
    classificationMode: 'all',
    minFaceSize: 0.12,
  });
  const primary = selectPrimaryFace(faces);
  return primary != null ? mlKitFaceToLivenessFace(primary) : null;
}
