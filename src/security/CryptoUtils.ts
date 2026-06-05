/**
 * CryptoUtils — lightweight cryptographic helpers for NHAI FaceGuard.
 *
 * Random bytes are generated through `crypto.getRandomValues`, provided on
 * React Native by `react-native-get-random-values` from the app entrypoint.
 * Non-cryptographic hashing remains limited to deterministic IDs/signature
 * demo scaffolding and must not be used as a real MAC.
 */
import { Buffer } from 'buffer';

/**
 * Generate a random hex string representing `bytes` bytes of entropy.
 *
 * Each byte is represented as exactly two hex digits, so the returned string
 * length is always `bytes * 2`.
 *
 * @param bytes Number of random bytes to generate.
 * @returns Lowercase hex string of length `bytes * 2`.
 */
export function generateHexKey(bytes: number): string {
  const random = new Uint8Array(bytes);
  crypto.getRandomValues(random);
  return Array.from(random, byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Encode a Uint8Array as a Base64 string.
 *
 * @param data Binary data to encode.
 * @returns Base64-encoded string (no line breaks, standard alphabet).
 */
export function base64Encode(data: Uint8Array): string {
  return Buffer.from(data).toString('base64');
}

/**
 * Decode a Base64 string back to a Uint8Array.
 *
 * @param b64 Base64-encoded string (standard or URL-safe alphabet; padding
 *            optional — handled by replacing `-`/`_` and padding with `=`).
 * @returns Decoded binary data as a Uint8Array.
 */
export function base64Decode(b64: string): Uint8Array {
  // Normalise URL-safe Base64 to standard Base64
  const standard = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padded =
    standard +
    '==='.slice(0, (4 - (standard.length % 4)) % 4);

  return new Uint8Array(Buffer.from(padded, 'base64'));
}

/**
 * Compute a djb2-style hash of `input` and return it as an 8-character
 * lowercase hex string.
 *
 * djb2: hash = hash * 33 ^ charCode  (starting from 5381)
 *
 * Suitable for non-cryptographic purposes (cache keys, deterministic IDs).
 * Do NOT use for security-sensitive hashing.
 *
 * @param input Arbitrary string to hash.
 * @returns 8-character lowercase hex representation of the 32-bit hash.
 */
export function hashString(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    // Bitwise OR 0 keeps the value within 32-bit signed integer range
    hash = ((hash << 5) + hash) ^ input.charCodeAt(i);
    hash = hash | 0; // coerce to int32
  }
  // Convert to unsigned 32-bit for a consistent positive hex value
  return (hash >>> 0).toString(16).padStart(8, '0');
}
