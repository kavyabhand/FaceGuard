/**
 * Capture a real face embedding from a VisionCamera preview snapshot.
 */

import type { RefObject } from 'react';
import type { Camera } from 'react-native-vision-camera';
import { ModelManager } from './ModelManager';
import { runEnrollmentEmbedding } from './runAuthPipeline';
import { captureCameraRgbImage } from '../utils/cameraSnapshot';
import { Logger } from '../utils/Logger';

/**
 * Take one preview snapshot and return a 192-D face embedding, or throw.
 */
export async function captureFaceEmbeddingFromSnapshot(
  cameraRef: RefObject<Camera | null>,
): Promise<Float32Array> {
  const camera = cameraRef.current;
  if (camera == null) {
    throw new Error('Camera is not ready. Wait a moment and try again.');
  }

  const manager = ModelManager.getInstance();
  if (!manager.isInitialized()) {
    const result = await manager.initialize();
    if (!result.success) {
      throw new Error(result.error ?? 'Face models failed to load.');
    }
  }

  const image = await captureCameraRgbImage(camera);
  const result = runEnrollmentEmbedding(
    manager.getBlazeFace(),
    manager.getRecognizer(),
    image,
    { relaxedQuality: true, skipQualityCheck: true },
  );

  if (result.stage === 'ready' && result.embedding) {
    Logger.info('captureFaceEmbedding', 'face captured OK');
    return result.embedding;
  }
  Logger.warn(
    'captureFaceEmbedding',
    `capture failed stage=${result.stage} msg=${result.message ?? ''}`,
  );
  throw new Error(
    result.message ?? 'Could not capture face. Center your face in the oval and retry.',
  );
}
