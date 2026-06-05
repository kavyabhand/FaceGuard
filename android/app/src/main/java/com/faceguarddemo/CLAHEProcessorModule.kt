package com.faceguarddemo

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableNativeArray

/**
 * CLAHEProcessorModule — native histogram equalisation for React Native.
 *
 * Performs a global histogram equalisation over the luminance channel of a
 * flat RGB pixel array.  Full CLAHE (Contrast Limited *Adaptive* HE with
 * per-tile clipping) requires an OpenCV dependency; this implementation
 * provides a close approximation using global CDF mapping, which is
 * sufficient to improve face visibility under poor or uneven lighting
 * without adding the ~15 MB OpenCV native library.
 *
 * Input / output format
 * ─────────────────────
 * Both `pixelData` and the resolved result are flat arrays in interleaved
 * RGB order: [R₀, G₀, B₀, R₁, G₁, B₁, …], where each value ∈ [0, 255].
 * Alpha channels are not present or expected.
 *
 * JS name: CLAHEProcessorModule
 */
class CLAHEProcessorModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "CLAHEProcessorModule"

    /**
     * Apply histogram equalisation to a flat RGB pixel array.
     *
     * @param pixelData ReadableArray of integers in [0, 255], RGB-interleaved.
     * @param width     Image width in pixels.
     * @param height    Image height in pixels.
     * @param promise   Resolved with a WritableNativeArray of equalised pixel
     *                  values in the same RGB-interleaved layout.
     *                  Rejected with code "CLAHE_ERROR" on any exception.
     */
    @ReactMethod
    fun applyCLAHE(pixelData: ReadableArray, width: Int, height: Int, promise: Promise) {
        try {
            // ── 1. Copy input into a Kotlin IntArray ────────────────────────
            val pixels = IntArray(pixelData.size()) { pixelData.getInt(it) }

            // ── 2. Compute luminance histogram ──────────────────────────────
            // Luminance (BT.601): Y = 0.299R + 0.587G + 0.114B
            val histogram = IntArray(256) { 0 }
            var i = 0
            while (i <= pixels.size - 3) {
                val r = pixels[i]
                val g = pixels[i + 1]
                val b = pixels[i + 2]
                val lum = (0.299 * r + 0.587 * g + 0.114 * b).toInt().coerceIn(0, 255)
                histogram[lum]++
                i += 3
            }

            // ── 3. Build cumulative distribution function ───────────────────
            val cdf = IntArray(256)
            cdf[0] = histogram[0]
            for (j in 1 until 256) {
                cdf[j] = cdf[j - 1] + histogram[j]
            }

            // cdfMin = value of the first non-zero CDF entry
            val cdfMin = cdf.firstOrNull { it > 0 } ?: 1
            val totalPixels = width * height
            val cdfRange = (totalPixels - cdfMin).coerceAtLeast(1)

            // ── 4. Build LUT: original lum → equalised lum ──────────────────
            val lut = IntArray(256) { lum ->
                ((cdf[lum] - cdfMin).toFloat() / cdfRange * 255f)
                    .toInt()
                    .coerceIn(0, 255)
            }

            // ── 5. Apply LUT, scaling R/G/B proportionally to new lum ───────
            val result = WritableNativeArray()
            var k = 0
            while (k <= pixels.size - 3) {
                val r = pixels[k]
                val g = pixels[k + 1]
                val b = pixels[k + 2]

                val lum = (0.299 * r + 0.587 * g + 0.114 * b).toInt().coerceIn(0, 255)
                val newLum = lut[lum]

                // Scale each channel by the luminance ratio; guard against
                // division by zero when the original pixel is black.
                val scale = if (lum > 0) newLum.toFloat() / lum else 1f

                result.pushInt((r * scale).toInt().coerceIn(0, 255))
                result.pushInt((g * scale).toInt().coerceIn(0, 255))
                result.pushInt((b * scale).toInt().coerceIn(0, 255))

                k += 3
            }

            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("CLAHE_ERROR", e.message ?: "Unknown error in CLAHEProcessorModule")
        }
    }
}
