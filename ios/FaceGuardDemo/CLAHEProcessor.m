#import <React/RCTBridgeModule.h>

/**
 * Objective-C bridge for CLAHEProcessorModule.
 *
 * RCT_EXTERN_MODULE registers the Swift class with the React Native bridge
 * so that `NativeModules.CLAHEProcessorModule` is accessible in JavaScript.
 * RCT_EXTERN_METHOD declares the async method, matching the argument labels
 * and types in the Swift @objc implementation exactly.
 */
@interface RCT_EXTERN_MODULE(CLAHEProcessorModule, NSObject)

RCT_EXTERN_METHOD(
  applyCLAHE:(NSArray *)pixelData
  width:(NSInteger)width
  height:(NSInteger)height
  resolve:(RCTPromiseResolveBlock)resolve
  reject:(RCTPromiseRejectBlock)reject
)

@end
