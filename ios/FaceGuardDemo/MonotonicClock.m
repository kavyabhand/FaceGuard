#import <React/RCTBridgeModule.h>

/**
 * Objective-C bridge for MonotonicClockModule.
 *
 * RCT_EXTERN_MODULE registers the Swift class with the React Native bridge
 * so that `NativeModules.MonotonicClockModule` is accessible in JavaScript.
 * RCT_EXTERN_METHOD declares the single async method and its argument labels,
 * which must match exactly the Swift `@objc` method signature.
 */
@interface RCT_EXTERN_MODULE(MonotonicClockModule, NSObject)

RCT_EXTERN_METHOD(
  getElapsedRealtime:(RCTPromiseResolveBlock)resolve
  reject:(RCTPromiseRejectBlock)reject
)

@end
