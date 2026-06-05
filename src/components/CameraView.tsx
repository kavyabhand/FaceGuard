/**
 * CameraView — VisionCamera v4 wrapper for NHAI FaceGuard.
 *
 * Handles:
 *   - Camera permission request lifecycle (useCameraPermission)
 *   - Front / back camera selection (useCameraDevice)
 *   - Permission-denied UI with deep link to device Settings
 *   - No-device error UI
 *   - Passes frameProcessor straight through to VisionCamera
 */

import React from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Linking,
} from 'react-native';
import {
  Camera,
  useCameraDevice,
  useCameraPermission,
} from 'react-native-vision-camera';

// ── Props ─────────────────────────────────────────────────────────────────────

type Props = {
  /** Optional worklet frameProcessor to be executed on every camera frame. */
  frameProcessor?: React.ComponentProps<typeof Camera>['frameProcessor'];
  /** Which physical camera to use. Defaults to 'front' for attendance. */
  cameraPosition?: 'front' | 'back';
  /** Extra style applied to the Camera element itself. */
  style?: object;
};

// ── Component ─────────────────────────────────────────────────────────────────

export function CameraView({
  frameProcessor,
  cameraPosition = 'front',
  style,
}: Props): React.ReactElement {
  const { hasPermission, requestPermission } = useCameraPermission();
  const device = useCameraDevice(cameraPosition);

  // ── Permission not yet granted ──────────────────────────────────────────────
  if (!hasPermission) {
    return (
      <View style={styles.centeredContainer}>
        <Text style={styles.errorTitle}>Camera Access Required</Text>
        <Text style={styles.errorBody}>
          NHAI FaceGuard needs camera access to perform biometric attendance.
          Please grant permission to continue.
        </Text>
        <TouchableOpacity
          style={styles.primaryButton}
          onPress={async () => {
            const granted = await requestPermission();
            if (!granted) {
              // User previously denied — redirect to OS Settings.
              await Linking.openSettings();
            }
          }}
          accessibilityRole="button"
          accessibilityLabel="Open device settings to grant camera permission">
          <Text style={styles.primaryButtonText}>Open Settings</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // ── No front/back camera found on this device ───────────────────────────────
  if (device == null) {
    return (
      <View style={styles.centeredContainer}>
        <Text style={styles.errorTitle}>
          No {cameraPosition === 'front' ? 'Front' : 'Back'} Camera
        </Text>
        <Text style={styles.errorBody}>
          This device does not have a {cameraPosition} camera. Biometric
          attendance requires a{' '}
          {cameraPosition === 'front' ? 'front-facing' : 'rear-facing'} camera.
        </Text>
      </View>
    );
  }

  // ── Happy path — live Camera preview ───────────────────────────────────────
  return (
    <Camera
      style={[styles.camera, style]}
      device={device}
      isActive={true}
      frameProcessor={frameProcessor}
      photo={false}
      video={false}
      audio={false}
      enableZoomGesture={false}
      resizeMode="cover"
    />
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  camera: {
    flex: 1,
  },
  centeredContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#0A1628',
    padding: 32,
  },
  errorTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#FFFFFF',
    textAlign: 'center',
    marginBottom: 12,
  },
  errorBody: {
    fontSize: 14,
    color: '#AAB4C8',
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 32,
  },
  primaryButton: {
    backgroundColor: '#063B73',
    paddingVertical: 14,
    paddingHorizontal: 32,
    borderRadius: 10,
    elevation: 4,
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
});
