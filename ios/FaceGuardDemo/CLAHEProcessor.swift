import Foundation
import Accelerate

/**
 * CLAHEProcessorModule — native histogram equalisation for React Native (iOS).
 *
 * Performs global luminance histogram equalisation over a flat RGB pixel
 * array.  The Accelerate framework is imported for future CLAHE tile-based
 * processing; the current implementation uses a straightforward CDF-based
 * global equalisation which provides good results for the face-quality
 * improvement use case without requiring a full OpenCV dependency.
 *
 * Input / output format
 * ─────────────────────
 * Both `pixelData` and the resolved result are flat arrays in interleaved
 * RGB order: [R₀, G₀, B₀, R₁, G₁, B₁, …], where each value ∈ [0, 255].
 * Alpha channels are not present or expected.
 *
 * JS name: CLAHEProcessorModule
 */
@objc(CLAHEProcessorModule)
class CLAHEProcessorModule: NSObject {

  /**
   * Apply histogram equalisation to a flat RGB pixel array.
   *
   * - Parameters:
   *   - pixelData: NSArray of NSNumber values (Int, 0–255), RGB-interleaved.
   *   - width:     Image width in pixels.
   *   - height:    Image height in pixels.
   *   - resolve:   Called with an NSArray of NSNumber values containing the
   *                equalised pixels in the same RGB-interleaved layout.
   *   - reject:    Called with code "CLAHE_ERROR" if an exception occurs.
   */
  @objc(applyCLAHE:width:height:resolve:reject:)
  func applyCLAHE(
    _ pixelData: [NSNumber],
    width: Int,
    height: Int,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    // ── 1. Convert NSNumber array to Int array ──────────────────────────────
    let pixels = pixelData.map { $0.intValue }

    guard pixels.count >= 3 else {
      // Empty or too-small array — resolve with the input unchanged
      resolve(pixelData)
      return
    }

    // ── 2. Compute luminance histogram ──────────────────────────────────────
    // Luminance (BT.601): Y = 0.299R + 0.587G + 0.114B
    var histogram = [Int](repeating: 0, count: 256)
    var i = 0
    while i <= pixels.count - 3 {
      let lum = Int(
        0.299 * Double(pixels[i]) +
        0.587 * Double(pixels[i + 1]) +
        0.114 * Double(pixels[i + 2])
      )
      histogram[min(max(lum, 0), 255)] += 1
      i += 3
    }

    // ── 3. Build cumulative distribution function ───────────────────────────
    var cdf = [Int](repeating: 0, count: 256)
    cdf[0] = histogram[0]
    for j in 1..<256 {
      cdf[j] = cdf[j - 1] + histogram[j]
    }

    // cdfMin = value of the first non-zero CDF entry (avoid divide-by-zero)
    let cdfMin = cdf.first(where: { $0 > 0 }) ?? 1
    let total = width * height
    let cdfRange = max(total - cdfMin, 1)

    // ── 4. Build look-up table: original lum → equalised lum ────────────────
    let lut: [Int] = (0..<256).map { lum in
      Int(Double(cdf[lum] - cdfMin) / Double(cdfRange) * 255.0)
        .clamped(to: 0...255)
    }

    // ── 5. Apply LUT, scaling R/G/B proportionally to new lum ───────────────
    var result: [NSNumber] = []
    result.reserveCapacity(pixels.count)

    var k = 0
    while k <= pixels.count - 3 {
      let r = pixels[k]
      let g = pixels[k + 1]
      let b = pixels[k + 2]

      let lum = Int(
        0.299 * Double(r) +
        0.587 * Double(g) +
        0.114 * Double(b)
      ).clamped(to: 0...255)

      let newLum = lut[lum]

      // Scale each channel proportionally; guard against black pixels (lum==0)
      let scale = lum > 0 ? Double(newLum) / Double(lum) : 1.0

      result.append(NSNumber(value: Int(Double(r) * scale).clamped(to: 0...255)))
      result.append(NSNumber(value: Int(Double(g) * scale).clamped(to: 0...255)))
      result.append(NSNumber(value: Int(Double(b) * scale).clamped(to: 0...255)))

      k += 3
    }

    resolve(result)
  }

  /**
   * This module does not need to run on the main queue.
   */
  @objc static func requiresMainQueueSetup() -> Bool { return false }
}

// ── Comparable clamped extension ─────────────────────────────────────────────

private extension Comparable {
  /**
   * Clamp `self` to the closed range `[limits.lowerBound, limits.upperBound]`.
   */
  func clamped(to limits: ClosedRange<Self>) -> Self {
    return min(max(self, limits.lowerBound), limits.upperBound)
  }
}
