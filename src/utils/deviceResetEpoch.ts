/** Bumped on factory reset so hooks reload enrolled embeddings from SQLCipher. */
let epoch = 0;

export function bumpDeviceResetEpoch(): void {
  epoch += 1;
}

export function getDeviceResetEpoch(): number {
  return epoch;
}
