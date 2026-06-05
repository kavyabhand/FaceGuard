import Foundation

/**
 * MonotonicClockModule — exposes the Mach absolute time counter to React Native.
 *
 * mach_absolute_time() returns CPU ticks since an arbitrary reference point.
 * Converting via mach_timebase_info_data_t gives a nanosecond value that is:
 *   - Monotonically increasing (never jumps backward)
 *   - Not affected by NTP adjustments or user-initiated clock changes
 *   - Continues to advance across sleep/wake cycles (unlike DispatchTime)
 *
 * The value is returned as milliseconds (Double) so it matches the unit used
 * by SystemClock.elapsedRealtime() on Android, keeping the SecureTimestamp
 * module platform-agnostic.
 *
 * JS name: MonotonicClockModule
 */
@objc(MonotonicClockModule)
class MonotonicClockModule: NSObject {

  /**
   * Return the number of milliseconds that have elapsed since the Mach time
   * epoch (an arbitrary fixed point, typically device boot).
   *
   * - Parameters:
   *   - resolve: Called with the elapsed milliseconds as a Double.
   *   - reject:  Not called in normal operation; included for protocol
   *              compliance.
   */
  @objc(getElapsedRealtime:reject:)
  func getElapsedRealtime(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    // Retrieve the Mach timebase: ratio to convert ticks → nanoseconds
    var timebaseInfo = mach_timebase_info_data_t()
    mach_timebase_info(&timebaseInfo)

    let machTime = mach_absolute_time()
    // Convert ticks to nanoseconds using the platform-specific ratio
    let nanos = Double(machTime)
      * Double(timebaseInfo.numer)
      / Double(timebaseInfo.denom)

    // Return milliseconds
    resolve(nanos / 1_000_000.0)
  }

  /**
   * This module does not need to run on the main queue; it performs no UI
   * operations.
   */
  @objc static func requiresMainQueueSetup() -> Bool { return false }
}
