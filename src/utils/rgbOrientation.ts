/**
 * Rotate / mirror RGB buffers to match on-screen portrait preview.
 */

export type RgbImage = {
  pixels: Uint8Array;
  width: number;
  height: number;
};

export type CameraOrientation =
  | 'portrait'
  | 'portrait-upside-down'
  | 'landscape-left'
  | 'landscape-right';

export type OrientationOptions = {
  orientation?: CameraOrientation;
  isMirrored?: boolean;
};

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

function rotateRgb90Clockwise(
  pixels: Uint8Array,
  width: number,
  height: number,
): RgbImage {
  const newW = height;
  const newH = width;
  const out = new Uint8Array(newW * newH * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const srcIdx = (y * width + x) * 3;
      const nx = height - 1 - y;
      const ny = x;
      const dstIdx = (ny * newW + nx) * 3;
      out[dstIdx] = pixels[srcIdx];
      out[dstIdx + 1] = pixels[srcIdx + 1];
      out[dstIdx + 2] = pixels[srcIdx + 2];
    }
  }
  return { pixels: out, width: newW, height: newH };
}

function rotateRgb180(pixels: Uint8Array, width: number, height: number): RgbImage {
  const out = new Uint8Array(pixels.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const srcIdx = (y * width + x) * 3;
      const dstIdx = ((height - 1 - y) * width + (width - 1 - x)) * 3;
      out[dstIdx] = pixels[srcIdx];
      out[dstIdx + 1] = pixels[srcIdx + 1];
      out[dstIdx + 2] = pixels[srcIdx + 2];
    }
  }
  return { pixels: out, width, height };
}

export function normalizeRgbOrientation(
  image: RgbImage,
  options: OrientationOptions = {},
): RgbImage {
  let { pixels, width, height } = image;
  const orientation = options.orientation;

  if (orientation === 'landscape-left') {
    ({ pixels, width, height } = rotateRgb90Clockwise(pixels, width, height));
  } else if (orientation === 'landscape-right') {
    let img = rotateRgb90Clockwise(pixels, width, height);
    img = rotateRgb90Clockwise(img.pixels, img.width, img.height);
    ({ pixels, width, height } = rotateRgb90Clockwise(img.pixels, img.width, img.height));
  } else if (orientation === 'portrait-upside-down') {
    ({ pixels, width, height } = rotateRgb180(pixels, width, height));
  } else if (!orientation && width > height) {
    ({ pixels, width, height } = rotateRgb90Clockwise(pixels, width, height));
  }

  if (options.isMirrored) {
    pixels = flipRgbHorizontal(pixels, width, height);
  }

  return { pixels, width, height };
}
