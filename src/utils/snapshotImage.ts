/**
 * Decode a JPEG snapshot file (from VisionCamera takeSnapshot) into RGB pixels.
 */

import RNFS from 'react-native-fs';
import { decode } from 'jpeg-js';
import { Buffer } from 'buffer';
import { rgbaToRgb } from './rgbaToRgb';
import {
  normalizeRgbOrientation,
  type CameraOrientation,
  type OrientationOptions,
  type RgbImage,
} from './rgbOrientation';

export type { RgbImage, CameraOrientation, OrientationOptions };
export { rgbaToRgb } from './rgbaToRgb';
export { normalizeRgbOrientation } from './rgbOrientation';

export type JpegLoadOptions = OrientationOptions;

/**
 * Read a JPEG at `filePath` and return interleaved RGB uint8 pixels.
 */
export async function loadJpegAsRgb(
  filePath: string,
  options: JpegLoadOptions = {},
): Promise<RgbImage> {
  const normalized = filePath.startsWith('file://')
    ? filePath.replace('file://', '')
    : filePath;
  const base64 = await RNFS.readFile(normalized, 'base64');
  const raw = Buffer.from(base64, 'base64');
  const decoded = decode(raw, { useTArray: true });
  if (!decoded.data || decoded.width <= 0 || decoded.height <= 0) {
    throw new Error('Failed to decode camera snapshot.');
  }
  const pixels = rgbaToRgb(decoded.data, decoded.width, decoded.height);
  return normalizeRgbOrientation(
    {
      pixels,
      width: decoded.width,
      height: decoded.height,
    },
    options,
  );
}
