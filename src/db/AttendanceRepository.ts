/**
 * AttendanceRepository — CRUD access layer for the `attendance_events` table.
 *
 * All queries use parameterised bindings to prevent SQL injection.
 * BLOB columns (face_thumbnail) are stored as Base-64 strings, consistent
 * with EmployeeRepository.
 */

import { DatabaseManager } from './DatabaseManager';
import { Buffer } from 'buffer';
import { generateUUID } from '../utils/uuid';
import { Logger } from '../utils/Logger';
import { normalizeRows } from './rows';

// ---------------------------------------------------------------------------
// Domain types
// ---------------------------------------------------------------------------

export type AttendanceEventType = 'check_in' | 'check_out';

export type LivenessMethod = 'passive' | 'active_blink' | 'active_turn';

export type AttendanceResult =
  | 'success'
  | 'spoof_rejected'
  | 'no_match'
  | 'quality_fail';

export interface AttendanceEventInput {
  employeeId: string;
  eventType: AttendanceEventType;
  timestampSecure: number;
  timestampSystem: number;
  timestampVerified: boolean;
  gpsLatitude?: number;
  gpsLongitude?: number;
  gpsAccuracy?: number;
  livenessScore: number;
  livenessMethod: LivenessMethod;
  recognitionScore: number;
  result: AttendanceResult;
  deviceId: string;
  faceThumbnail?: Uint8Array;
}

export interface AttendanceEvent extends AttendanceEventInput {
  id: string;
  synced: boolean;
  syncAttempts: number;
  lastSyncAttempt?: number;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// Serialisation helpers
// ---------------------------------------------------------------------------

/**
 * Serialise a Uint8Array to a Base-64 string for SQLite BLOB storage.
 */
function bytesToBlob(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

/**
 * Deserialise a Base-64 string back to a Uint8Array.
 */
function blobToBytes(base64str: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64str, 'base64'));
}

// ---------------------------------------------------------------------------
// Row → domain mapper
// ---------------------------------------------------------------------------

// op-sqlite returns rows as plain objects; value types are unknown at compile
// time, so we accept `any` here and cast explicitly.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToAttendanceEvent(row: Record<string, any>): AttendanceEvent {
  return {
    id: row.id as string,
    employeeId: row.employee_id as string,
    eventType: row.event_type as AttendanceEventType,
    timestampSecure: row.timestamp_secure as number,
    timestampSystem: row.timestamp_system as number,
    timestampVerified: (row.timestamp_verified as number) === 1,
    gpsLatitude: row.gps_latitude != null ? (row.gps_latitude as number) : undefined,
    gpsLongitude: row.gps_longitude != null ? (row.gps_longitude as number) : undefined,
    gpsAccuracy: row.gps_accuracy != null ? (row.gps_accuracy as number) : undefined,
    livenessScore: row.liveness_score as number,
    livenessMethod: row.liveness_method as LivenessMethod,
    recognitionScore: row.recognition_score as number,
    result: row.result as AttendanceResult,
    deviceId: row.device_id as string,
    faceThumbnail:
      row.face_thumbnail != null
        ? blobToBytes(row.face_thumbnail as string)
        : undefined,
    synced: (row.synced as number) === 1,
    syncAttempts: row.sync_attempts as number,
    lastSyncAttempt:
      row.last_sync_attempt != null
        ? (row.last_sync_attempt as number)
        : undefined,
    createdAt: row.created_at as number,
  };
}

// ---------------------------------------------------------------------------
// AttendanceRepository
// ---------------------------------------------------------------------------

export class AttendanceRepository {
  private static instance: AttendanceRepository | null = null;

  private constructor() {}

  static getInstance(): AttendanceRepository {
    if (!AttendanceRepository.instance) {
      AttendanceRepository.instance = new AttendanceRepository();
    }
    return AttendanceRepository.instance;
  }

  // -------------------------------------------------------------------------
  // Write operations
  // -------------------------------------------------------------------------

  /**
   * Persist a new attendance event, returning the generated UUID primary key.
   */
  async recordAttendance(event: AttendanceEventInput): Promise<string> {
    const db = DatabaseManager.getInstance().getDB();
    const id = generateUUID();

    try {
      db.execute(
        `INSERT INTO attendance_events (
          id, employee_id, event_type,
          timestamp_secure, timestamp_system, timestamp_verified,
          gps_latitude, gps_longitude, gps_accuracy,
          liveness_score, liveness_method,
          recognition_score, result, device_id,
          face_thumbnail, synced, sync_attempts
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0);`,
        [
          id,
          event.employeeId,
          event.eventType,
          event.timestampSecure,
          event.timestampSystem,
          event.timestampVerified ? 1 : 0,
          event.gpsLatitude ?? null,
          event.gpsLongitude ?? null,
          event.gpsAccuracy ?? null,
          event.livenessScore,
          event.livenessMethod,
          event.recognitionScore,
          event.result,
          event.deviceId,
          event.faceThumbnail != null ? bytesToBlob(event.faceThumbnail) : null,
        ],
      );

      return id;
    } catch (error) {
      Logger.error('AttendanceRepository', 'recordAttendance failed', error);
      throw error;
    }
  }

  /**
   * Mark an attendance event as successfully synced to the backend.
   */
  async markEventSynced(id: string): Promise<void> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      db.execute(
        `UPDATE attendance_events
         SET synced = 1,
             sync_attempts = sync_attempts + 1,
             last_sync_attempt = (strftime('%s','now') * 1000)
         WHERE id = ?;`,
        [id],
      );
    } catch (error) {
      Logger.error('AttendanceRepository', 'markEventSynced failed', error);
      throw error;
    }
  }

  /**
   * Increment the sync-attempt counter and record the failure timestamp
   * without marking the event as synced.
   */
  async markEventSyncFailed(id: string): Promise<void> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      db.execute(
        `UPDATE attendance_events
         SET sync_attempts = sync_attempts + 1,
             last_sync_attempt = (strftime('%s','now') * 1000)
         WHERE id = ?;`,
        [id],
      );
    } catch (error) {
      Logger.error('AttendanceRepository', 'markEventSyncFailed failed', error);
      throw error;
    }
  }

  /**
   * Hard-delete synced events older than `olderThanMs` milliseconds.
   * Returns the number of rows deleted.
   */
  async purgeOldSyncedEvents(olderThanMs: number): Promise<number> {
    const db = DatabaseManager.getInstance().getDB();
    const cutoff = Date.now() - olderThanMs;

    try {
      const result = db.execute(
        `DELETE FROM attendance_events
         WHERE synced = 1 AND created_at < ?;`,
        [cutoff],
      );

      // op-sqlite exposes rowsAffected on the result object.
      return result.rowsAffected ?? 0;
    } catch (error) {
      Logger.error('AttendanceRepository', 'purgeOldSyncedEvents failed', error);
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Read operations
  // -------------------------------------------------------------------------

  /** Count attendance events on or after `sinceMs` (secure timestamp). */
  async countAttendanceSince(sinceMs: number): Promise<number> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT COUNT(*) AS count FROM attendance_events
         WHERE timestamp_secure >= ?;`,
        [sinceMs],
      );
      const rows = normalizeRows<{ count: number }>(result.rows);
      return Number(rows[0]?.count ?? 0);
    } catch (error) {
      Logger.error('AttendanceRepository', 'countAttendanceSince failed', error);
      return 0;
    }
  }

  /**
   * Return the `limit` most recent attendance events across all employees,
   * ordered newest first.
   */
  async getRecentAttendance(limit: number): Promise<AttendanceEvent[]> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT * FROM attendance_events
         ORDER BY timestamp_secure DESC
         LIMIT ?;`,
        [limit],
      );

      const rows = normalizeRows<Record<string, unknown>>(result.rows);
      return rows.map(rowToAttendanceEvent);
    } catch (error) {
      Logger.error('AttendanceRepository', 'getRecentAttendance failed', error);
      throw error;
    }
  }

  /**
   * Return the `limit` most recent events for a specific employee,
   * ordered newest first.
   */
  async getAttendanceForEmployee(
    employeeId: string,
    limit: number,
  ): Promise<AttendanceEvent[]> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT * FROM attendance_events
         WHERE employee_id = ?
         ORDER BY timestamp_secure DESC
         LIMIT ?;`,
        [employeeId, limit],
      );

      const rows = normalizeRows<Record<string, unknown>>(result.rows);
      return rows.map(rowToAttendanceEvent);
    } catch (error) {
      Logger.error('AttendanceRepository', 'getAttendanceForEmployee failed', error);
      throw error;
    }
  }

  /**
   * Return up to `limit` unsynced events, ordered oldest-first so that the
   * sync service can process them in chronological order.
   */
  async getUnsyncedEvents(limit: number): Promise<AttendanceEvent[]> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT * FROM attendance_events
         WHERE synced = 0
         ORDER BY created_at ASC
         LIMIT ?;`,
        [limit],
      );

      const rows = normalizeRows<Record<string, unknown>>(result.rows);
      return rows.map(rowToAttendanceEvent);
    } catch (error) {
      Logger.error('AttendanceRepository', 'getUnsyncedEvents failed', error);
      throw error;
    }
  }

  /**
   * Return the total number of events that are awaiting sync.
   */
  async getPendingSyncCount(): Promise<number> {
    const db = DatabaseManager.getInstance().getDB();
    try {
      const result = db.execute(
        `SELECT COUNT(*) AS cnt FROM attendance_events WHERE synced = 0;`,
      );

      const rows = normalizeRows<{ cnt: number }>(result.rows);
      if (rows.length === 0) {
        return 0;
      }

      return (rows[0].cnt as number) ?? 0;
    } catch (error) {
      Logger.error('AttendanceRepository', 'getPendingSyncCount failed', error);
      throw error;
    }
  }

  /**
   * Return the number of attendance events recorded since midnight (local time)
   * of the current day.
   *
   * Uses the secure timestamp column so the count is not inflated by clock
   * manipulation.
   */
  async getTodayAttendanceCount(): Promise<number> {
    const db = DatabaseManager.getInstance().getDB();

    // Calculate the Unix-epoch millisecond for 00:00:00 today (local time).
    const now = new Date();
    const midnightMs = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
    ).getTime();

    try {
      const result = db.execute(
        `SELECT COUNT(*) AS cnt
         FROM attendance_events
         WHERE timestamp_secure >= ?;`,
        [midnightMs],
      );

      const rows = normalizeRows<{ cnt: number }>(result.rows);
      if (rows.length === 0) {
        return 0;
      }

      return (rows[0].cnt as number) ?? 0;
    } catch (error) {
      Logger.error('AttendanceRepository', 'getTodayAttendanceCount failed', error);
      throw error;
    }
  }
}

// Convenience singleton export.
export const attendanceRepository = AttendanceRepository.getInstance();
