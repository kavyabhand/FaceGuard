/**
 * CLAHEModule — thin JS bridge to the native CLAHE (Contrast Limited Adaptive
 * Histogram Equalization) image processor.
 *
 * The native implementation performs per-tile histogram equalization to
 * improve face-image quality under poor lighting conditions before the frame
 * is passed to the liveness and recognition models.
 *
 * Falls back to returning the pixel data unchanged when the native module has
 * not been linked (e.g. Jest, Expo Go, simulator without a rebuild).
 */

import { NativeModules } from 'react-native';

const { CLAHEProcessorModule } = NativeModules;

export const CLAHEModule = {
  /**
   * Apply histogram equalization to a flat RGB pixel array.
   *
   * @param pixelData Flat array of pixel channel values in RGB order:
   *                  [R₀, G₀, B₀, R₁, G₁, B₁, …]. Values are in [0, 255].
   * @param width     Image width in pixels.
   * @param height    Image height in pixels.
   * @returns Promise resolving to the processed pixel array in the same
   *          flat RGB layout. Returns the input unchanged if the native
   *          module is unavailable.
   */
  applyCLAHE: (
    pixelData: number[],
    width: number,
    height: number,
  ): Promise<number[]> => {
    if (!CLAHEProcessorModule) {
      // Fallback: return data unchanged if native module unavailable
      return Promise.resolve(pixelData);
    }
    return CLAHEProcessorModule.applyCLAHE(pixelData, width, height);
  },
};
