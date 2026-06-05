package com.faceguarddemo

import android.os.SystemClock
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * MonotonicClockModule — exposes SystemClock.elapsedRealtime() to React Native.
 *
 * SystemClock.elapsedRealtime() returns milliseconds since the device last
 * booted.  Unlike System.currentTimeMillis(), it is not affected by network
 * time synchronisations or user-initiated clock adjustments, making it a
 * reliable monotonic reference for NTP-offset calculations in the
 * SecureTimestamp module.
 *
 * JS name: MonotonicClockModule
 */
class MonotonicClockModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "MonotonicClockModule"

    /**
     * Return the number of milliseconds that have elapsed since the device
     * booted, including time spent in deep sleep.
     *
     * @param promise Resolved with the uptime value as a Double (JS number).
     */
    @ReactMethod
    fun getElapsedRealtime(promise: Promise) {
        promise.resolve(SystemClock.elapsedRealtime().toDouble())
    }
}
