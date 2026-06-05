/**
 * SecureTimestamp — tamper-resistant time source for NHAI FaceGuard.
 *
 * Problem statement
 * ─────────────────
 * Wall-clock time (Date.now()) can be adjusted by the device owner, which
 * would allow fraudulent backdating or forward-dating of attendance records.
 * This module mitigates that by:
 *
 *  1. Periodically fetching the true current time from a public NTP-over-HTTP
 *     source (worldtimeapi.org, with a fallback to timeapi.io).
 *  2. Storing the NTP result together with the device's *monotonic* uptime
 *     counter (SystemClock.elapsedRealtime / mach_absolute_time) in the
 *     local SQLite database.
 *  3. Computing the "secure" current time as:
 *       trueTime = lastNtpMs + (currentMonotonicMs − lastMonotonicMs)
 *     The monotonic clock cannot be reset by the user, so the offset drifts
 *     only due to normal crystal error (~50 ppm ≈ 4 s / day), which is
 *     acceptable for attendance purposes.
 *  4. Flagging the timestamp as unverified if the last NTP sync was more than
 *     MAX_OFFLINE_TIME_WITHOUT_NTP_MS ago (default: 24 hours).
 *
 * Usage
 * ─────
 *   const st = SecureTimestamp.getInstance();
 *   await st.syncNTP();                          // call on network-available event
 *   const { timestampMs, isVerified } = await st.getSecureTime();
 */

import { CONFIG } from '../constants/config';
import { DatabaseManager } from '../db/DatabaseManager';
import { normalizeRows } from '../db/rows';
import { MonotonicClock } from '../native/MonotonicClock';
import { Logger } from '../utils/Logger';

// ── Constants ────────────────────────────────────────────────────────────────

/** Primary NTP-over-HTTP endpoint (returns JSON with `unixtime` in seconds). */
const NTP_PRIMARY_URL = 'https://worldtimeapi.org/api/timezone/Asia/Kolkata';

/**
 * Fallback NTP-over-HTTP endpoint.
 * Returns JSON with `unixMillis` as milliseconds since epoch.
 */
const NTP_FALLBACK_URL =
  'https://timeapi.io/api/time/current/zone?timeZone=Asia/Kolkata';

/** app_config key for the most recent NTP-synced epoch in milliseconds. */
const CONFIG_KEY_LAST_NTP = 'last_ntp_timestamp';

/** app_config key for the monotonic uptime at the time of the NTP sync. */
const CONFIG_KEY_LAST_MONOTONIC = 'last_monotonic_at_ntp';

// ── Types ────────────────────────────────────────────────────────────────────

/** Shape of a verified timestamp result. */
export interface SecureTimeResult {
  /** Milliseconds since Unix epoch, derived from NTP + monotonic offset. */
  timestampMs: number;
  /**
   * `true` when the last NTP sync occurred within
   * `CONFIG.MAX_OFFLINE_TIME_WITHOUT_NTP_MS`.
   */
  isVerified: boolean;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Write a key/value pair into the app_config table.
 * Uses INSERT OR REPLACE to upsert.
 */
async function setConfigValue(key: string, value: string): Promise<void> {
  const db = DatabaseManager.getInstance().getDB();
  db.execute(
    `INSERT OR REPLACE INTO app_config (key, value, updated_at)
     VALUES (?, ?, ?)`,
    [key, value, Date.now()],
  );
}

/**
 * Read a value from app_config by key. Returns `null` if not found.
 */
async function getConfigValue(key: string): Promise<string | null> {
  const db = DatabaseManager.getInstance().getDB();
  const result = db.execute(
    'SELECT value FROM app_config WHERE key = ? LIMIT 1',
    [key],
  );
  const rows = normalizeRows<{ value: string }>(result.rows);
  if (rows.length === 0) {
    return null;
  }
  return rows[0]?.value ?? null;
}

// ── SecureTimestamp singleton ────────────────────────────────────────────────

class SecureTimestamp {
  private static instance: SecureTimestamp | null = null;

  private constructor() {}

  /** Returns the singleton instance of SecureTimestamp. */
  static getInstance(): SecureTimestamp {
    if (!SecureTimestamp.instance) {
      SecureTimestamp.instance = new SecureTimestamp();
    }
    return SecureTimestamp.instance;
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Synchronise the local time reference against a public NTP-over-HTTP
   * service.
   *
   * On success, writes two values to app_config:
   *   - `last_ntp_timestamp`    — NTP epoch in milliseconds
   *   - `last_monotonic_at_ntp` — device monotonic uptime in milliseconds at
   *                               the moment the NTP response was processed
   *
   * Tries `worldtimeapi.org` first; on any network or parse error falls back
   * to `timeapi.io`. Throws only if both endpoints fail.
   *
   * @throws Error if both NTP endpoints are unreachable or return malformed
   *         responses.
   */
  async syncNTP(): Promise<void> {
    let ntpMs: number | null = null;

    // ── Primary: worldtimeapi.org ───────────────────────────────────────────
    try {
      const response = await fetch(NTP_PRIMARY_URL, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const json = (await response.json()) as { unixtime?: number };
      if (typeof json.unixtime !== 'number') {
        throw new Error('Missing `unixtime` field in worldtimeapi response.');
      }
      // worldtimeapi returns seconds — convert to milliseconds
      ntpMs = Math.floor(json.unixtime * 1000);
    } catch (primaryError) {
      Logger.warn('SecureTimestamp', 'Primary NTP endpoint failed, trying fallback', primaryError);
    }

    // ── Fallback: timeapi.io ────────────────────────────────────────────────
    if (ntpMs === null) {
      try {
        const response = await fetch(NTP_FALLBACK_URL, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const json = (await response.json()) as { milliseconds?: number; unixTime?: number };
        // timeapi.io returns a `milliseconds` field (fractional seconds within
        // the current second); the epoch is in `unixTime` (seconds).
        // Compute: unixTime * 1000 + milliseconds (fractional ms).
        if (typeof json.unixTime === 'number') {
          const msField =
            typeof json.milliseconds === 'number' ? json.milliseconds : 0;
          ntpMs = Math.floor(json.unixTime * 1000 + msField);
        } else {
          throw new Error(
            'Missing `unixTime` field in timeapi.io response.',
          );
        }
      } catch (fallbackError) {
        throw new Error(
          `[SecureTimestamp] Both NTP endpoints failed. Last error: ${String(fallbackError)}`,
        );
      }
    }

    // ── Capture monotonic reference ─────────────────────────────────────────
    const monotonicMs = await this.getMonotonicMsAsync();

    // ── Persist to database ─────────────────────────────────────────────────
    await setConfigValue(CONFIG_KEY_LAST_NTP, String(ntpMs));
    await setConfigValue(CONFIG_KEY_LAST_MONOTONIC, String(monotonicMs));

    Logger.info('SecureTimestamp', `NTP sync successful. ntpMs=${ntpMs}, monotonicMs=${monotonicMs}`);
  }

  /**
   * Compute the current secure time using the stored NTP anchor and the
   * device monotonic clock.
   *
   * Algorithm:
   *   trueTimeMs = lastNtpMs + (currentMonotonicMs − lastMonotonicMs)
   *
   * @returns `{ timestampMs, isVerified }` where `isVerified` is `true` when
   *          the last NTP sync occurred within
   *          `CONFIG.MAX_OFFLINE_TIME_WITHOUT_NTP_MS`.
   */
  async getSecureTime(): Promise<SecureTimeResult> {
    const [lastNtpRaw, lastMonotonicRaw] = await Promise.all([
      getConfigValue(CONFIG_KEY_LAST_NTP),
      getConfigValue(CONFIG_KEY_LAST_MONOTONIC),
    ]);

    const lastNtpMs = lastNtpRaw !== null ? Number(lastNtpRaw) : 0;
    const lastMonotonicMs =
      lastMonotonicRaw !== null ? Number(lastMonotonicRaw) : 0;

    if (lastNtpMs === 0 || lastMonotonicMs === 0) {
      // No NTP sync has ever been performed — fall back to system time and
      // mark as unverified.
      return {
        timestampMs: Date.now(),
        isVerified: false,
      };
    }

    const currentMonotonicMs = await this.getMonotonicMsAsync();

    // Compute elapsed time since the NTP anchor was captured
    const elapsedSinceNtpMs = currentMonotonicMs - lastMonotonicMs;
    const trueTimeMs = lastNtpMs + elapsedSinceNtpMs;

    // Compute how long ago the NTP sync happened using real elapsed time
    const timeSinceLastSyncMs = elapsedSinceNtpMs;
    const isVerified =
      timeSinceLastSyncMs < CONFIG.MAX_OFFLINE_TIME_WITHOUT_NTP_MS;

    return {
      timestampMs: trueTimeMs,
      isVerified,
    };
  }

  /**
   * Asynchronously retrieve the device's monotonic uptime in milliseconds.
   *
   * Uses the native MonotonicClockModule (SystemClock.elapsedRealtime on
   * Android, mach_absolute_time on iOS). Falls back to `Date.now()` if the
   * native module is not linked.
   *
   * @returns Promise resolving to monotonic uptime in milliseconds.
   */
  async getMonotonicMsAsync(): Promise<number> {
    return MonotonicClock.getElapsedRealtime();
  }
}

// ── Export ───────────────────────────────────────────────────────────────────

export default SecureTimestamp;
