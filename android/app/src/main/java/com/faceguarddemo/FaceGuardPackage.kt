package com.faceguarddemo

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

/**
 * FaceGuardPackage — React Native package that registers all custom native
 * modules for the NHAI FaceGuard application.
 *
 * Registered modules:
 *  - [MonotonicClockModule]   — exposes SystemClock.elapsedRealtime() for
 *                               tamper-resistant timestamp computation.
 *  - [CLAHEProcessorModule]   — histogram equalisation for face-image
 *                               quality improvement.
 *
 * Register this package in MainApplication.kt / MainApplication.java by
 * adding it to the list returned from `getPackages()`:
 *
 * ```kotlin
 * override fun getPackages(): List<ReactPackage> =
 *     PackageList(this).packages.apply {
 *         add(FaceGuardPackage())
 *     }
 * ```
 */
class FaceGuardPackage : ReactPackage {

    /**
     * Instantiate and return all native modules contributed by this package.
     */
    override fun createNativeModules(
        reactContext: ReactApplicationContext,
    ): List<NativeModule> =
        listOf(
            MonotonicClockModule(reactContext),
            CLAHEProcessorModule(reactContext),
        )

    /**
     * No custom view managers are contributed by this package.
     */
    override fun createViewManagers(
        reactContext: ReactApplicationContext,
    ): List<ViewManager<*, *>> =
        emptyList()
}
