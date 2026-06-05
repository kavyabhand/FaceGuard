/**
 * useFaceAuth — React hook that orchestrates the full biometric authentication
 * pipeline for the NHAI FaceGuard attendance screen.
 *
 * Pipeline (per camera frame):
 *   1. Frame throttle   — skip every N-th frame (CONFIG.FACE_DETECTION_INTERVAL_FRAMES)
 *   2. Concurrency lock — skip if previous pipeline run has not finished
 *   3. Frame resize     — 128×128 via vision-camera-resize-plugin (worklet)
 *   4. Face detection   — BlazeFace short-range TFLite model (worklet, runSync)
 *   5. Quality check    — face bounding box size / sharpness guard
 *   6. Liveness         — MiniFASNet passive liveness (worklet, runSync)
 *   7. Embedding        — MobileFaceNet / ArcFace (worklet, runSync)
 *   8. Recognition      — cosine-similarity match against enrolled gallery
 *   9. Attendance write — AttendanceRepository.recordAttendance()
 *  10. Non-blocking S3  — SyncManager.triggerSync()
 *
 * Threading model:
 *   - Steps 1–7 execute inside a VisionCamera JS worklet (background thread,
 *     no React state access).
 *   - Steps 8–10 execute on the JS thread via useRunOnJS callbacks.
 *   - State updates (setAuthResult, setFaceBox) always happen on the JS thread.
 *
 * Model integration:
 *   BlazeFaceDetector.detectFace(), MiniFASNetLiveness, and
 *   MobileFaceNetRecognizer.extractEmbedding() are called synchronously inside
 *   the worklet using react-native-fast-tflite's model.runSync().
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useRunOnJS, useSharedValue } from 'react-native-worklets-core';
import { useFrameProcessor } from 'react-native-vision-camera';
import type { Camera, Frame } from 'react-native-vision-camera';
import { useTensorflowModel } from 'react-native-fast-tflite';
import { useResizePlugin } from 'vision-camera-resize-plugin';
import { CONFIG } from '../constants/config';
import { normalizeRows } from '../db/rows';
import { Logger } from '../utils/Logger';
import { detectFace } from '../ml/BlazeFaceDetector';
import { checkLiveness } from '../ml/MiniFASNetLiveness';
import { extractEmbedding } from '../ml/MobileFaceNetRecognizer';
import type { BoundingBox } from '../ml/BlazeFaceDetector';
import { ModelManager } from '../ml/ModelManager';
import { runAttendancePipeline } from '../ml/runAuthPipeline';
import {
  ActiveLivenessDetector,
  selectRandomChallenge,
  type ActiveLivenessChallenge,
} from '../ml/ActiveLiveness';
import { detectPrimaryFaceForLiveness } from '../ml/detectActiveLivenessFace';
import { getDeviceResetEpoch } from '../utils/deviceResetEpoch';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AuthState =
  | 'idle'
  | 'detecting_face'
  | 'checking_liveness'
  | 'liveness_challenge'
  | 'recognizing'
  | 'success'
  | 'spoof_detected'
  | 'no_match'
  | 'quality_fail'
  | 'error';

export type AuthEmployee = {
  id: string;
  nhaiId: string;
  name: string;
  role: string;
};

export type AuthResult = {
  state: AuthState;
  employee?: AuthEmployee;
  livenessScore?: number;
  recognitionScore?: number;
  livenessMethod?: string;
  errorMessage?: string;
};

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useFaceAuth(
  cameraRef?: RefObject<Camera | null>,
  cameraReady = true,
) {
  const [authResult, setAuthResult] = useState<AuthResult>({ state: 'idle' });
  const [faceBox, setFaceBox] = useState<BoundingBox | null>(null);
  const [managerReady, setManagerReady] = useState(
    () => ModelManager.getInstance().isInitialized(),
  );
  const snapshotBusyRef = useRef(false);
  const pendingRecognitionRef = useRef<{
    embedding: Float32Array;
    livenessScore: number;
  } | null>(null);
  const activeDetectorRef = useRef<ActiveLivenessDetector | null>(null);
  const challengeKindRef = useRef<ActiveLivenessChallenge>('blink');
  const challengeStartedAtRef = useRef(0);
  const [activeChallenge, setActiveChallenge] = useState<ActiveLivenessChallenge | null>(
    null,
  );
  const [challengeTimeRemaining, setChallengeTimeRemaining] = useState(0);
  const blaze = useTensorflowModel(require('../../assets/models/blazeface_short.tflite'));
  const liveness = useTensorflowModel(require('../../assets/models/minifasnet_v1se.tflite'));
  const recognizer = useTensorflowModel(require('../../assets/models/mobilefacenet_arcface_int8.tflite'));
  const { resize } = useResizePlugin();

  const blazeModel = blaze.state === 'loaded' ? blaze.model : undefined;
  const livenessModel = liveness.state === 'loaded' ? liveness.model : undefined;
  const recognizerModel = recognizer.state === 'loaded' ? recognizer.model : undefined;

  // Shared values — accessible from both the JS thread and the camera worklet.
  // Must use useSharedValue (not useRef) for cross-thread access.
  const frameCounter = useSharedValue(0);
  const isProcessing = useSharedValue(false);

  // Gallery embeddings loaded once from the local database.
  const embeddingCandidates = useRef<
    Array<{ id: string; nhaiId: string; name: string; embedding: Float32Array }>
  >([]);
  const isCandidatesLoaded = useRef(false);
  const galleryEpochRef = useRef(0);

  // ── Candidate loading ──────────────────────────────────────────────────────

  /**
   * Pre-load all active employee embeddings into memory so the worklet can
   * match against them without async DB calls.  Safe to call multiple times —
   * subsequent calls are no-ops once loaded.
   */
  const loadCandidates = useCallback(async (): Promise<void> => {
    const epoch = getDeviceResetEpoch();
    if (isCandidatesLoaded.current && galleryEpochRef.current === epoch) {
      return;
    }
    galleryEpochRef.current = epoch;
    isCandidatesLoaded.current = false;
    try {
      const { EmployeeRepository } = await import('../db/EmployeeRepository');
      embeddingCandidates.current =
        await EmployeeRepository.getInstance().getAllEmbeddingsForMatching();
      isCandidatesLoaded.current = true;
      Logger.info(
        'useFaceAuth',
        `Loaded ${embeddingCandidates.current.length} embedding(s) for matching.`,
      );
    } catch (err) {
      Logger.error('useFaceAuth', 'Failed to load employee gallery', err);
      setAuthResult({
        state: 'error',
        errorMessage: 'Failed to load employee database. Contact supervisor.',
      });
    }
  }, []);

  // ── Worklet → JS bridge callbacks ─────────────────────────────────────────
  // These are created with useRunOnJS so they can be called from the worklet
  // thread and automatically marshal execution to the React JS thread.

  const onFaceDetected = useRunOnJS((box: BoundingBox): void => {
    setFaceBox(box);
    setAuthResult({ state: 'checking_liveness' });
  }, []);

  const onNoFace = useRunOnJS((): void => {
    setFaceBox(null);
    setAuthResult({ state: 'detecting_face' });
  }, []);

  const onQualityFail = useRunOnJS((message: string): void => {
    setAuthResult({ state: 'quality_fail', errorMessage: message });
    isProcessing.value = false;
  }, []);

  const onSpoofDetected = useRunOnJS((livenessScore: number): void => {
    setAuthResult({ state: 'spoof_detected', livenessScore });
    isProcessing.value = false;
  }, []);

  const onLivenessChallenge = useRunOnJS((livenessScore: number): void => {
    setAuthResult({ state: 'liveness_challenge', livenessScore });
    isProcessing.value = false;
  }, []);

  /**
   * Recognition + DB write on the React JS thread.
   * Must be a plain callback — useRunOnJS does not run when invoked from JS
   * (snapshot pipeline); only use the worklet wrapper below for frame processors.
   */
  const performRecognition = useCallback(
    async (
      embeddingArray: number[],
      livenessScore: number,
      livenessMethod: string,
    ): Promise<void> => {
      try {
        setAuthResult({ state: 'recognizing' });

        const embedding = new Float32Array(embeddingArray);
        const { matchAgainstDatabase } = await import(
          '../ml/MobileFaceNetRecognizer'
        );

        if (embeddingCandidates.current.length === 0) {
          setAuthResult({
            state: 'no_match',
            livenessScore,
            errorMessage:
              'No employees enrolled on this device. Contact supervisor.',
          });
          return;
        }

        const match = await matchAgainstDatabase(
          embedding,
          embeddingCandidates.current,
        );

        if (match?.matched) {
          setAuthResult({
            state: 'success',
            employee: {
              id: match.employeeId,
              nhaiId: match.nhaiId,
              name: match.employeeName,
              role: '',
            },
            livenessScore,
            recognitionScore: match.similarity,
            livenessMethod,
          });

          try {
            const { AttendanceRepository } = await import(
              '../db/AttendanceRepository'
            );
            const { default: SecureTimestamp } = await import(
              '../security/SecureTimestamp'
            );
            const { DatabaseManager } = await import('../db/DatabaseManager');

            const configResult = await DatabaseManager.getInstance()
              .getDB()
              .executeAsync(
                'SELECT value FROM app_config WHERE key = ? LIMIT 1;',
                ['device_id'],
              );
            const rows = normalizeRows<{ value: string }>(configResult.rows);
            const deviceId: string =
              rows.length > 0 ? rows[0].value : 'unknown';

            const timeResult =
              await SecureTimestamp.getInstance().getSecureTime();

            await AttendanceRepository.getInstance().recordAttendance({
              employeeId: match.employeeId,
              eventType: 'check_in',
              timestampSecure: timeResult.timestampMs,
              timestampSystem: Date.now(),
              timestampVerified: timeResult.isVerified,
              livenessScore,
              livenessMethod: livenessMethod as
                | 'passive'
                | 'active_blink'
                | 'active_turn',
              recognitionScore: match.similarity,
              result: 'success',
              deviceId,
            });
          } catch (attendanceErr) {
            Logger.error('useFaceAuth', 'Failed to record attendance', attendanceErr);
          }

          try {
            const { SyncManager } = await import('../sync/SyncManager');
            SyncManager.getInstance().triggerSync().catch(() => {});
          } catch {
            // non-fatal
          }
        } else {
          setAuthResult({
            state: 'no_match',
            livenessScore,
            recognitionScore: match?.similarity ?? 0,
            livenessMethod,
          });
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        Logger.error('useFaceAuth', 'Recognition error', message);
        setAuthResult({ state: 'error', errorMessage: 'Recognition failed.' });
      } finally {
        isProcessing.value = false;
      }
    },
    [],
  );

  const onRecognitionResult = useRunOnJS(performRecognition, [performRecognition]);

  // ── Frame processor (runs in VisionCamera worklet) ─────────────────────────

  const frameProcessor = useFrameProcessor(
    (frame: Frame) => {
      'worklet';
      if (blazeModel == null || livenessModel == null || recognizerModel == null) {
        return;
      }

      // Throttle: only process every N-th frame.
      frameCounter.value = (frameCounter.value ?? 0) + 1;
      if (
        frameCounter.value % CONFIG.FACE_DETECTION_INTERVAL_FRAMES !==
        0
      ) {
        return;
      }

      // Concurrency guard: skip if previous pipeline run is still in flight.
      if (isProcessing.value) return;

      try {
        const squareSize = Math.min(frame.width, frame.height);
        const cropX = Math.floor((frame.width - squareSize) / 2);
        const cropY = Math.floor((frame.height - squareSize) / 2);

        const detectorInput = resize(frame, {
          crop: {
            x: cropX,
            y: cropY,
            width: squareSize,
            height: squareSize,
          },
          scale: {
            width: CONFIG.BLAZEFACE_INPUT_SIZE,
            height: CONFIG.BLAZEFACE_INPUT_SIZE,
          },
          pixelFormat: 'rgb',
          dataType: 'float32',
        });

        const detection = detectFace(blazeModel, detectorInput);
        if (detection == null) {
          onNoFace();
          return;
        }
        if (!detection.detected) {
          if (detection.tooSmall) {
            onQualityFail('Move closer to camera.');
          } else {
            onNoFace();
          }
          return;
        }

        isProcessing.value = true;
        onFaceDetected(detection.box);

        const x1 = Math.max(0, Math.floor(cropX + detection.box.x1 * squareSize));
        const y1 = Math.max(0, Math.floor(cropY + detection.box.y1 * squareSize));
        const x2 = Math.min(frame.width, Math.ceil(cropX + detection.box.x2 * squareSize));
        const y2 = Math.min(frame.height, Math.ceil(cropY + detection.box.y2 * squareSize));
        const cropW = Math.max(1, x2 - x1);
        const cropH = Math.max(1, y2 - y1);

        const liveBytes = resize(frame, {
          crop: { x: x1, y: y1, width: cropW, height: cropH },
          scale: {
            width: CONFIG.MINIFASNET_INPUT_SIZE,
            height: CONFIG.MINIFASNET_INPUT_SIZE,
          },
          pixelFormat: 'rgb',
          dataType: 'uint8',
        });
        const liveInput = new Float32Array(liveBytes.length);
        for (let i = 0; i < liveBytes.length; i++) {
          liveInput[i] = liveBytes[i];
        }

        const liveResult = checkLiveness(livenessModel, liveInput);
        if (liveResult.decision === 'reject') {
          onSpoofDetected(liveResult.realProb);
          return;
        }
        if (liveResult.decision === 'uncertain') {
          onLivenessChallenge(liveResult.realProb);
          return;
        }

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

        const rawEmbedding = extractEmbedding(recognizerModel, recogInput);
        onRecognitionResult(Array.from(rawEmbedding), liveResult.realProb, 'passive');
      } catch {
        isProcessing.value = false;
        // Swallow worklet errors to prevent app crash; the main thread can
        // detect the frozen state via a watchdog timer if needed.
      }
    },
    [
      onNoFace,
      onFaceDetected,
      onQualityFail,
      onSpoofDetected,
      onLivenessChallenge,
      onRecognitionResult,
      blazeModel,
      livenessModel,
      recognizerModel,
      resize,
    ],
  );

  // ── Public helpers ─────────────────────────────────────────────────────────

  /**
   * Reset all auth state back to 'idle'.  Call this after the success / error
   * UI has been dismissed so the camera can begin a new detection cycle.
   */
  const resetAuth = useCallback((): void => {
    isProcessing.value = false;
    snapshotBusyRef.current = false;
    pendingRecognitionRef.current = null;
    activeDetectorRef.current = null;
    setActiveChallenge(null);
    setChallengeTimeRemaining(0);
    setAuthResult({ state: 'idle' });
    setFaceBox(null);
    import('../utils/cameraSnapshot').then(m => m.resetCameraSnapshotWarmup());
  }, []);

  const beginActiveChallenge = useCallback(
    (embedding: Float32Array, livenessScore: number, box: BoundingBox | null) => {
      const challenge = selectRandomChallenge();
      challengeKindRef.current = challenge;
      challengeStartedAtRef.current = Date.now();
      activeDetectorRef.current = new ActiveLivenessDetector(challenge);
      pendingRecognitionRef.current = { embedding, livenessScore };
      setFaceBox(box);
      setActiveChallenge(challenge);
      setChallengeTimeRemaining(
        Math.ceil(CONFIG.ACTIVE_LIVENESS_TIMEOUT_MS / 1000),
      );
      setAuthResult({
        state: 'liveness_challenge',
        livenessScore,
        livenessMethod: challenge === 'blink' ? 'active_blink' : 'active_turn',
      });
    },
    [],
  );

  const authStateRef = useRef(authResult.state);
  authStateRef.current = authResult.state;

  // Poll ModelManager readiness for snapshot pipeline.
  useEffect(() => {
    if (CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS) {
      return;
    }
    const timer = setInterval(() => {
      setManagerReady(ModelManager.getInstance().isInitialized());
    }, 400);
    return () => clearInterval(timer);
  }, []);

  // JS-thread snapshot scans (Android preview GPU capture; no worklets).
  useEffect(() => {
    if (!CONFIG.ENABLE_SNAPSHOT_PIPELINE || CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS) {
      return;
    }
    if (!managerReady || !cameraReady || cameraRef?.current == null) {
      return;
    }

    const scanStates = new Set<AuthState>([
      'idle',
      'detecting_face',
      'checking_liveness',
      'quality_fail',
    ]);

    const tick = async (): Promise<void> => {
      const state = authStateRef.current;
      if (snapshotBusyRef.current || !scanStates.has(state)) {
        return;
      }
      const camera = cameraRef.current;
      if (camera == null) {
        return;
      }

      snapshotBusyRef.current = true;
      try {
        const manager = ModelManager.getInstance();
        const { captureCameraRgbImage } = await import('../utils/cameraSnapshot');
        const image = await captureCameraRgbImage(camera);
        const pipeline = runAttendancePipeline(
          manager.getBlazeFace(),
          manager.getLiveness(),
          manager.getRecognizer(),
          image,
          { relaxedQuality: true },
        );

        if (pipeline.stage === 'no_face') {
          setFaceBox(null);
          setAuthResult({ state: 'detecting_face' });
          return;
        }

        if (pipeline.stage === 'quality_fail') {
          setAuthResult({
            state: 'quality_fail',
            errorMessage: pipeline.message ?? 'Image quality too low',
          });
          return;
        }
        if (pipeline.stage === 'spoof') {
          setAuthResult({
            state: 'spoof_detected',
            livenessScore: pipeline.livenessScore,
          });
          return;
        }
        if (pipeline.stage === 'error') {
          setAuthResult({
            state: 'error',
            errorMessage: pipeline.message ?? 'Camera processing failed',
          });
          return;
        }
        setFaceBox(pipeline.box ?? null);
        setAuthResult({ state: 'checking_liveness' });

        if (pipeline.stage === 'ready' && pipeline.embedding) {
          if (CONFIG.ENABLE_ACTIVE_LIVENESS) {
            beginActiveChallenge(
              pipeline.embedding,
              pipeline.livenessScore ?? 0,
              pipeline.box ?? null,
            );
          } else {
            await performRecognition(
              Array.from(pipeline.embedding),
              pipeline.livenessScore ?? 0,
              pipeline.livenessMethod ?? 'passive',
            );
          }
          return;
        }
      } catch (err) {
        Logger.warn('useFaceAuth', 'Snapshot scan failed', err);
      } finally {
        snapshotBusyRef.current = false;
      }
    };

    const interval = setInterval(() => {
      tick().catch(() => {
        snapshotBusyRef.current = false;
      });
    }, CONFIG.SNAPSHOT_SCAN_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [managerReady, cameraRef, cameraReady, performRecognition, beginActiveChallenge]);

  // Active liveness challenge loop (ML Kit on camera snapshots).
  useEffect(() => {
    if (!CONFIG.ENABLE_ACTIVE_LIVENESS || CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS) {
      return;
    }
    if (!managerReady || !cameraReady || cameraRef?.current == null) {
      return;
    }
    if (authResult.state !== 'liveness_challenge') {
      return;
    }

    const challengeTick = async (): Promise<void> => {
      if (authStateRef.current !== 'liveness_challenge' || snapshotBusyRef.current) {
        return;
      }
      const detector = activeDetectorRef.current;
      const pending = pendingRecognitionRef.current;
      const camera = cameraRef.current;
      if (detector == null || pending == null || camera == null) {
        return;
      }

      const elapsed = Date.now() - challengeStartedAtRef.current;
      const secondsLeft = Math.max(
        0,
        Math.ceil((CONFIG.ACTIVE_LIVENESS_TIMEOUT_MS - elapsed) / 1000),
      );
      setChallengeTimeRemaining(secondsLeft);

      if (detector.isTimedOut()) {
        activeDetectorRef.current = null;
        pendingRecognitionRef.current = null;
        setActiveChallenge(null);
        setAuthResult({
          state: 'quality_fail',
          errorMessage: 'Liveness challenge timed out — blink or turn head and try again.',
        });
        return;
      }

      snapshotBusyRef.current = true;
      try {
        const snapshot = await camera.takeSnapshot({ quality: 88 });
        const face = await detectPrimaryFaceForLiveness(snapshot.path);
        if (face == null) {
          return;
        }

        const outcome = detector.processFrame(face);
        if (outcome === 'success') {
          activeDetectorRef.current = null;
          const method =
            challengeKindRef.current === 'blink' ? 'active_blink' : 'active_turn';
          await performRecognition(
            Array.from(pending.embedding),
            pending.livenessScore,
            method,
          );
          pendingRecognitionRef.current = null;
          setActiveChallenge(null);
        } else if (outcome === 'fail') {
          activeDetectorRef.current = null;
          pendingRecognitionRef.current = null;
          setActiveChallenge(null);
          setAuthResult({
            state: 'spoof_detected',
            livenessScore: pending.livenessScore,
          });
        }
      } catch (err) {
        Logger.warn('useFaceAuth', 'Active liveness frame failed', err);
      } finally {
        snapshotBusyRef.current = false;
      }
    };

    const poll = setInterval(() => {
      challengeTick().catch(() => {
        snapshotBusyRef.current = false;
      });
    }, CONFIG.ACTIVE_LIVENESS_POLL_MS);

    challengeTick().catch(() => {
      snapshotBusyRef.current = false;
    });

    return () => clearInterval(poll);
  }, [
    authResult.state,
    managerReady,
    cameraReady,
    cameraRef,
    performRecognition,
  ]);

  const workletModelsReady =
    blaze.state === 'loaded' &&
    liveness.state === 'loaded' &&
    recognizer.state === 'loaded';

  return {
    authResult,
    frameProcessor,
    resetAuth,
    faceBox,
    loadCandidates,
    activeChallenge,
    challengeTimeRemaining,
    modelsReady: CONFIG.ENABLE_CAMERA_FRAME_PROCESSORS
      ? workletModelsReady
      : managerReady,
    modelError:
      blaze.state === 'error'
        ? blaze.error.message
        : liveness.state === 'error'
          ? liveness.error.message
          : recognizer.state === 'error'
            ? recognizer.error.message
            : undefined,
  };
}
