/**
 * Capture a still frame from the VisionCamera preview for offline ML inference.
 */

import type { Camera } from 'react-native-vision-camera';
import { loadJpegAsRgb, type RgbImage } from './snapshotImage';
import { Logger } from './Logger';

const CAMERA_WARMUP_MS = 900;
let previewWarmedUp = false;

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Reset after leaving the camera screen so the next session warms up once. */
export function resetCameraSnapshotWarmup(): void {
  previewWarmedUp = false;
}

/**
 * Prefer takePhoto (sensor capture); fall back to takeSnapshot (GPU preview).
 */
export async function captureCameraRgbImage(camera: Camera): Promise<RgbImage> {
  if (!previewWarmedUp) {
    await delay(CAMERA_WARMUP_MS);
    previewWarmedUp = true;
  }

  try {
    const photo = await camera.takePhoto({
      enableShutterSound: false,
      flash: 'off',
    });
    Logger.debug(
      'cameraSnapshot',
      `takePhoto OK: ${photo.width}x${photo.height} orient=${photo.orientation} mirrored=${photo.isMirrored}`,
    );
    return loadJpegAsRgb(photo.path, {
      orientation: photo.orientation,
      isMirrored: photo.isMirrored,
    });
  } catch (photoErr) {
    Logger.warn('cameraSnapshot', 'takePhoto failed, using takeSnapshot', photoErr);
  }

  const snapshot = await camera.takeSnapshot({ quality: 95 });
  Logger.debug(
    'cameraSnapshot',
    `takeSnapshot OK: ${snapshot.width}x${snapshot.height} orient=${snapshot.orientation}`,
  );
  return loadJpegAsRgb(snapshot.path, {
    orientation: snapshot.orientation,
    isMirrored: snapshot.isMirrored,
  });
}
