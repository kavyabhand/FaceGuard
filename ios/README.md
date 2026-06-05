# FaceGuard iOS Build

Full React Native 0.73 Xcode project (`FaceGuardDemo.xcodeproj`) with NHAI native modules
(MonotonicClock, CLAHEProcessor).

## Prerequisites

- macOS with Xcode 15+
- CocoaPods 1.13+
- Node.js 18+

## Build steps

```bash
cd /path/to/nhai
npm install --legacy-peer-deps
cd ios && pod install && cd ..
npm run ios
```

Or open `ios/FaceGuardDemo.xcworkspace` in Xcode after `pod install`.

## Bundle ID

Set to `com.faceguarddemo` in Xcode to match the Android app.

## Notes

- Camera usage strings are provided by `react-native-vision-camera` via its pod.
- The snapshot attendance pipeline works on iOS (`takeSnapshot` uses the video pipeline).
