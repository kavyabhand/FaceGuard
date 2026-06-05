/** Strip alpha from interleaved RGBA pixels. */
export function rgbaToRgb(
  rgba: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  let dst = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    rgb[dst++] = rgba[i];
    rgb[dst++] = rgba[i + 1];
    rgb[dst++] = rgba[i + 2];
  }
  return rgb;
}
