/**
 * MobileFaceNetRecognizer — face embedding extraction and matching.
 *
 * Model:  mobilefacenet_arcface_int8.tflite
 * Input:  [1, 112, 112, 3]  uint8
 * Output: [1, 192]          float32  → raw embedding vector
 *
 * The pipeline:
 *   1. extractEmbedding() → run model + L2-normalise output
 *   2. matchAgainstDatabase() → cosine similarity vs each stored template,
 *      return best hit if similarity ≥ CONFIG.RECOGNITION_MATCH_THRESHOLD
 *
 * Serialisation helpers (embeddingToBase64 / base64ToEmbedding) allow the
 * 512-byte embedding BLOB to be stored in SQLite as a Base64 TEXT column when
 * a BLOB column is unavailable.
 *
 * This module is synchronous at the inference level and therefore worklet-safe.
 * matchAgainstDatabase() is async only because future implementations may
 * delegate the scan to a worker thread.
 */

import { TensorflowModel } from 'react-native-fast-tflite';
import { Buffer } from 'buffer';
import { CONFIG } from '../constants/config';

// ── Public types ─────────────────────────────────────────────────────────────

export type MatchResult =
  | {
      matched: true;
      employeeId: string;
      nhaiId: string;
      employeeName: string;
      similarity: number;
    }
  | {
      matched: false;
      similarity: number;
    }
  | null;

// ── Embedding extraction ─────────────────────────────────────────────────────

/**
 * Run MobileFaceNet inference and return an L2-normalised 128-D embedding.
 *
 * @param model     Loaded TFLite MobileFaceNet model.
 * @param faceData  112×112×3 float32 cropped and resized face region (RGB).
 * @returns         L2-normalised Float32Array of length CONFIG.EMBEDDING_DIMENSION.
 */
export function extractEmbedding(
  model: TensorflowModel,
  faceData: Float32Array
): Float32Array {
  'worklet';
  const outputs = model.runSync([faceData]);
  const raw = outputs[0] as Float32Array;
  return l2Normalize(raw);
}

// ── Math utilities ───────────────────────────────────────────────────────────

/**
 * L2-normalise a vector in-place copy (original is not mutated).
 * Returns the input unchanged if its norm is zero (zero vector).
 */
export function l2Normalize(vec: Float32Array): Float32Array {
  'worklet';
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (norm === 0) return vec;
  const result = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) result[i] = vec[i] / norm;
  return result;
}

/**
 * Cosine similarity between two L2-normalised vectors.
 *
 * Because both inputs are unit vectors, the dot product equals cosine(θ).
 * The raw range is [-1, 1].  We map it to [0, 1] so that the threshold in
 * CONFIG.RECOGNITION_MATCH_THRESHOLD is intuitive (0 = completely different,
 * 1 = identical).
 *
 * @param a  L2-normalised embedding.
 * @param b  L2-normalised embedding.
 * @returns  Similarity in [0, 1].
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) dot += a[i] * b[i];
  // Map [-1, 1] → [0, 1]
  return Math.max(0, Math.min(1, (dot + 1) / 2));
}

// ── Serialisation ────────────────────────────────────────────────────────────

/**
 * Encode a Float32Array embedding to a Base64 string for SQLite TEXT storage.
 * A 192-element Float32Array occupies 768 bytes → 1024-character Base64 string.
 */
export function embeddingToBase64(embedding: Float32Array): string {
  const bytes = new Uint8Array(embedding.buffer, embedding.byteOffset, embedding.byteLength);
  return Buffer.from(bytes).toString('base64');
}

/**
 * Decode a Base64 string back to a Float32Array embedding.
 */
export function base64ToEmbedding(b64: string): Float32Array {
  const bytes = Buffer.from(b64, 'base64');
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

// ── Database matching ────────────────────────────────────────────────────────

/**
 * Compare a probe embedding against a set of gallery embeddings and return the
 * best match if it exceeds the configured similarity threshold.
 *
 * Complexity: O(N × D) where N = number of candidates and D = embedding dimensions.
 * For a typical NHAI site (≤ 5 000 enrolled staff) this runs in < 2 ms on
 * mid-range ARM hardware without any SIMD optimisation.
 *
 * @param embedding   L2-normalised probe embedding (from extractEmbedding).
 * @param candidates  Array of enrolled employees with pre-loaded embeddings.
 * @returns           MatchResult (see type definition).
 */
export async function matchAgainstDatabase(
  embedding: Float32Array,
  candidates: Array<{
    id: string;
    nhaiId: string;
    name: string;
    embedding: Float32Array;
  }>
): Promise<MatchResult> {
  if (candidates.length === 0) {
    return { matched: false, similarity: 0 };
  }

  let bestId = '';
  let bestNhaiId = '';
  let bestName = '';
  let bestSimilarity = 0;

  for (const candidate of candidates) {
    const sim = cosineSimilarity(embedding, candidate.embedding);
    if (sim > bestSimilarity) {
      bestSimilarity = sim;
      bestId = candidate.id;
      bestNhaiId = candidate.nhaiId;
      bestName = candidate.name;
    }
  }

  if (bestSimilarity >= CONFIG.RECOGNITION_MATCH_THRESHOLD) {
    return {
      matched: true,
      employeeId: bestId,
      nhaiId: bestNhaiId,
      employeeName: bestName,
      similarity: bestSimilarity,
    };
  }

  return { matched: false, similarity: bestSimilarity };
}
