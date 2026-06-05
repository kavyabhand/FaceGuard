/**
 * AttendanceScreen — Full-screen camera-based face authentication.
 *
 * Renders a live camera preview with a face-oval overlay, drives the
 * useFaceAuth pipeline, and shows colour-coded status messages and
 * pipeline-step indicator dots.  Auto-resets after success or failure.
 */

import React, { useEffect, useRef, useCallback, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Dimensions,
  SafeAreaView,
  StatusBar,
} from 'react-native';
import {
  Camera,
  useCameraDevice,
  useCameraPermission,
  type Camera as CameraType,
} from 'react-native-vision-camera';
import { useNavigation } from '@react-navigation/native';
import type { StackNavigationProp } from '@react-navigation/stack';
import Svg, { Ellipse, Defs, Mask, Rect } from 'react-native-svg';
import { useFaceAuth } from '../hooks/useFaceAuth';
import type { RootStackParamList } from './HomeScreen';
import { CONFIG } from '../constants/config';
import { LivenessChallenge } from '../components/LivenessChallenge';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type AttendanceNavProp = StackNavigationProp<RootStackParamList, 'Attendance'>;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');
const OVAL_W = SCREEN_W * 0.62;
const OVAL_H = OVAL_W * 1.3;
const OVAL_CX = SCREEN_W / 2;
const OVAL_CY = SCREEN_H * 0.42;

const RESET_DELAY_MS = 3000;

// ---------------------------------------------------------------------------
// Status config helpers
// ---------------------------------------------------------------------------

interface StatusConfig {
  text: string;
  color: string;
  subText?: string;
}

function getStatusConfig(
  authState: string,
  employeeName: string | null,
  errorMessage: string | null,
  activeChallenge: 'blink' | 'head_turn' | null = null,
): StatusConfig {
  switch (authState) {
    case 'idle':
      return { text: 'Position your face in the oval', color: '#9CA3AF' };
    case 'detecting_face':
      return { text: 'Position your face in the oval', color: '#9CA3AF' };
    case 'checking_liveness':
      return { text: 'Hold still…', color: '#60A5FA', subText: 'Checking liveness' };
    case 'liveness_challenge':
      return activeChallenge === 'head_turn'
        ? {
            text: 'Turn your head slightly',
            color: '#FBBF24',
            subText: 'Active liveness check',
          }
        : {
            text: 'Blink once',
            color: '#FBBF24',
            subText: 'Active liveness check',
          };
    case 'recognizing':
      return { text: 'Verifying…', color: '#60A5FA', subText: 'Matching identity' };
    case 'success':
      return {
        text: `✓ Attendance Marked`,
        color: '#22C55E',
        subText: employeeName ?? '',
      };
    case 'spoof_detected':
      return { text: '⚠ Please show your real face', color: '#EF4444' };
    case 'no_match':
      return { text: '✗ Face Not Recognized', color: '#EF4444', subText: 'Not enrolled on this device' };
    case 'quality_fail':
      return { text: errorMessage ?? 'Image quality too low', color: '#F97316' };
    case 'error':
      return { text: errorMessage ?? 'An error occurred', color: '#EF4444' };
    default:
      return { text: 'Ready', color: '#9CA3AF' };
  }
}

// Pipeline dot states: 0 = idle, 1 = active, 2 = done, 3 = failed
interface PipelineDotState {
  detection: 0 | 1 | 2 | 3;
  liveness: 0 | 1 | 2 | 3;
  recognition: 0 | 1 | 2 | 3;
}

function getPipelineState(authState: string): PipelineDotState {
  switch (authState) {
    case 'detecting_face':
      return { detection: 1, liveness: 0, recognition: 0 };
    case 'checking_liveness':
    case 'liveness_challenge':
      return { detection: 2, liveness: 1, recognition: 0 };
    case 'recognizing':
      return { detection: 2, liveness: 2, recognition: 1 };
    case 'success':
      return { detection: 2, liveness: 2, recognition: 2 };
    case 'spoof_detected':
      return { detection: 2, liveness: 3, recognition: 0 };
    case 'no_match':
      return { detection: 2, liveness: 2, recognition: 3 };
    case 'quality_fail':
      return { detection: 3, liveness: 0, recognition: 0 };
    default:
      return { detection: 0, liveness: 0, recognition: 0 };
  }
}

function dotColor(dotState: 0 | 1 | 2 | 3): string {
  switch (dotState) {
    case 1: return '#60A5FA'; // active — blue
    case 2: return '#22C55E'; // done — green
    case 3: return '#EF4444'; // failed — red
    default: return 'rgba(255,255,255,0.3)'; // idle
  }
}

// ---------------------------------------------------------------------------
// Face oval overlay
// ---------------------------------------------------------------------------

function FaceOvalOverlay(): React.JSX.Element {
  return (
    <Svg
      style={StyleSheet.absoluteFill}
      width={SCREEN_W}
      height={SCREEN_H}
      pointerEvents="none"
    >
      <Defs>
        <Mask id="oval_mask">
          {/* White = show through; Black = dim */}
          <Rect width={SCREEN_W} height={SCREEN_H} fill="white" />
          <Ellipse
            cx={OVAL_CX}
            cy={OVAL_CY}
            rx={OVAL_W / 2}
            ry={OVAL_H / 2}
            fill="black"
          />
        </Mask>
      </Defs>
      {/* Dark overlay outside the oval */}
      <Rect
        width={SCREEN_W}
        height={SCREEN_H}
        fill="rgba(0,0,0,0.55)"
        mask="url(#oval_mask)"
      />
      {/* Oval border */}
      <Ellipse
        cx={OVAL_CX}
        cy={OVAL_CY}
        rx={OVAL_W / 2}
        ry={OVAL_H / 2}
        fill="none"
        stroke="rgba(255,255,255,0.9)"
        strokeWidth={2.5}
      />
    </Svg>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function AttendanceScreen(): React.JSX.Element {
  const navigation = useNavigation<AttendanceNavProp>();
  const device = useCameraDevice('front');
  const { hasPermission, requestPermission } = useCameraPermission();
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraRef = useRef<CameraType>(null);
  const [cameraReady, setCameraReady] = useState(false);

  const {
    authResult,
    frameProcessor,
    resetAuth: reset,
    loadCandidates,
    activeChallenge,
    challengeTimeRemaining,
    modelsReady,
    modelError,
  } = useFaceAuth(cameraRef, cameraReady);

  // Load candidates when screen mounts.
  useEffect(() => {
    loadCandidates();
    const warmup = setTimeout(() => setCameraReady(true), 700);
    return () => {
      clearTimeout(warmup);
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, [loadCandidates]);

  // Request camera permission if not yet granted.
  useEffect(() => {
    if (!hasPermission) {
      requestPermission();
    }
  }, [hasPermission, requestPermission]);

  // Auto-reset on terminal states.
  useEffect(() => {
    const terminalStates = ['success', 'spoof_detected', 'no_match', 'quality_fail', 'error'];
    if (terminalStates.includes(authResult.state)) {
      resetTimerRef.current = setTimeout(() => {
        reset();
      }, RESET_DELAY_MS);
    }
    return () => {
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, [authResult.state, reset]);

  const handleBack = useCallback(() => {
    navigation.goBack();
  }, [navigation]);

  const statusConfig = !modelsReady && !modelError
    ? { text: 'Loading offline face models…', color: '#60A5FA' }
    : getStatusConfig(
        modelError ? 'error' : authResult.state,
        authResult.employee?.name ?? null,
        modelError ?? authResult.errorMessage ?? null,
        activeChallenge,
      );
  const pipeline = getPipelineState(authResult.state);

  const isSuccess = authResult.state === 'success';
  const isError = ['spoof_detected', 'no_match', 'quality_fail', 'error'].includes(authResult.state);

  // ---- Permission not granted --------------------------------------------

  if (!hasPermission) {
    return (
      <SafeAreaView style={styles.permissionContainer}>
        <StatusBar barStyle="light-content" backgroundColor="#000000" />
        <Text style={styles.permissionTitle}>Camera Permission Required</Text>
        <Text style={styles.permissionMsg}>
          NHAI FaceGuard needs camera access for biometric attendance.
        </Text>
        <TouchableOpacity style={styles.permissionBtn} onPress={requestPermission}>
          <Text style={styles.permissionBtnText}>Grant Permission</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.backBtnAlt} onPress={handleBack}>
          <Text style={styles.backBtnAltText}>Go Back</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  // ---- No camera device --------------------------------------------------

  if (!device) {
    return (
      <SafeAreaView style={styles.permissionContainer}>
        <StatusBar barStyle="light-content" backgroundColor="#000000" />
        <Text style={styles.permissionTitle}>No Front Camera Found</Text>
        <Text style={styles.permissionMsg}>
          This device does not have a front-facing camera.
        </Text>
        <TouchableOpacity style={styles.backBtnAlt} onPress={handleBack}>
          <Text style={styles.backBtnAltText}>Go Back</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  // ---- Main UI -----------------------------------------------------------

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#000000" />

      {/* Camera */}
      <Camera
        ref={cameraRef}
        style={StyleSheet.absoluteFill}
        device={device}
        isActive
        frameProcessor={
          CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS && modelsReady
            ? frameProcessor
            : undefined
        }
        photo
        video={false}
        audio={false}
      />

      {/* Oval overlay */}
      <FaceOvalOverlay />

      {authResult.state === 'liveness_challenge' && activeChallenge != null && (
        <View style={styles.challengeOverlay} pointerEvents="none">
          <LivenessChallenge
            challenge={activeChallenge}
            timeRemaining={challengeTimeRemaining}
            onTimeout={() => {}}
          />
        </View>
      )}

      {/* Back button */}
      <SafeAreaView style={styles.topBar} pointerEvents="box-none">
        <TouchableOpacity style={styles.backBtn} onPress={handleBack} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
          <Text style={styles.backBtnText}>{'< Back'}</Text>
        </TouchableOpacity>
        <Text style={styles.screenTitle}>Mark Attendance</Text>
        <View style={styles.topBarPlaceholder} />
      </SafeAreaView>

      {/* Status panel */}
      <View style={styles.statusPanel}>
        {/* Result flash box on terminal states */}
        {(isSuccess || isError) && (
          <View
            style={[
              styles.resultBox,
              isSuccess ? styles.resultBoxSuccess : styles.resultBoxError,
            ]}
          >
            <Text style={styles.resultBoxText}>{statusConfig.text}</Text>
            {statusConfig.subText ? (
              <Text style={styles.resultBoxSubText}>{statusConfig.subText}</Text>
            ) : null}
          </View>
        )}

        {/* Status text for non-terminal states */}
        {!isSuccess && !isError && (
          <View style={styles.statusTextWrap}>
            <Text style={[styles.statusMainText, { color: statusConfig.color }]}>
              {statusConfig.text}
            </Text>
            {statusConfig.subText ? (
              <Text style={styles.statusSubText}>{statusConfig.subText}</Text>
            ) : null}
          </View>
        )}

        {/* Pipeline dots */}
        <View style={styles.pipelineRow}>
          {(
            [
              { label: 'Detection', key: 'detection' },
              { label: 'Liveness', key: 'liveness' },
              { label: 'Recognition', key: 'recognition' },
            ] as Array<{ label: string; key: keyof PipelineDotState }>
          ).map((step, idx) => (
            <React.Fragment key={step.key}>
              {idx > 0 && <View style={styles.pipelineConnector} />}
              <View style={styles.pipelineStep}>
                <View
                  style={[
                    styles.pipelineDot,
                    { backgroundColor: dotColor(pipeline[step.key]) },
                  ]}
                />
                <Text style={styles.pipelineLabel}>{step.label}</Text>
              </View>
            </React.Fragment>
          ))}
        </View>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const NHAI_ORANGE = '#063B73';

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000',
  },
  // Permission / error screens
  permissionContainer: {
    flex: 1,
    backgroundColor: '#111827',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  permissionTitle: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '700',
    marginBottom: 12,
    textAlign: 'center',
  },
  permissionMsg: {
    color: '#9CA3AF',
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 32,
  },
  permissionBtn: {
    backgroundColor: NHAI_ORANGE,
    paddingHorizontal: 28,
    paddingVertical: 14,
    borderRadius: 10,
    marginBottom: 16,
  },
  permissionBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 16,
  },
  backBtnAlt: {
    paddingVertical: 10,
  },
  backBtnAltText: {
    color: '#9CA3AF',
    fontSize: 14,
  },
  // Top bar
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 8,
    zIndex: 10,
  },
  backBtn: {
    backgroundColor: 'rgba(0,0,0,0.45)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
  },
  backBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  screenTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  topBarPlaceholder: {
    width: 70,
  },
  // Bottom status panel
  statusPanel: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingBottom: 48,
    paddingHorizontal: 20,
    alignItems: 'center',
    backgroundColor: 'transparent',
  },
  statusTextWrap: {
    alignItems: 'center',
    marginBottom: 24,
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 24,
  },
  statusMainText: {
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
  },
  statusSubText: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: 13,
    marginTop: 4,
    textAlign: 'center',
  },
  // Result flash boxes
  resultBox: {
    width: '100%',
    borderRadius: 14,
    paddingVertical: 18,
    paddingHorizontal: 20,
    alignItems: 'center',
    marginBottom: 24,
  },
  resultBoxSuccess: {
    backgroundColor: 'rgba(34,197,94,0.92)',
  },
  resultBoxError: {
    backgroundColor: 'rgba(239,68,68,0.92)',
  },
  resultBoxText: {
    color: '#FFFFFF',
    fontSize: 19,
    fontWeight: '800',
    textAlign: 'center',
  },
  resultBoxSubText: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 14,
    marginTop: 4,
    fontWeight: '600',
    textAlign: 'center',
  },
  // Pipeline dots
  pipelineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 28,
  },
  pipelineStep: {
    alignItems: 'center',
    gap: 5,
  },
  pipelineDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  pipelineLabel: {
    color: 'rgba(255,255,255,0.65)',
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  pipelineConnector: {
    width: 28,
    height: 1.5,
    backgroundColor: 'rgba(255,255,255,0.25)',
    marginBottom: 17,
    marginHorizontal: 4,
  },
  challengeOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: SCREEN_H * 0.52,
    alignItems: 'center',
    zIndex: 20,
  },
});

export default AttendanceScreen;
