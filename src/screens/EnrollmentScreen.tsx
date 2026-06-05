/**
 * EnrollmentScreen — Supervisor face-enrollment workflow.
 *
 * Collects NHAI ID, full name, and role from a form, then guides the
 * supervisor through 5 face captures with directional prompts.
 * Uses the useEnrollment hook to drive the camera and embedding pipeline.
 */

import React, { useState, useCallback, useRef, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  SafeAreaView,
  ActivityIndicator,
  Alert,
  StatusBar,
  Dimensions,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { StackNavigationProp } from '@react-navigation/stack';
import { Camera, useCameraDevice, useCameraPermission } from 'react-native-vision-camera';
import type { Frame } from 'react-native-vision-camera';
import { useFrameProcessor } from 'react-native-vision-camera';
import { useRunOnJS, useSharedValue } from 'react-native-worklets-core';
import { useTensorflowModel } from 'react-native-fast-tflite';
import { useResizePlugin } from 'vision-camera-resize-plugin';
import Svg, { Ellipse, Defs, Mask, Rect } from 'react-native-svg';
import { useEnrollment } from '../hooks/useEnrollment';
import type { EmployeeRole } from '../db/EmployeeRepository';
import type { RootStackParamList } from './HomeScreen';
import { CONFIG } from '../constants/config';
import { detectFace } from '../ml/BlazeFaceDetector';
import { extractEmbedding } from '../ml/MobileFaceNetRecognizer';
import { captureFaceEmbeddingFromSnapshot } from '../ml/captureFaceEmbedding';
import { ModelManager } from '../ml/ModelManager';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type EnrollmentNavProp = StackNavigationProp<RootStackParamList, 'Enrollment'>;

interface FormState {
  nhaiId: string;
  name: string;
  role: EmployeeRole;
}

interface FormErrors {
  nhaiId?: string;
  name?: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');
const OVAL_W = SCREEN_W * 0.55;
const OVAL_H = OVAL_W * 1.25;
const OVAL_CX = SCREEN_W / 2;
const OVAL_CY = SCREEN_H * 0.38;
const TOTAL_CAPTURES = 5;

const ROLE_OPTIONS: Array<{ value: EmployeeRole; label: string }> = [
  { value: 'engineer', label: 'Engineer' },
  { value: 'contractor', label: 'Contractor' },
  { value: 'consultant', label: 'Consultant' },
  { value: 'supervisor', label: 'Supervisor' },
];

const CAPTURE_PROMPTS: string[] = [
  'Look straight ahead',
  'Turn slightly left',
  'Turn slightly right',
  'Look slightly up',
  'Look slightly down',
];

const NHAI_ID_REGEX = /^[A-Za-z0-9]{4,20}$/;
const NAME_REGEX = /^[A-Za-z\s.'-]{2,60}$/;

// ---------------------------------------------------------------------------
// Oval overlay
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
        <Mask id="enroll_oval_mask">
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
      <Rect
        width={SCREEN_W}
        height={SCREEN_H}
        fill="rgba(0,0,0,0.5)"
        mask="url(#enroll_oval_mask)"
      />
      <Ellipse
        cx={OVAL_CX}
        cy={OVAL_CY}
        rx={OVAL_W / 2}
        ry={OVAL_H / 2}
        fill="none"
        stroke="#063B73"
        strokeWidth={2.5}
      />
    </Svg>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function EnrollmentScreen(): React.JSX.Element {
  const navigation = useNavigation<EnrollmentNavProp>();
  const cameraRef = useRef<Camera>(null);
  const device = useCameraDevice('front');
  const { hasPermission, requestPermission } = useCameraPermission();
  const blaze = useTensorflowModel(require('../../assets/models/blazeface_short.tflite'));
  const recognizer = useTensorflowModel(require('../../assets/models/mobilefacenet_arcface_int8.tflite'));
  const { resize } = useResizePlugin();
  const captureRequested = useSharedValue(false);

  const blazeModel = blaze.state === 'loaded' ? blaze.model : undefined;
  const recognizerModel = recognizer.state === 'loaded' ? recognizer.model : undefined;
  const [managerReady, setManagerReady] = useState(
    () => ModelManager.getInstance().isInitialized(),
  );

  useEffect(() => {
    if (CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS) {
      return;
    }
    const timer = setInterval(() => {
      setManagerReady(ModelManager.getInstance().isInitialized());
    }, 400);
    return () => clearInterval(timer);
  }, []);

  const modelsReady = CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS
    ? blazeModel != null && recognizerModel != null
    : managerReady;

  const [form, setForm] = useState<FormState>({ nhaiId: '', name: '', role: 'engineer' });
  const [formErrors, setFormErrors] = useState<FormErrors>({});

  const {
    enrollmentState,
    captureSingleAngle,
    enroll,
    reset,
  } = useEnrollment();

  // Local capture counter for UI progress feedback.
  const [captureCount, setCaptureCount] = useState(0);
  const [manualCaptureActive, setManualCaptureActive] = useState(false);
  const [captureBusy, setCaptureBusy] = useState(false);

  // ---- Validation --------------------------------------------------------

  const validateForm = useCallback((): boolean => {
    const errors: FormErrors = {};
    if (!NHAI_ID_REGEX.test(form.nhaiId)) {
      errors.nhaiId = 'NHAI ID must be 4–20 alphanumeric characters';
    }
    if (!NAME_REGEX.test(form.name.trim())) {
      errors.name = 'Enter a valid full name (2–60 characters)';
    }
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  }, [form]);

  // ---- Handlers ----------------------------------------------------------

  const handleBeginCapture = useCallback(async () => {
    if (!validateForm()) {
      return;
    }
    if (!hasPermission) {
      requestPermission();
      return;
    }

    reset();
    setCaptureCount(0);
    setManualCaptureActive(true);
  }, [validateForm, hasPermission, requestPermission, reset]);

  const onEmbeddingCaptured = useRunOnJS(async (embeddingArray: number[]) => {
    try {
      const captured = await captureSingleAngle(new Float32Array(embeddingArray));
      const nextCount = Math.min(captured, TOTAL_CAPTURES);
      setCaptureCount(nextCount);

      if (nextCount >= TOTAL_CAPTURES) {
        setManualCaptureActive(false);
        const result = await enroll(
          form.nhaiId.trim().toUpperCase(),
          form.name.trim(),
          form.role,
        );
        if (!result.success) {
          Alert.alert('Enrollment Failed', result.error);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Capture failed.';
      Alert.alert('Capture Failed', message);
    } finally {
      setCaptureBusy(false);
    }
  }, [captureSingleAngle, enroll, form]);

  const onCaptureFailed = useRunOnJS((message: string) => {
    setCaptureBusy(false);
    Alert.alert('Capture Failed', message);
  }, []);

  const enrollmentFrameProcessor = useFrameProcessor((frame: Frame) => {
    'worklet';
    if (!captureRequested.value || blazeModel == null || recognizerModel == null) {
      return;
    }
    captureRequested.value = false;

    try {
      const squareSize = Math.min(frame.width, frame.height);
      const cropX = Math.floor((frame.width - squareSize) / 2);
      const cropY = Math.floor((frame.height - squareSize) / 2);

      const detectorInput = resize(frame, {
        crop: { x: cropX, y: cropY, width: squareSize, height: squareSize },
        scale: {
          width: CONFIG.BLAZEFACE_INPUT_SIZE,
          height: CONFIG.BLAZEFACE_INPUT_SIZE,
        },
        pixelFormat: 'rgb',
        dataType: 'float32',
      });

      const detection = detectFace(blazeModel, detectorInput);
      if (detection == null || !detection.detected) {
        onCaptureFailed('No clear face found. Align your face in the oval and try again.');
        return;
      }

      const x1 = Math.max(0, Math.floor(cropX + detection.box.x1 * squareSize));
      const y1 = Math.max(0, Math.floor(cropY + detection.box.y1 * squareSize));
      const x2 = Math.min(frame.width, Math.ceil(cropX + detection.box.x2 * squareSize));
      const y2 = Math.min(frame.height, Math.ceil(cropY + detection.box.y2 * squareSize));
      const cropW = Math.max(1, x2 - x1);
      const cropH = Math.max(1, y2 - y1);

      const recogBytes = resize(frame, {
        crop: { x: x1, y: y1, width: cropW, height: cropH },
        scale: {
          width: CONFIG.MOBILEFACENET_INPUT_SIZE,
          height: CONFIG.MOBILEFACENET_INPUT_SIZE,
        },
        pixelFormat: 'rgb',
        dataType: 'uint8',
      });
      const recogInput = new Float32Array(recogBytes.length);
      for (let i = 0; i < recogBytes.length; i++) {
        recogInput[i] = recogBytes[i] / 127.5 - 1;
      }

      const embedding = extractEmbedding(recognizerModel, recogInput);
      onEmbeddingCaptured(Array.from(embedding));
    } catch {
      onCaptureFailed('Camera frame processing failed. Please retry.');
    }
  }, [blazeModel, recognizerModel, resize, onEmbeddingCaptured, onCaptureFailed]);

  const handleManualCapture = useCallback(async () => {
    if (captureBusy) { return; }
    if (CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS && !modelsReady) { return; }
    setCaptureBusy(true);
    if (CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS) {
      captureRequested.value = true;
      return;
    }

    try {
      let embedding: Float32Array | undefined;
      if (CONFIG.ENABLE_SNAPSHOT_PIPELINE && !CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS) {
        embedding = await captureFaceEmbeddingFromSnapshot(cameraRef);
      }
      const captured = await captureSingleAngle(embedding);
      const nextCount = Math.min(captured, TOTAL_CAPTURES);
      setCaptureCount(nextCount);
      if (nextCount >= TOTAL_CAPTURES) {
        setManualCaptureActive(false);
        const result = await enroll(
          form.nhaiId.trim().toUpperCase(),
          form.name.trim(),
          form.role,
        );
        if (!result.success) {
          Alert.alert('Enrollment Failed', result.error);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Capture failed.';
      Alert.alert('Capture Failed', message);
    } finally {
      setCaptureBusy(false);
    }
  }, [captureBusy, captureRequested, modelsReady, captureSingleAngle, enroll, form]);

  const handleReset = useCallback(() => {
    reset();
    setCaptureCount(0);
    setManualCaptureActive(false);
    setCaptureBusy(false);
    setForm({ nhaiId: '', name: '', role: 'engineer' });
    setFormErrors({});
  }, [reset]);

  const handleDone = useCallback(() => {
    navigation.goBack();
  }, [navigation]);

  // ---- Render helpers ----------------------------------------------------

  const isCameraPhase =
    manualCaptureActive ||
    enrollmentState === 'capturing' ||
    enrollmentState === 'processing';

  const progressPct = ((captureCount + (manualCaptureActive ? 0 : 1)) / TOTAL_CAPTURES) * 100;
  const currentPrompt = CAPTURE_PROMPTS[Math.min(captureCount, TOTAL_CAPTURES - 1)];

  // ---- Camera unavailable -----------------------------------------------

  if (isCameraPhase && !device) {
    return (
      <SafeAreaView style={styles.centeredContainer}>
        <Text style={styles.errorTitle}>No Front Camera</Text>
        <TouchableOpacity style={styles.primaryBtn} onPress={handleReset}>
          <Text style={styles.primaryBtnText}>Go Back</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  // ---- Success state -----------------------------------------------------

  if (enrollmentState === 'success') {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar barStyle="dark-content" backgroundColor="#FFFFFF" />
        <View style={styles.resultContainer}>
          <View style={styles.successIcon}>
            <Text style={styles.successIconText}>✓</Text>
          </View>
          <Text style={styles.resultTitle}>Enrollment Complete</Text>
          <Text style={styles.resultSubtitle}>
            {form.name} has been enrolled successfully.
          </Text>
          <View style={styles.resultActions}>
            <TouchableOpacity
              style={[styles.primaryBtn, styles.primaryBtnWide]}
              onPress={handleDone}
              accessibilityRole="button"
              accessibilityLabel="OK">
              <Text style={styles.primaryBtnText}>OK</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.secondaryLinkBtn} onPress={handleReset}>
              <Text style={styles.secondaryLinkText}>Enroll Another Employee</Text>
            </TouchableOpacity>
          </View>
        </View>
      </SafeAreaView>
    );
  }

  // ---- Error state -------------------------------------------------------

  if (enrollmentState === 'error') {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar barStyle="dark-content" backgroundColor="#FFFFFF" />
        <View style={styles.resultContainer}>
          <View style={styles.errorIcon}>
            <Text style={styles.errorIconText}>✗</Text>
          </View>
          <Text style={styles.resultTitle}>Enrollment Failed</Text>
          <Text style={styles.resultSubtitle}>
            Could not complete enrollment. Please try again.
          </Text>
          <TouchableOpacity style={styles.primaryBtn} onPress={handleReset}>
            <Text style={styles.primaryBtnText}>Try Again</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.secondaryLinkBtn} onPress={() => navigation.goBack()}>
            <Text style={styles.secondaryLinkText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  // ---- Camera capture phase ----------------------------------------------

  if (isCameraPhase && device) {
    const isProcessing = enrollmentState === 'processing';

    return (
      <View style={styles.cameraContainer}>
        <StatusBar barStyle="light-content" backgroundColor="#000000" />
        <Camera
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          device={device}
          isActive
          photo
          video={false}
          audio={false}
          frameProcessor={
            CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS && modelsReady
              ? enrollmentFrameProcessor
              : undefined
          }
        />
        <FaceOvalOverlay />

        {/* Top bar */}
        <SafeAreaView style={styles.cameraTopBar} pointerEvents="box-none">
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => {
              Alert.alert(
                'Cancel Enrollment',
                'Are you sure you want to cancel? Captures so far will be discarded.',
                [
                  { text: 'Continue', style: 'cancel' },
                  {
                    text: 'Cancel Enrollment',
                    style: 'destructive',
                    onPress: () => {
                      handleReset();
                      navigation.goBack();
                    },
                  },
                ],
              );
            }}
          >
            <Text style={styles.backBtnText}>Cancel</Text>
          </TouchableOpacity>
          <Text style={styles.cameraScreenTitle}>Enrolling: {form.name}</Text>
          <View style={styles.topBarPlaceholder} />
        </SafeAreaView>

        {/* Bottom panel */}
        <View style={styles.capturePanel}>
          {isProcessing ? (
            <View style={styles.processingWrap}>
              <ActivityIndicator size="large" color="#FFFFFF" />
              <Text style={styles.processingText}>Processing captures…</Text>
              <Text style={styles.processingSubText}>Generating face embedding</Text>
            </View>
          ) : (
            <>
              {/* Step text */}
              <Text style={styles.captureStep}>
                Capture {captureCount + 1} of {TOTAL_CAPTURES}
              </Text>
              <Text style={styles.capturePrompt}>
                {modelsReady ? currentPrompt : 'Loading offline face models…'}
              </Text>

              {/* Progress bar */}
              <View style={styles.progressBarTrack}>
                <View
                  style={[styles.progressBarFill, { width: `${progressPct}%` }]}
                />
              </View>

              {/* Capture dots */}
              <View style={styles.captureDots}>
                {Array.from({ length: TOTAL_CAPTURES }).map((_, i) => (
                  <View
                    key={i}
                    style={[
                      styles.captureDot,
                      i < captureCount
                        ? styles.captureDotDone
                        : i === captureCount
                        ? styles.captureDotActive
                        : styles.captureDotIdle,
                    ]}
                  />
                ))}
              </View>

              <TouchableOpacity
                style={[styles.captureButton, captureBusy && styles.captureButtonDisabled]}
                onPress={handleManualCapture}
                disabled={
                  captureBusy ||
                  (CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS && !modelsReady)
                }
                activeOpacity={0.85}
              >
                {captureBusy ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.captureButtonText}>Capture</Text>
                )}
              </TouchableOpacity>
            </>
          )}
        </View>
      </View>
    );
  }

  // ---- Form phase --------------------------------------------------------

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" backgroundColor="#FFFFFF" />

      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.headerBack}>
          <Text style={styles.headerBackText}>{'< Back'}</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Enroll Employee</Text>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.sectionLabel}>Employee Details</Text>

        {/* NHAI ID */}
        <View style={styles.fieldWrap}>
          <Text style={styles.fieldLabel}>NHAI ID *</Text>
          <TextInput
            style={[styles.textInput, formErrors.nhaiId ? styles.inputError : undefined]}
            placeholder="e.g. ENG1234"
            placeholderTextColor="#9CA3AF"
            value={form.nhaiId}
            onChangeText={v => setForm(f => ({ ...f, nhaiId: v.toUpperCase() }))}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={20}
          />
          {formErrors.nhaiId ? (
            <Text style={styles.fieldError}>{formErrors.nhaiId}</Text>
          ) : (
            <Text style={styles.fieldHint}>4–20 alphanumeric characters</Text>
          )}
        </View>

        {/* Full Name */}
        <View style={styles.fieldWrap}>
          <Text style={styles.fieldLabel}>Full Name *</Text>
          <TextInput
            style={[styles.textInput, formErrors.name ? styles.inputError : undefined]}
            placeholder="e.g. Rajesh Kumar"
            placeholderTextColor="#9CA3AF"
            value={form.name}
            onChangeText={v => setForm(f => ({ ...f, name: v }))}
            autoCapitalize="words"
            autoCorrect={false}
            maxLength={60}
          />
          {formErrors.name ? (
            <Text style={styles.fieldError}>{formErrors.name}</Text>
          ) : null}
        </View>

        {/* Role picker */}
        <View style={styles.fieldWrap}>
          <Text style={styles.fieldLabel}>Role *</Text>
          <View style={styles.roleGrid}>
            {ROLE_OPTIONS.map(opt => (
              <TouchableOpacity
                key={opt.value}
                style={[
                  styles.roleChip,
                  form.role === opt.value && styles.roleChipSelected,
                ]}
                onPress={() => setForm(f => ({ ...f, role: opt.value }))}
              >
                <Text
                  style={[
                    styles.roleChipText,
                    form.role === opt.value && styles.roleChipTextSelected,
                  ]}
                >
                  {opt.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* Instructions */}
        <View style={styles.instructionsCard}>
          <Text style={styles.instructionsTitle}>Capture Instructions</Text>
          {CAPTURE_PROMPTS.map((p, i) => (
            <Text key={i} style={styles.instructionItem}>
              {i + 1}. {p}
            </Text>
          ))}
          <Text style={styles.instructionsNote}>
            Ensure good lighting and remove glasses or face coverings.
          </Text>
        </View>

        {/* Start button */}
        <TouchableOpacity
          style={styles.primaryBtn}
          onPress={handleBeginCapture}
          activeOpacity={0.85}
        >
          <Text style={styles.primaryBtnText}>Begin Face Capture</Text>
        </TouchableOpacity>

        <View style={styles.footerSpacer} />
      </ScrollView>
    </SafeAreaView>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const NHAI_ORANGE = '#063B73';

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#F9FAFB',
  },
  centeredContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: '#F9FAFB',
  },
  errorTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#EF4444',
    marginBottom: 20,
  },
  // Header
  header: {
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
    elevation: 2,
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
  },
  headerBack: {
    marginRight: 12,
  },
  headerBackText: {
    color: NHAI_ORANGE,
    fontSize: 15,
    fontWeight: '600',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#111827',
    flex: 1,
  },
  scroll: { flex: 1 },
  scrollContent: { padding: 20 },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#6B7280',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 16,
  },
  // Form fields
  fieldWrap: { marginBottom: 20 },
  fieldLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: '#374151',
    marginBottom: 6,
  },
  textInput: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#D1D5DB',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: '#111827',
  },
  inputError: {
    borderColor: '#EF4444',
  },
  fieldError: {
    color: '#EF4444',
    fontSize: 12,
    marginTop: 4,
  },
  fieldHint: {
    color: '#9CA3AF',
    fontSize: 12,
    marginTop: 4,
  },
  // Role chips
  roleGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  roleChip: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#D1D5DB',
  },
  roleChipSelected: {
    backgroundColor: NHAI_ORANGE,
    borderColor: NHAI_ORANGE,
  },
  roleChipText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#374151',
  },
  roleChipTextSelected: {
    color: '#FFFFFF',
  },
  // Instructions card
  instructionsCard: {
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    borderRadius: 12,
    padding: 16,
    marginBottom: 24,
  },
  instructionsTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#92400E',
    marginBottom: 10,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  instructionItem: {
    fontSize: 13,
    color: '#78350F',
    marginBottom: 4,
    lineHeight: 20,
  },
  instructionsNote: {
    fontSize: 12,
    color: '#B45309',
    marginTop: 8,
    fontStyle: 'italic',
  },
  // Primary button
  resultActions: {
    alignSelf: 'stretch',
    width: '100%',
    maxWidth: 320,
    marginTop: 8,
  },
  primaryBtn: {
    backgroundColor: NHAI_ORANGE,
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
    elevation: 3,
    shadowColor: NHAI_ORANGE,
    shadowOpacity: 0.35,
    shadowOffset: { width: 0, height: 3 },
    shadowRadius: 5,
  },
  primaryBtnWide: {
    alignSelf: 'stretch',
    width: '100%',
    minHeight: 52,
    justifyContent: 'center',
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '800',
  },
  secondaryLinkBtn: {
    paddingVertical: 14,
    alignItems: 'center',
  },
  secondaryLinkText: {
    color: NHAI_ORANGE,
    fontSize: 14,
    fontWeight: '600',
  },
  footerSpacer: { height: 24 },
  // Camera phase
  cameraContainer: {
    flex: 1,
    backgroundColor: '#000',
  },
  cameraTopBar: {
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
  cameraScreenTitle: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  topBarPlaceholder: { width: 70 },
  capturePanel: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingBottom: 52,
    paddingHorizontal: 24,
    alignItems: 'center',
    backgroundColor: 'transparent',
  },
  captureStep: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 4,
  },
  capturePrompt: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 16,
    textAlign: 'center',
  },
  progressBarTrack: {
    width: '100%',
    height: 4,
    backgroundColor: 'rgba(255,255,255,0.25)',
    borderRadius: 2,
    marginBottom: 14,
  },
  progressBarFill: {
    height: 4,
    backgroundColor: NHAI_ORANGE,
    borderRadius: 2,
  },
  captureDots: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 24,
  },
  captureDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  captureDotIdle: {
    backgroundColor: 'rgba(255,255,255,0.3)',
  },
  captureDotActive: {
    backgroundColor: NHAI_ORANGE,
  },
  captureDotDone: {
    backgroundColor: '#22C55E',
  },
  captureButton: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: NHAI_ORANGE,
    minWidth: 160,
    minHeight: 48,
    paddingHorizontal: 24,
    borderRadius: 10,
  },
  captureButtonDisabled: {
    opacity: 0.65,
  },
  captureButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  processingWrap: {
    alignItems: 'center',
    gap: 10,
    paddingBottom: 10,
  },
  processingText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
  },
  processingSubText: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: 13,
  },
  // Result screens
  resultContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  successIcon: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: '#DCFCE7',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  successIconText: {
    fontSize: 40,
    color: '#22C55E',
  },
  errorIcon: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  errorIconText: {
    fontSize: 40,
    color: '#EF4444',
  },
  resultTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: '#111827',
    marginBottom: 10,
    textAlign: 'center',
  },
  resultSubtitle: {
    fontSize: 15,
    color: '#6B7280',
    marginBottom: 32,
    textAlign: 'center',
    lineHeight: 22,
  },
});

export default EnrollmentScreen;
