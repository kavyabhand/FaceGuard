/**
 * SyncStatusBadge — compact badge showing the number of attendance events
 * that have not yet been uploaded to the NHAI backend.
 *
 * Color scale:
 *   0 records  → green  (#00C853) — fully synced
 *   1–50       → orange (#FF6B00) — pending, not urgent
 *   > 50       → red    (#D50000) — backlog is growing, attention required
 *
 * The count is refreshed every 30 seconds via setInterval.
 * Tapping the badge navigates to the SettingsScreen where the user can
 * trigger a manual sync.
 */

import React, { useEffect, useState, useCallback } from 'react';
import { TouchableOpacity, Text, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { StackNavigationProp } from '@react-navigation/stack';
import { AttendanceRepository } from '../db/AttendanceRepository';
import type { RootStackParamList } from '../screens/HomeScreen';

// ── Types ─────────────────────────────────────────────────────────────────────

type NavProp = StackNavigationProp<RootStackParamList, 'Settings'>;

// ── Constants ─────────────────────────────────────────────────────────────────

const REFRESH_INTERVAL_MS = 30_000;

function badgeColor(count: number): string {
  if (count === 0) return '#00C853';
  if (count <= 50)  return '#FF6B00';
  return '#D50000';
}

// ── Component ─────────────────────────────────────────────────────────────────

export function SyncStatusBadge(): React.ReactElement {
  const navigation = useNavigation<NavProp>();
  const [pendingCount, setPendingCount] = useState<number>(0);

  const refresh = useCallback(async () => {
    try {
      const count = await AttendanceRepository.getInstance().getPendingSyncCount();
      setPendingCount(count);
    } catch {
      // Silently ignore — badge is non-critical UI.
    }
  }, []);

  useEffect(() => {
    // Fetch immediately on mount.
    refresh();

    // Then refresh every 30 s.
    const timer = setInterval(refresh, REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const color = badgeColor(pendingCount);

  return (
    <TouchableOpacity
      style={[styles.badge, { backgroundColor: color }]}
      onPress={() => navigation.navigate('Settings')}
      accessibilityRole="button"
      accessibilityLabel={`${pendingCount} records pending sync. Tap to open Settings.`}>
      <Text style={styles.count}>{pendingCount > 99 ? '99+' : String(pendingCount)}</Text>
      <Text style={styles.label}>Pending</Text>
    </TouchableOpacity>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 12,
    gap: 5,
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.2,
    shadowRadius: 2,
  },
  count: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  label: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
});
