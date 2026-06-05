/**
 * Lightweight structured logger for NHAI FaceGuard.
 *
 * - `debug` and `info` are silenced in production builds (__DEV__ === false)
 *   so that no PII accidentally leaks to logcat / the Xcode console on
 *   deployed devices.
 * - `warn` and `error` always emit so that on-device crash reporters
 *   (e.g. Sentry) can capture them regardless of the build type.
 *
 * Usage:
 *   Logger.debug('LivenessEngine', 'MiniFASNet score', score);
 *   Logger.error('SyncService', 'Upload failed', err);
 */

const IS_DEV = __DEV__;

export const Logger = {
  debug: (tag: string, msg: string, ...args: unknown[]): void => {
    if (IS_DEV) console.log(`[${tag}] ${msg}`, ...args);
  },

  info: (tag: string, msg: string, ...args: unknown[]): void => {
    if (IS_DEV) console.info(`[${tag}] ${msg}`, ...args);
  },

  warn: (tag: string, msg: string, ...args: unknown[]): void => {
    console.warn(`[${tag}] ${msg}`, ...args);
  },

  error: (tag: string, msg: string, ...args: unknown[]): void => {
    console.error(`[${tag}] ${msg}`, ...args);
  },
};
