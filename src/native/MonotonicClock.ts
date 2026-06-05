/**
 * MonotonicClock — thin JS bridge to the platform monotonic clock.
 *
 * Android: SystemClock.elapsedRealtime()  (time since boot, unaffected by
 *          wall-clock adjustments, continues during deep sleep on modern APIs)
 * iOS:     mach_absolute_time() converted to milliseconds
 *
 * Falls back to Date.now() when running in environments where the native
 * module has not been linked (e.g. Jest, Expo Go, or a bare RN project that
 * has not yet rebuilt the native layer).
 */

import { NativeModules } from 'react-native';

const { MonotonicClockModule } = NativeModules;

export const MonotonicClock = {
  /**
   * Returns the number of milliseconds elapsed since device boot.
   *
   * The value is guaranteed to be monotonically increasing and is NOT
   * affected by user-initiated wall-clock changes, making it safe to use
   * as the reference for NTP offset calculations.
   *
   * @returns Promise that resolves to elapsed milliseconds as a number.
   *          Falls back to `Date.now()` if the native module is absent.
   */
  getElapsedRealtime: (): Promise<number> => {
    if (!MonotonicClockModule) {
      // Fallback for environments where native module isn't available
      return Promise.resolve(Date.now());
    }
    return MonotonicClockModule.getElapsedRealtime();
  },
};
