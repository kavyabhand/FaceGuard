/**
 * DatabaseManager — SQLCipher-encrypted op-sqlite singleton for NHAI FaceGuard.
 *
 * Lifecycle:
 *  1. On first call to initialize(), delegate to KeyManager.ensureKey() to
 *     retrieve (or generate) a 32-byte hex key stored in the OS secure enclave
 *     under service 'nhai_faceguard_db_key'.
 *  2. Open (or create) 'faceguard_secure.db' via @op-engineering/op-sqlite.
 *  3. Run PRAGMA key as the VERY FIRST statement to unlock the encrypted file.
 *  4. Enable WAL journal mode and foreign-key enforcement.
 *  5. Create all four application tables if they don't already exist.
 */

import { open, isSQLCipher, type DB } from '@op-engineering/op-sqlite';
import RNFS from 'react-native-fs';
import KeyManager from '../security/KeyManager';
import { CONFIG } from '../constants/config';
import { Logger } from '../utils/Logger';
import { bumpDeviceResetEpoch } from '../utils/deviceResetEpoch';
import { normalizeRows } from './rows';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DB_NAME = CONFIG.DB_NAME;

// ---------------------------------------------------------------------------
// DDL statements
// ---------------------------------------------------------------------------

const DDL_EMPLOYEES = `
CREATE TABLE IF NOT EXISTS employees (
  id                   TEXT    PRIMARY KEY,
  nhai_id              TEXT    UNIQUE NOT NULL,
  name                 TEXT    NOT NULL,
  role                 TEXT    NOT NULL,
  embedding            BLOB    NOT NULL,
  face_thumbnail       BLOB,
  enrolled_at          INTEGER NOT NULL,
  enrolled_by_device   TEXT    NOT NULL,
  enrollment_signature TEXT    NOT NULL,
  is_active            INTEGER NOT NULL DEFAULT 1,
  synced               INTEGER NOT NULL DEFAULT 0,
  created_at           INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
);
`;

const DDL_EMPLOYEES_IDX_NHAI_ID = `
CREATE INDEX IF NOT EXISTS idx_employees_nhai_id ON employees(nhai_id);
`;

const DDL_EMPLOYEES_IDX_ACTIVE = `
CREATE INDEX IF NOT EXISTS idx_employees_active ON employees(is_active);
`;

const DDL_ATTENDANCE_EVENTS = `
CREATE TABLE IF NOT EXISTS attendance_events (
  id                   TEXT    PRIMARY KEY,
  employee_id          TEXT    NOT NULL REFERENCES employees(id),
  event_type           TEXT    NOT NULL DEFAULT 'check_in',
  timestamp_secure     INTEGER NOT NULL,
  timestamp_system     INTEGER NOT NULL,
  timestamp_verified   INTEGER NOT NULL DEFAULT 0,
  gps_latitude         REAL,
  gps_longitude        REAL,
  gps_accuracy         REAL,
  liveness_score       REAL    NOT NULL,
  liveness_method      TEXT    NOT NULL,
  recognition_score    REAL    NOT NULL,
  result               TEXT    NOT NULL,
  device_id            TEXT    NOT NULL,
  face_thumbnail       BLOB,
  synced               INTEGER NOT NULL DEFAULT 0,
  sync_attempts        INTEGER NOT NULL DEFAULT 0,
  last_sync_attempt    INTEGER,
  created_at           INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
);
`;

const DDL_ATTENDANCE_IDX_EMPLOYEE = `
CREATE INDEX IF NOT EXISTS idx_attendance_employee ON attendance_events(employee_id);
`;

const DDL_ATTENDANCE_IDX_SYNCED = `
CREATE INDEX IF NOT EXISTS idx_attendance_synced ON attendance_events(synced);
`;

const DDL_ATTENDANCE_IDX_TIMESTAMP = `
CREATE INDEX IF NOT EXISTS idx_attendance_timestamp ON attendance_events(timestamp_secure);
`;

const DDL_APP_CONFIG = `
CREATE TABLE IF NOT EXISTS app_config (
  key        TEXT    PRIMARY KEY,
  value      TEXT    NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
);
`;

const DDL_APP_CONFIG_SEED = `
INSERT OR IGNORE INTO app_config(key, value) VALUES
  ('device_id',              ''),
  ('last_ntp_timestamp',     '0'),
  ('last_monotonic_at_ntp',  '0'),
  ('model_version',          '1.0.0'),
  ('enrollment_count',       '0'),
  ('total_attendance_count', '0');
`;

const DDL_SYNC_LOG = `
CREATE TABLE IF NOT EXISTS sync_log (
  id            TEXT    PRIMARY KEY,
  batch_id      TEXT,
  synced_at     INTEGER,
  record_count  INTEGER,
  status        TEXT,
  error_message TEXT,
  created_at    INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
);
`;

// ---------------------------------------------------------------------------
// DatabaseManager singleton
// ---------------------------------------------------------------------------

export class DatabaseManager {
  private static instance: DatabaseManager | null = null;

  private db: DB | null = null;
  private initialized = false;

  // Private constructor enforces singleton pattern.
  private constructor() {}

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /** Return the singleton instance, creating it if necessary. */
  static getInstance(): DatabaseManager {
    if (!DatabaseManager.instance) {
      DatabaseManager.instance = new DatabaseManager();
    }
    return DatabaseManager.instance;
  }

  /**
   * Open the encrypted database and create all tables.
   * Safe to call multiple times — subsequent calls are no-ops.
   */
  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    try {
      if (!isSQLCipher()) {
        throw new Error(
          'SQLCipher support is not enabled in the native SQLite build. Refusing to open biometric storage.',
        );
      }

      // 1. Obtain encryption key from secure storage via the central KeyManager.
      //    ensureKey() is idempotent: it generates and persists the key on first
      //    launch, then returns the cached value on subsequent calls.
      const keyManager = KeyManager.getInstance();
      await keyManager.ensureKey();
      const encryptionKey = await keyManager.getDatabaseKey();

      // 2. Open the database file (SQLCipher requires the key to be applied
      //    before any other statement, so we pass it via the encryptionKey
      //    option supported by op-sqlite's SQLCipher build).
      this.db = open({
        name: DB_NAME,
        encryptionKey,
      });

      // 3. Apply the SQLCipher key explicitly as the very first PRAGMA so the
      //    file is unlocked even on builds that don't plumb encryptionKey
      //    through the native open() call.
      this.db.execute(`PRAGMA key = '${encryptionKey}';`);

      // 4. Performance and integrity settings.
      this.db.execute('PRAGMA cipher_compatibility = 4;');
      this.db.execute('PRAGMA journal_mode = WAL;');
      this.db.execute('PRAGMA foreign_keys = ON;');

      // 5. Schema creation.
      await this.runMigrations();

      this.initialized = true;
      Logger.info('DatabaseManager', 'Database initialized successfully.');
    } catch (error) {
      Logger.error('DatabaseManager', 'Initialization failed', error);
      throw error;
    }
  }

  /**
   * Return the open DB handle.
   * Throws if initialize() has not been called yet.
   */
  getDB(): DB {
    if (!this.db || !this.initialized) {
      throw new Error(
        '[DatabaseManager] Database is not initialized. ' +
          'Call initialize() before accessing the database.',
      );
    }
    return this.db;
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  /**
   * Create all tables and indexes; seed static config rows.
   * All statements are idempotent (CREATE … IF NOT EXISTS / INSERT OR IGNORE).
   */
  private async runMigrations(): Promise<void> {
    if (!this.db) {
      throw new Error('[DatabaseManager] DB handle is null during migrations.');
    }

    const statements: string[] = [
      // employees
      DDL_EMPLOYEES,
      DDL_EMPLOYEES_IDX_NHAI_ID,
      DDL_EMPLOYEES_IDX_ACTIVE,
      // attendance_events
      DDL_ATTENDANCE_EVENTS,
      DDL_ATTENDANCE_IDX_EMPLOYEE,
      DDL_ATTENDANCE_IDX_SYNCED,
      DDL_ATTENDANCE_IDX_TIMESTAMP,
      // app_config
      DDL_APP_CONFIG,
      DDL_APP_CONFIG_SEED,
      // sync_log
      DDL_SYNC_LOG,
    ];

    for (const sql of statements) {
      this.db.execute(sql.trim());
    }

    Logger.info('DatabaseManager', 'Migrations applied.');
  }

  /**
   * Close the database connection and reset the singleton so that
   * initialize() can be called again (useful for testing or factory reset).
   */
  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.initialized = false;
    DatabaseManager.instance = null;
    Logger.info('DatabaseManager', 'Database connection closed.');
  }

  /**
   * Permanently erase employees, attendance, and sync logs.
   * Preserves device_id and SQLCipher key. Deletes the DB file and recreates schema.
   */
  async factoryReset(): Promise<void> {
    let deviceId = '';
    if (this.db && this.initialized) {
      try {
        const result = this.db.execute(
          `SELECT value FROM app_config WHERE key = 'device_id' LIMIT 1;`,
        );
        const rows = normalizeRows<{ value: string }>(result.rows);
        deviceId = rows[0]?.value ?? '';
      } catch (err) {
        Logger.warn('DatabaseManager', 'Could not read device_id before reset', err);
      }

      try {
        this.db.execute('DELETE FROM attendance_events;');
        this.db.execute('DELETE FROM employees;');
        this.db.execute('DELETE FROM sync_log;');
        this.db.execute(
          `UPDATE app_config SET value = '0', updated_at = ? WHERE key IN (
            'enrollment_count', 'total_attendance_count', 'last_sync_timestamp'
          );`,
          [Date.now()],
        );
      } catch (err) {
        Logger.warn('DatabaseManager', 'SQL wipe before file delete failed', err);
      }
    }

    await this.close();
    await this.deleteDatabaseFiles();

    await DatabaseManager.getInstance().initialize();
    const db = DatabaseManager.getInstance().getDB();

    if (deviceId) {
      db.execute(
        `UPDATE app_config SET value = ?, updated_at = ? WHERE key = 'device_id';`,
        [deviceId, Date.now()],
      );
      Logger.info('DatabaseManager', `Factory reset complete — device_id preserved.`);
    } else {
      Logger.info('DatabaseManager', 'Factory reset complete — fresh app_config.');
    }

    bumpDeviceResetEpoch();
  }

  /** Remove SQLCipher database and WAL sidecar files from app storage. */
  private async deleteDatabaseFiles(): Promise<void> {
    const baseNames = [DB_NAME, `${DB_NAME}-wal`, `${DB_NAME}-shm`];
    const roots = [
      RNFS.DocumentDirectoryPath,
      RNFS.LibraryDirectoryPath,
    ];

    for (const root of roots) {
      for (const name of baseNames) {
        const path = `${root}/${name}`;
        try {
          if (await RNFS.exists(path)) {
            await RNFS.unlink(path);
            Logger.debug('DatabaseManager', `Deleted ${path}`);
          }
        } catch (err) {
          Logger.warn('DatabaseManager', `Could not delete ${path}`, err);
        }
      }
    }
  }
}

// Convenience export — callers can use `dbManager` directly.
export const dbManager = DatabaseManager.getInstance();
