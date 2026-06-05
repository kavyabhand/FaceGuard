/**
 * useEnrollment — React hook that manages the full employee enrollment flow.
 *
 * Enrollment steps:
 *   1. Validate NHAI ID and name inputs.
 *   2. Capture N face embeddings from multiple angles (5 by default).
 *   3. Average the captured embeddings and L2-normalise the result for a
 *      more robust identity template.
 *   4. Obtain the current secure timestamp and device ID from the DB.
 *   5. Sign the enrollment payload with the device private key.
 *   6. Persist to the local SQLite employees table via EmployeeRepository.
 *
 * In a production build, captureMultipleAngles() would drive the camera
 * to collect real MobileFaceNet embeddings across yaw/pitch variations.
 * The demo implementation returns normalised cryptographic-random embeddings with a
 * simulated delay so the UI state machine and downstream DB/signing paths
 * are exercised identically.
 *
 * State machine:
 *   idle → capturing → processing → success
 *                   ↘                     ↗
 *                     error (any step)
 */

import { useCallback, useRef, useState } from 'react';
import { CONFIG } from '../constants/config';
import { normalizeRows } from '../db/rows';
import { Logger } from '../utils/Logger';
import type { EmployeeRole } from '../db/EmployeeRepository';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type EnrollmentState =
  | 'idle'
  | 'capturing'
  | 'processing'
  | 'success'
  | 'error';

export type EnrollmentResult =
  | { success: true; employeeId: string }
  | { success: false; error: string };

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useEnrollment() {
  const [enrollmentState, setEnrollmentState] =
    useState<EnrollmentState>('idle');

  // Accumulated embeddings from previous capture calls (supports incremental
  // multi-session enrollment in future).
  const capturedEmbeddings = useRef<Float32Array[]>([]);

  // ── Private helpers ────────────────────────────────────────────────────────

  /**
   * Compute the element-wise average of a set of embeddings and return an
   * L2-normalised result vector.  Averaging multiple captures (different
   * angles, lighting) produces a more robust gallery template than a single
   * shot.
   */
  const averageEmbeddings = useCallback(
    (embeddings: Float32Array[]): Float32Array => {
      if (embeddings.length === 0) {
        return new Float32Array(CONFIG.EMBEDDING_DIMENSION);
      }

      const result = new Float32Array(CONFIG.EMBEDDING_DIMENSION);

      for (const emb of embeddings) {
        for (let i = 0; i < CONFIG.EMBEDDING_DIMENSION; i++) {
          result[i] += emb[i];
        }
      }
      for (let i = 0; i < CONFIG.EMBEDDING_DIMENSION; i++) {
        result[i] /= embeddings.length;
      }

      // L2-normalise the averaged vector so cosine similarity works correctly.
      let normSq = 0;
      for (let i = 0; i < CONFIG.EMBEDDING_DIMENSION; i++) {
        normSq += result[i] * result[i];
      }
      const norm = Math.sqrt(normSq);
      if (norm > 0) {
        for (let i = 0; i < CONFIG.EMBEDDING_DIMENSION; i++) {
          result[i] /= norm;
        }
      }

      return result;
    },
    [],
  );

  // ── Public API ─────────────────────────────────────────────────────────────

  const createDemoEmbedding = useCallback((): Float32Array => {
    const emb = new Float32Array(CONFIG.EMBEDDING_DIMENSION);
    const random = new Uint8Array(CONFIG.EMBEDDING_DIMENSION);
    crypto.getRandomValues(random);
    for (let j = 0; j < CONFIG.EMBEDDING_DIMENSION; j++) {
      emb[j] = (random[j] / 127.5) - 1;
    }

    let normSq = 0;
    for (let j = 0; j < CONFIG.EMBEDDING_DIMENSION; j++) {
      normSq += emb[j] * emb[j];
    }
    const norm = Math.sqrt(normSq);
    if (norm > 0) {
      for (let j = 0; j < CONFIG.EMBEDDING_DIMENSION; j++) {
        emb[j] /= norm;
      }
    }

    return emb;
  }, []);

  const captureSingleAngle = useCallback(async (embedding?: Float32Array): Promise<number> => {
    setEnrollmentState('capturing');
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    const resolved =
      embedding ??
      (CONFIG.ENABLE_SNAPSHOT_PIPELINE ? undefined : createDemoEmbedding());
    if (!resolved) {
      throw new Error('Face capture failed. Hold steady in the oval and retry.');
    }
    capturedEmbeddings.current = [...capturedEmbeddings.current, resolved];
    return capturedEmbeddings.current.length;
  }, [createDemoEmbedding]);

  /**
   * Capture `count` face embeddings with a short delay between each shot to
   * encourage the user to shift their head angle slightly.
   *
   * In production this triggers VisionCamera frame captures and feeds them
   * through MobileFaceNet.  In the demo, random unit vectors are returned.
   */
  const captureMultipleAngles = useCallback(
    async (count: number = 5): Promise<Float32Array[]> => {
      const embeddings: Float32Array[] = [];

      for (let i = 0; i < count; i++) {
        embeddings.push(createDemoEmbedding());

        // Simulate the 500 ms inter-capture delay (real camera would wait for
        // the user to change head angle between shots).
        await new Promise<void>((resolve) => setTimeout(resolve, 500));
      }

      return embeddings;
    },
    [createDemoEmbedding],
  );

  /**
   * Run the full enrollment pipeline for a new employee.
   *
   * @param nhaiId  Employee's NHAI identifier (4–20 chars, must be unique).
   * @param name    Display name used in the attendance log.
   * @param role    Job role (engineer | contractor | consultant | supervisor).
   * @returns EnrollmentResult — success with the new employee UUID, or failure
   *          with a human-readable error string.
   */
  const enroll = useCallback(
    async (
      nhaiId: string,
      name: string,
      role: EmployeeRole,
    ): Promise<EnrollmentResult> => {
      // ── Input validation ────────────────────────────────────────────────
      const trimmedNhaiId = nhaiId.trim();
      const trimmedName = name.trim();

      if (!trimmedNhaiId || !trimmedName) {
        return { success: false, error: 'NHAI ID and name are required.' };
      }
      if (trimmedNhaiId.length < 4 || trimmedNhaiId.length > 20) {
        return {
          success: false,
          error: 'NHAI ID must be between 4 and 20 characters.',
        };
      }
      if (trimmedName.length < 2 || trimmedName.length > 100) {
        return {
          success: false,
          error: 'Name must be between 2 and 100 characters.',
        };
      }

      setEnrollmentState('capturing');

      try {
        // ── Step 1: Capture embeddings ──────────────────────────────────
        const embeddings =
          capturedEmbeddings.current.length > 0
            ? capturedEmbeddings.current
            : await captureMultipleAngles(5);
        capturedEmbeddings.current = embeddings;

        setEnrollmentState('processing');

        // ── Step 2: Average and normalise ───────────────────────────────
        const averaged = averageEmbeddings(embeddings);

        // ── Step 3: Resolve dependencies ────────────────────────────────
        const { default: KeyManager } = await import('../security/KeyManager');
        const { DatabaseManager } = await import('../db/DatabaseManager');
        const { EmployeeRepository } = await import('../db/EmployeeRepository');
        const { default: SecureTimestamp } = await import(
          '../security/SecureTimestamp'
        );

        // ── Step 4: Secure timestamp ────────────────────────────────────
        const timeResult = await SecureTimestamp.getInstance().getSecureTime();

        // ── Step 5: Device ID ───────────────────────────────────────────
        const configResult = await DatabaseManager.getInstance()
          .getDB()
          .executeAsync(
            'SELECT value FROM app_config WHERE key = ? LIMIT 1;',
            ['device_id'],
          );
        const rows = normalizeRows<{ value: string }>(configResult.rows);
        const deviceId: string =
          rows.length > 0 ? rows[0].value : 'unknown';

        // ── Step 6: Sign enrollment payload ────────────────────────────
        const enrollmentPayload = JSON.stringify({
          nhaiId: trimmedNhaiId,
          name: trimmedName,
          role,
          enrolledAt: timeResult.timestampMs,
          deviceId,
        });
        const signature = await KeyManager.getInstance().signPayload(
          enrollmentPayload,
        );

        // ── Step 7: Persist ─────────────────────────────────────────────
        const employeeId = await EmployeeRepository.getInstance().enrollEmployee(
          {
            nhaiId: trimmedNhaiId,
            name: trimmedName,
            role,
            embedding: averaged,
            enrolledAt: timeResult.timestampMs,
            enrolledByDevice: deviceId,
            enrollmentSignature: signature,
          },
        );

        setEnrollmentState('success');
        return { success: true, employeeId };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        Logger.error('useEnrollment', 'Enrollment failed', message);
        setEnrollmentState('error');
        return { success: false, error: message };
      }
    },
    [captureMultipleAngles, averageEmbeddings],
  );

  /**
   * Reset hook state back to 'idle' and clear accumulated embeddings.
   * Call this when the user dismisses the enrollment screen or wants to retry.
   */
  const reset = useCallback((): void => {
    capturedEmbeddings.current = [];
    setEnrollmentState('idle');
  }, []);

  return {
    enroll,
    captureSingleAngle,
    captureMultipleAngles,
    enrollmentState,
    reset,
  };
}
