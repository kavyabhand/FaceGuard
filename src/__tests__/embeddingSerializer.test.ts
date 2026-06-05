/**
 * Unit tests for Float32Array ↔ Base64 serialisation helpers.
 *
 * embeddingToBase64  converts a Float32Array to a Base64 string.
 * base64ToEmbedding  reverses that process.
 *
 * A 192-element Float32Array occupies exactly 768 bytes.
 * Base64 encodes every 3 bytes as 4 characters, with padding to the nearest 4:
 *   768 / 3 * 4 = 1024 characters.
 */

import { embeddingToBase64, base64ToEmbedding } from '../ml/MobileFaceNetRecognizer';
import { CONFIG } from '../constants/config';

const DIM = CONFIG.EMBEDDING_DIMENSION;
const BYTE_LENGTH = DIM * 4;
const BASE64_LENGTH = Math.ceil(BYTE_LENGTH / 3) * 4;

// ── Round-trip fidelity ───────────────────────────────────────────────────────

describe('embedding serialization', () => {
  it('roundtrips a Float32Array through base64 with no data loss', () => {
    const original = new Float32Array(DIM);
    for (let i = 0; i < DIM; i++) original[i] = Math.sin(i) - 0.5;

    const b64 = embeddingToBase64(original);
    const recovered = base64ToEmbedding(b64);

    expect(recovered.length).toBe(DIM);
    for (let i = 0; i < DIM; i++) {
      expect(recovered[i]).toBeCloseTo(original[i], 5);
    }
  });

  it('roundtrips an all-zeros embedding', () => {
    const original = new Float32Array(DIM); // default-initialised to 0
    const b64 = embeddingToBase64(original);
    const recovered = base64ToEmbedding(b64);
    expect(recovered.every(v => v === 0)).toBe(true);
  });

  it('roundtrips extreme float values (max / min Float32)', () => {
    const original = new Float32Array(DIM);
    for (let i = 0; i < DIM; i++) {
      // Alternate between large positive and large negative values.
      original[i] = i % 2 === 0 ? 3.4028235e38 : -3.4028235e38;
    }
    const b64 = embeddingToBase64(original);
    const recovered = base64ToEmbedding(b64);
    for (let i = 0; i < DIM; i++) {
      // Use exact equality — IEEE 754 round-trip through bytes must be lossless.
      expect(recovered[i]).toBe(original[i]);
    }
  });

  // ── Output format ─────────────────────────────────────────────────────────

  it('base64 string has correct length for configured Float32 embedding', () => {
    const v = new Float32Array(DIM);
    const b64 = embeddingToBase64(v);
    expect(b64.length).toBe(BASE64_LENGTH);
  });

  it('produces a valid Base64 string (only [A-Za-z0-9+/=] characters)', () => {
    const v = new Float32Array(DIM);
    for (let i = 0; i < DIM; i++) v[i] = (i % 17) / 17;
    const b64 = embeddingToBase64(v);
    expect(/^[A-Za-z0-9+/]+=*$/.test(b64)).toBe(true);
  });

  it('different embeddings produce different base64 strings', () => {
    const a = new Float32Array(DIM).fill(0.1);
    const b = new Float32Array(DIM).fill(0.9);
    expect(embeddingToBase64(a)).not.toBe(embeddingToBase64(b));
  });

  // ── Byte-length correctness ───────────────────────────────────────────────

  it('recovered array has correct byteLength for configured embedding', () => {
    const original = new Float32Array(DIM);
    const recovered = base64ToEmbedding(embeddingToBase64(original));
    expect(recovered.byteLength).toBe(BYTE_LENGTH);
  });
});
