import { normalizeRgbOrientation } from '../utils/rgbOrientation';
import { rgbaToRgb } from '../utils/rgbaToRgb';

describe('rgbaToRgb', () => {
  it('strips alpha channel from 2x2 RGBA', () => {
    const rgba = new Uint8Array([
      255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 255,
    ]);
    const rgb = rgbaToRgb(rgba, 2, 2);
    expect(rgb.length).toBe(12);
    expect(rgb[0]).toBe(255);
    expect(rgb[3]).toBe(0);
    expect(rgb[11]).toBe(30);
  });
});

describe('normalizeRgbOrientation', () => {
  it('rotates landscape-left to portrait dimensions', () => {
    const pixels = new Uint8Array(6 * 4 * 3);
    pixels[0] = 99;
    const out = normalizeRgbOrientation(
      { pixels, width: 6, height: 4 },
      { orientation: 'landscape-left' },
    );
    expect(out.width).toBe(4);
    expect(out.height).toBe(6);
  });
});
