/**
 * Unit tests for the mathematical utilities in MobileFaceNetRecognizer.
 *
 * cosineSimilarity maps raw dot-product [-1, 1] to the [0, 1] range:
 *   similarity = (dot + 1) / 2
 *
 * l2Normalize returns a unit vector or the original zero vector unchanged.
 */

import { cosineSimilarity, l2Normalize } from '../ml/MobileFaceNetRecognizer';

// ── cosineSimilarity ──────────────────────────────────────────────────────────

describe('cosineSimilarity', () => {
  it('returns ~1.0 for identical normalized vectors', () => {
    // Unit vector along first axis: dot product = 1 → mapped to (1+1)/2 = 1.0
    const v = new Float32Array([1, 0, 0, 0]);
    expect(cosineSimilarity(v, v)).toBeCloseTo(1.0, 2);
  });

  it('returns ~0.5 for orthogonal vectors (mapped to [0,1])', () => {
    // Orthogonal unit vectors: dot product = 0 → mapped to (0+1)/2 = 0.5
    const a = new Float32Array([1, 0]);
    const b = new Float32Array([0, 1]);
    expect(cosineSimilarity(a, b)).toBeCloseTo(0.5, 2);
  });

  it('returns ~0.0 for opposite vectors', () => {
    // Antipodal unit vectors: dot product = -1 → mapped to (-1+1)/2 = 0.0
    const a = new Float32Array([1, 0]);
    const b = new Float32Array([-1, 0]);
    expect(cosineSimilarity(a, b)).toBeCloseTo(0.0, 2);
  });

  it('returns 1.0 for identical 192-dim unit vectors', () => {
    // Edge case: full-size embedding that matches itself perfectly.
    const v = new Float32Array(192).fill(1 / Math.sqrt(192));
    expect(cosineSimilarity(v, v)).toBeCloseTo(1.0, 4);
  });

  it('clamps output to [0, 1] even for slight floating-point overshoots', () => {
    // Identical vectors should never return > 1.0 due to fp rounding.
    const v = new Float32Array([1, 0]);
    const result = cosineSimilarity(v, v);
    expect(result).toBeGreaterThanOrEqual(0);
    expect(result).toBeLessThanOrEqual(1);
  });

  it('is commutative: similarity(a, b) === similarity(b, a)', () => {
    const a = new Float32Array([0.6, 0.8]);
    const b = new Float32Array([0.8, 0.6]);
    expect(cosineSimilarity(a, b)).toBeCloseTo(cosineSimilarity(b, a), 6);
  });
});

// ── l2Normalize ───────────────────────────────────────────────────────────────

describe('l2Normalize', () => {
  it('produces a unit vector', () => {
    const v = new Float32Array([3, 4]);
    const n = l2Normalize(v);
    const magnitude = Math.sqrt(n[0] * n[0] + n[1] * n[1]);
    expect(magnitude).toBeCloseTo(1.0, 5);
  });

  it('does not mutate the input', () => {
    const v = new Float32Array([3, 4]);
    const original0 = v[0];
    const original1 = v[1];
    l2Normalize(v);
    expect(v[0]).toBe(original0);
    expect(v[1]).toBe(original1);
  });

  it('handles zero vector without throwing', () => {
    const v = new Float32Array([0, 0, 0]);
    const n = l2Normalize(v);
    expect(n[0]).toBe(0);
    expect(n[1]).toBe(0);
    expect(n[2]).toBe(0);
  });

  it('handles a 192-dimensional vector', () => {
    const v = new Float32Array(192);
    for (let i = 0; i < 192; i++) v[i] = Math.sin(i);
    const n = l2Normalize(v);
    let normSq = 0;
    for (let i = 0; i < 192; i++) normSq += n[i] * n[i];
    expect(Math.sqrt(normSq)).toBeCloseTo(1.0, 5);
  });

  it('handles a single-element vector', () => {
    const v = new Float32Array([5]);
    const n = l2Normalize(v);
    expect(n[0]).toBeCloseTo(1.0, 5);
  });
});
