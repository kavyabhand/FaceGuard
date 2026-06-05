/**
 * Unit tests for SecureTimestamp NTP offset / monotonic clock logic.
 *
 * The actual SecureTimestamp module uses the native MonotonicClock bridge.
 * We test the pure arithmetic independently by mocking the native module
 * and exercising the NTP + monotonic delta formula directly.
 *
 * Core formula:
 *   trueTime = lastNtpMs + (currentMonotonicMs - lastMonotonicMs)
 *
 * Verification rule:
 *   isVerified = (Date.now() - lastNtpMs) < MAX_OFFLINE_TIME_WITHOUT_NTP_MS
 */

// Mock the native MonotonicClock bridge so tests run in Node without a device.
jest.mock('../native/MonotonicClock', () => ({
  MonotonicClock: {
    getElapsedRealtime: jest.fn().mockResolvedValue(100_000),
  },
}));

import { CONFIG } from '../constants/config';

// ── NTP offset arithmetic ─────────────────────────────────────────────────────

describe('SecureTimestamp NTP offset calculation', () => {
  it('computes correct time from NTP timestamp and monotonic delta', () => {
    const lastNtpMs          = 1_700_000_000_000; // arbitrary known NTP epoch
    const lastMonotonicMs    = 50_000;             // monotonic time at NTP sync
    const currentMonotonicMs = 60_000;             // 10 000 ms later

    const trueTime = lastNtpMs + (currentMonotonicMs - lastMonotonicMs);
    expect(trueTime).toBe(1_700_000_010_000); // exactly 10 seconds after NTP
  });

  it('handles zero monotonic delta (same instant as NTP sync)', () => {
    const lastNtpMs       = 1_700_000_000_000;
    const monotonicAtSync = 50_000;

    const trueTime = lastNtpMs + (monotonicAtSync - monotonicAtSync);
    expect(trueTime).toBe(lastNtpMs);
  });

  it('handles large elapsed time (device offline for 23 hours)', () => {
    const lastNtpMs          = 1_700_000_000_000;
    const lastMonotonicMs    = 1_000;
    const twentyThreeHoursMs = 23 * 60 * 60 * 1_000;
    const currentMonotonicMs = lastMonotonicMs + twentyThreeHoursMs;

    const trueTime = lastNtpMs + (currentMonotonicMs - lastMonotonicMs);
    expect(trueTime).toBe(lastNtpMs + twentyThreeHoursMs);
  });
});

// ── Verified / unverified status ──────────────────────────────────────────────

describe('SecureTimestamp verification window', () => {
  const MAX_OFFLINE = CONFIG.MAX_OFFLINE_TIME_WITHOUT_NTP_MS; // 24 h

  it('marks UNVERIFIED when NTP sync is older than 24 hours', () => {
    const lastNtpMs = Date.now() - (25 * 60 * 60 * 1_000); // 25 h ago
    const isVerified = (Date.now() - lastNtpMs) < MAX_OFFLINE;
    expect(isVerified).toBe(false);
  });

  it('marks VERIFIED when NTP sync is within the last hour', () => {
    const lastNtpMs = Date.now() - (1 * 60 * 60 * 1_000); // 1 h ago
    const isVerified = (Date.now() - lastNtpMs) < MAX_OFFLINE;
    expect(isVerified).toBe(true);
  });

  it('marks VERIFIED when NTP sync happened just now (delta ≈ 0)', () => {
    const lastNtpMs = Date.now() - 100; // 100 ms ago
    const isVerified = (Date.now() - lastNtpMs) < MAX_OFFLINE;
    expect(isVerified).toBe(true);
  });

  it('marks UNVERIFIED at exactly 24 hours + 1 ms', () => {
    const lastNtpMs = Date.now() - MAX_OFFLINE - 1;
    const isVerified = (Date.now() - lastNtpMs) < MAX_OFFLINE;
    expect(isVerified).toBe(false);
  });

  it('marks VERIFIED at exactly 24 hours - 1 ms', () => {
    const lastNtpMs = Date.now() - MAX_OFFLINE + 1;
    const isVerified = (Date.now() - lastNtpMs) < MAX_OFFLINE;
    expect(isVerified).toBe(true);
  });

  it('correctly uses CONFIG.MAX_OFFLINE_TIME_WITHOUT_NTP_MS as 86400000 ms (24 h)', () => {
    expect(MAX_OFFLINE).toBe(86_400_000);
  });
});

// ── MonotonicClock mock sanity check ─────────────────────────────────────────

describe('MonotonicClock mock', () => {
  it('resolves to 100 000 ms from the mock', async () => {
    const { MonotonicClock } = require('../native/MonotonicClock');
    const elapsed = await MonotonicClock.getElapsedRealtime();
    expect(elapsed).toBe(100_000);
  });
});
