# Datalake 3.0 Integration Guide

Step-by-step instructions for integrating the FaceGuard module into an
existing React Native application (targeting Datalake 3.0 or any RN 0.73+
project).

---

## Prerequisites

- React Native 0.73+
- Node 18+
- Android Studio Hedgehog (2023.1.1) or later
- Xcode 15+ (iOS targets)
- `react-native-vision-camera` v3 already installed (FaceGuard depends on it)

---

## Step 1: Install Packages

Run all four commands from the project root:

```bash
yarn add @nhai/faceguard-rn
yarn add react-native-sqlcipher-storage
yarn add @react-native-community/netinfo
yarn add react-native-keychain
```

Then install CocoaPods for iOS:

```bash
cd ios && pod install && cd ..
```

---

## Step 2: metro.config.js

FaceGuard bundles `.tflite` model files as binary assets.  Metro must be
told to pass them through without transformation.

**Before:**

```js
// metro.config.js
const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');

const config = {};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
```

**After:**

```js
// metro.config.js
const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');

const config = {
  resolver: {
    assetExts: [
      ...require('@react-native/metro-config').getDefaultConfig(__dirname)
        .resolver.assetExts,
      'tflite',
      'db',
    ],
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
```

---

## Step 3: babel.config.js

Add the `react-native-reanimated` plugin if not already present (required
by the liveness UI overlay):

**Before:**

```js
// babel.config.js
module.exports = {
  presets: ['module:@react-native/babel-preset'],
};
```

**After:**

```js
// babel.config.js
module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: [
    // Must be listed last
    'react-native-reanimated/plugin',
  ],
};
```

---

## Step 4: AndroidManifest.xml

Add the following permissions and hardware feature declarations inside the
`<manifest>` tag, **before** the `<application>` tag:

```xml
<!-- Camera access -->
<uses-permission android:name="android.permission.CAMERA" />

<!-- Secure storage (Android Keystore does not need explicit permission) -->
<uses-permission android:name="android.permission.USE_BIOMETRIC" />
<uses-permission android:name="android.permission.USE_FINGERPRINT" />

<!-- Network state for sync trigger -->
<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
<uses-permission android:name="android.permission.INTERNET" />

<!-- NTP sync -->
<uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />

<!-- Hardware feature hints (not required but helps Play Store filtering) -->
<uses-feature android:name="android.hardware.camera" android:required="true" />
<uses-feature android:name="android.hardware.camera.front" android:required="false" />
```

Inside `<application>`:

```xml
<!-- Required for react-native-sqlcipher-storage on Android 9+ -->
<uses-library android:name="org.apache.http.legacy" android:required="false" />
```

---

## Step 5: App.tsx Initialization

Add exactly these two lines near the top of your `App.tsx` (or whichever
file renders your root component), **before** any JSX:

```tsx
import { FaceGuard } from '@nhai/faceguard-rn';

FaceGuard.initialize({ projectId: 'NHAI_SITE_001', offlineMode: true });
```

`initialize` is idempotent; calling it multiple times is safe.  It:
1. Opens (or creates) the SQLCipher database
2. Loads TFLite models into memory
3. Starts the background sync worker

---

## Step 6: Replace Attendance Button Handler

Locate the existing attendance button in your supervisor screen.

**Before (manual text entry):**

```tsx
const handleMarkAttendance = async () => {
  const employeeId = await promptEmployeeId();
  await AttendanceService.mark(employeeId, new Date());
  showToast('Attendance marked');
};
```

**After (biometric, FaceGuard):**

```tsx
import { FaceGuard, FaceGuardResult } from '@nhai/faceguard-rn';

const handleMarkAttendance = async () => {
  const result: FaceGuardResult = await FaceGuard.authenticate({
    timeoutMs: 10_000,
    requireLiveness: true,
  });
  if (result.status === 'SUCCESS') {
    await AttendanceService.mark(result.employeeId, result.timestamp);
    showToast(`Attendance: ${result.employeeName}`);
  } else {
    showToast(`Auth failed: ${result.reason}`, 'error');
  }
};
```

`FaceGuardResult` fields:

| Field | Type | Description |
|-------|------|-------------|
| `status` | `'SUCCESS' \| 'FAIL' \| 'SPOOF' \| 'TIMEOUT'` | Outcome |
| `employeeId` | `string \| null` | Matched employee ID |
| `employeeName` | `string \| null` | Matched employee name |
| `confidence` | `number` | Cosine similarity (0–1) |
| `livenessScore` | `number` | MiniFASNet P(live) |
| `timestamp` | `number` | Unix epoch ms (NTP-synced) |
| `reason` | `string` | Human-readable failure reason |

---

## Step 7: Add NetInfo Sync Listener

Add these three lines inside the main component (or a dedicated service
module) to trigger S3 sync on network reconnection:

```tsx
import NetInfo from '@react-native-community/netinfo';

// Inside useEffect or app startup:
NetInfo.addEventListener(state => {
  if (state.isConnected) FaceGuard.syncAttendance();
});
```

`syncAttendance()` returns a Promise that resolves when the queue is flushed
(or rejects on persistent upload failure).  It is safe to call multiple times;
concurrent calls are de-duplicated internally.

---

## Complete Integration Checklist

- [ ] `yarn add` all four packages
- [ ] `pod install` on iOS
- [ ] `metro.config.js` updated with `tflite` and `db` asset extensions
- [ ] `babel.config.js` updated with Reanimated plugin
- [ ] `AndroidManifest.xml`: all permissions and uses-library added
- [ ] `App.tsx`: `FaceGuard.initialize(...)` called before first render
- [ ] Attendance button handler updated to use `FaceGuard.authenticate`
- [ ] NetInfo sync listener added
- [ ] Employee enrollment flow tested offline
- [ ] Attendance flow tested with photo attack (should reject)
- [ ] Sync tested: mark attendance offline → connect network → verify in dashboard
