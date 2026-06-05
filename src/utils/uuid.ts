/**
 * UUID utility for NHAI FaceGuard.
 *
 * Uses crypto.getRandomValues, polyfilled in the React Native entrypoint.
 */

/**
 * Generates a UUID v4-compatible string for local record identifiers.
 *
 * @returns A lowercase hyphenated UUID, e.g. `"110e8400-e29b-41d4-a716-446655440000"`
 */
export const generateUUID = (): string => {
  const random = new Uint8Array(16);
  crypto.getRandomValues(random);

  random[6] = (random[6] & 0x0f) | 0x40;
  random[8] = (random[8] & 0x3f) | 0x80;

  const hex = Array.from(random, byte => byte.toString(16).padStart(2, '0'));
  return `${hex[0]}${hex[1]}${hex[2]}${hex[3]}-${hex[4]}${hex[5]}-${hex[6]}${hex[7]}-${hex[8]}${hex[9]}-${hex[10]}${hex[11]}${hex[12]}${hex[13]}${hex[14]}${hex[15]}`;
};
