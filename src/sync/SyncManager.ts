/**
 * SyncManager — singleton that uploads unsynced attendance events and employee
 * enrollments to a lightweight HTTPS sync endpoint.
 *
 * Upload order:
 *   1. Attendance events (primary workload — up to SYNC_BATCH_SIZE per run).
 *   2. Unsynced employee enrollment metadata (if no pending attendance events).
 *
 * Concurrency guard: only one sync run is allowed at a time (isSyncing flag).
 * Callers may check isSyncInProgress() before triggering a manual sync.
 *
 * The endpoint is provided from Keychain under the service key
 * 'nhai_faceguard_sync'. The APK does not ship with a hardcoded endpoint or
 * bearer token.
 */

import NetInfo from '@react-native-community/netinfo';
import * as Keychain from 'react-native-keychain';
import { Buffer } from 'buffer';
import { CONFIG } from '../constants/config';
import { Logger } from '../utils/Logger';
import { generateUUID } from '../utils/uuid';
import { DatabaseManager } from '../db/DatabaseManager';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type SyncStatus =
  | 'success'
  | 'no_network'
  | 'already_running'
  | 'nothing_to_sync'
  | 'error'
  | 'no_credentials';

export type SyncResult = {
  status: SyncStatus;
  syncedCount?: number;
  error?: string;
};

type SyncTarget = {
  endpoint: string;
  token: string;
};

// ---------------------------------------------------------------------------
// SyncManager singleton
// ---------------------------------------------------------------------------

export class SyncManager {
  private static instance: SyncManager;
  private isSyncing = false;
  private deviceId = '';

  private constructor() {}

  static getInstance(): SyncManager {
    if (!SyncManager.instance) SyncManager.instance = new SyncManager();
    return SyncManager.instance;
  }

  /** Provide the device identifier used as the S3 key prefix. */
  setDeviceId(id: string): void {
    this.deviceId = id;
  }

  // -------------------------------------------------------------------------
  // Core sync entry point
  // -------------------------------------------------------------------------

  /**
   * Attempt a full sync cycle.
   *
   * Steps:
   *   1. Guard against concurrent runs.
   *   2. Check network connectivity.
   *   3. Opportunistically refresh NTP time.
   *   4. Load sync endpoint configuration from Keychain.
   *   5. Upload pending attendance events (batch of up to SYNC_BATCH_SIZE).
   *      – If none, fall through to employee enrollment metadata upload.
   *   6. On successful S3 upload: mark records synced, purge old events,
   *      write a sync_log row.
   */
  async triggerSync(): Promise<SyncResult> {
    if (this.isSyncing) {
      Logger.info('SyncManager', 'Sync already in progress — skipping.');
      return { status: 'already_running' };
    }

    this.isSyncing = true;

    try {
      // ── 1. Network check ─────────────────────────────────────────────────
      const netInfo = await NetInfo.fetch();
      if (!netInfo.isConnected || !netInfo.isInternetReachable) {
        Logger.info('SyncManager', 'No network — deferring sync.');
        return { status: 'no_network' };
      }

      // ── 2. Opportunistic NTP sync ─────────────────────────────────────────
      try {
        const { default: SecureTimestamp } = await import('../security/SecureTimestamp');
        await SecureTimestamp.getInstance().syncNTP();
      } catch (ntpErr) {
        // NTP failure is non-fatal; log but continue with sync.
        Logger.warn('SyncManager', 'NTP sync failed (non-fatal)', ntpErr);
      }

      // ── 3. Sync endpoint configuration ───────────────────────────────────
      const creds = await Keychain.getGenericPassword({
        service: 'nhai_faceguard_sync',
      });
      const syncTarget = this.resolveSyncTarget(creds);
      if (!syncTarget) {
        Logger.warn('SyncManager', 'No sync endpoint configured.');
        return { status: 'no_credentials' };
      }

      // ── 4. Load pending attendance events ─────────────────────────────────
      const { AttendanceRepository } = await import('../db/AttendanceRepository');
      const attendanceRepo = AttendanceRepository.getInstance();
      const unsyncedEvents = await attendanceRepo.getUnsyncedEvents(
        CONFIG.SYNC_BATCH_SIZE,
      );

      // ── 5a. Upload attendance events if any ───────────────────────────────
      if (unsyncedEvents.length > 0) {
        const batchId = generateUUID();

        // Serialise Uint8Array face thumbnails as Base64 strings so the JSON
        // payload is self-contained (no binary octets).
        const serialisedEvents = unsyncedEvents.map((e) => ({
          ...e,
          faceThumbnail:
            e.faceThumbnail != null
              ? Buffer.from(e.faceThumbnail).toString('base64')
              : null,
        }));

        const payload = JSON.stringify({
          batchId,
          deviceId: this.deviceId,
          uploadedAt: Date.now(),
          events: serialisedEvents,
        });

        Logger.info(
          'SyncManager',
          `Uploading ${unsyncedEvents.length} attendance event(s) — batch ${batchId}`,
        );

        await this.uploadBatch(syncTarget, 'attendance', batchId, payload);

        // Mark each event synced only after the upload is confirmed.
        for (const event of unsyncedEvents) {
          await attendanceRepo.markEventSynced(event.id);
        }

        // Purge local copies that are old enough.
        await attendanceRepo.purgeOldSyncedEvents(
          CONFIG.PURGE_AFTER_SYNC_DAYS * 86_400_000,
        );

        // Write sync_log row.
        await this.writeSyncLog(batchId, unsyncedEvents.length, 'success');

        Logger.info(
          'SyncManager',
          `Sync complete — ${unsyncedEvents.length} attendance event(s) uploaded.`,
        );
        return { status: 'success', syncedCount: unsyncedEvents.length };
      }

      // ── 5b. No attendance events — try unsynced employee enrollments ───────
      const { EmployeeRepository } = await import('../db/EmployeeRepository');
      const employeeRepo = EmployeeRepository.getInstance();
      const unsyncedEmployees = await employeeRepo.getUnsyncedEmployees();

      if (unsyncedEmployees.length === 0) {
        Logger.info('SyncManager', 'Nothing to sync.');
        return { status: 'nothing_to_sync' };
      }

      const batchId = generateUUID();

      // Privacy: raw embeddings are NOT uploaded — only enrollment metadata.
      const employeePayload = JSON.stringify({
        batchId,
        type: 'enrollments',
        deviceId: this.deviceId,
        uploadedAt: Date.now(),
        employees: unsyncedEmployees.map((e) => ({
          id: e.id,
          nhaiId: e.nhaiId,
          name: e.name,
          role: e.role,
          enrolledAt: e.enrolledAt,
          enrolledByDevice: e.enrolledByDevice,
          enrollmentSignature: e.enrollmentSignature,
          isActive: e.isActive,
        })),
      });

      Logger.info(
        'SyncManager',
        `Uploading ${unsyncedEmployees.length} enrollment(s) — batch ${batchId}`,
      );

      await this.uploadBatch(syncTarget, 'enrollments', batchId, employeePayload);

      for (const emp of unsyncedEmployees) {
        await employeeRepo.markEmployeeSynced(emp.id);
      }

      await this.writeSyncLog(batchId, unsyncedEmployees.length, 'success');

      Logger.info(
        'SyncManager',
        `Sync complete — ${unsyncedEmployees.length} enrollment(s) uploaded.`,
      );
      return { status: 'success', syncedCount: unsyncedEmployees.length };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      Logger.error('SyncManager', 'Sync failed', message);
      return { status: 'error', error: message };
    } finally {
      this.isSyncing = false;
    }
  }

  /** Returns `true` while a sync cycle is in flight. */
  isSyncInProgress(): boolean {
    return this.isSyncing;
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  private resolveSyncTarget(
    creds: false | Keychain.UserCredentials,
  ): SyncTarget | null {
    const endpoint = creds ? creds.username.trim() : CONFIG.SYNC_UPLOAD_ENDPOINT;
    const token = creds ? creds.password.trim() : '';
    if (!endpoint || !token) { return null; }
    return { endpoint, token };
  }

  private async uploadBatch(
    target: SyncTarget,
    type: 'attendance' | 'enrollments',
    batchId: string,
    body: string,
  ): Promise<void> {
    const response = await fetch(target.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${target.token}`,
      },
      body: JSON.stringify({
        bucket: CONFIG.AWS_S3_BUCKET,
        region: CONFIG.AWS_REGION,
        key: `${type}/${this.deviceId}/${batchId}.json`,
        payload: JSON.parse(body),
      }),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(
        `Sync endpoint returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
      );
    }
  }

  /**
   * Append a row to the local sync_log table for audit purposes.
   */
  private async writeSyncLog(
    batchId: string,
    recordCount: number,
    status: 'success' | 'error',
    errorMessage?: string,
  ): Promise<void> {
    try {
      const db = DatabaseManager.getInstance().getDB();
      const syncedAt = Date.now();
      await db.executeAsync(
        `INSERT INTO sync_log (id, batch_id, synced_at, record_count, status, error_message)
         VALUES (?, ?, ?, ?, ?, ?);`,
        [
          generateUUID(),
          batchId,
          syncedAt,
          recordCount,
          status,
          errorMessage ?? null,
        ],
      );
      if (status === 'success') {
        await db.executeAsync(
          `UPDATE app_config SET value = ?, updated_at = ? WHERE key = 'last_sync_timestamp';`,
          [String(syncedAt), syncedAt],
        );
      }
    } catch (logErr) {
      // Logging failure must never prevent the sync result from being returned.
      Logger.warn('SyncManager', 'Failed to write sync_log row', logErr);
    }
  }
}
