/**
 * AttendanceLogScreen — Scrollable list of the last 100 attendance events.
 *
 * Features:
 *  - Filter tabs: All | Today | Pending Sync
 *  - Tap-to-expand rows showing scores, GPS, liveness method
 *  - Pull to refresh
 *  - Export button (JSON share sheet)
 *  - Empty state illustration
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  RefreshControl,
  Alert,
  StatusBar,
  Share,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { StackNavigationProp } from '@react-navigation/stack';
import { AttendanceRepository } from '../db/AttendanceRepository';
import type { AttendanceEvent } from '../db/AttendanceRepository';
import { Logger } from '../utils/Logger';
import type { RootStackParamList } from './HomeScreen';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type LogNavProp = StackNavigationProp<RootStackParamList, 'AttendanceLog'>;

type FilterTab = 'all' | 'today' | 'pending';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatTimestamp(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
  });
}

function resultIcon(result: AttendanceEvent['result']): string {
  switch (result) {
    case 'success':        return '✓';
    case 'spoof_rejected': return '⚠';
    case 'no_match':       return '✗';
    case 'quality_fail':   return '⚠';
    default:               return '?';
  }
}

function resultIconColor(result: AttendanceEvent['result']): string {
  switch (result) {
    case 'success':        return '#22C55E';
    case 'spoof_rejected': return '#EF4444';
    case 'no_match':       return '#EF4444';
    case 'quality_fail':   return '#F97316';
    default:               return '#9CA3AF';
  }
}

function isTodayMs(ms: number): boolean {
  const now = new Date();
  const d = new Date(ms);
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

function gpsString(event: AttendanceEvent): string {
  if (event.gpsLatitude != null && event.gpsLongitude != null) {
    return `${event.gpsLatitude.toFixed(5)}, ${event.gpsLongitude.toFixed(5)}`;
  }
  return 'Not available';
}

// ---------------------------------------------------------------------------
// DetailRow sub-component
// ---------------------------------------------------------------------------

function DetailRow({
  label,
  value,
  mono = false,
  valueColor,
}: {
  label: string;
  value: string;
  mono?: boolean;
  valueColor?: string;
}): React.JSX.Element {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text
        style={[
          styles.detailValue,
          mono ? styles.detailValueMono : undefined,
          valueColor ? { color: valueColor } : undefined,
        ]}
        numberOfLines={2}
      >
        {value}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// AttendanceRow sub-component
// ---------------------------------------------------------------------------

interface RowProps {
  event: AttendanceEvent;
  expanded: boolean;
  onToggle: (id: string) => void;
}

function AttendanceRow({ event, expanded, onToggle }: RowProps): React.JSX.Element {
  const iconChar = resultIcon(event.result);
  const iconColor = resultIconColor(event.result);
  const syncColor = event.synced ? '#22C55E' : '#F59E0B';
  const livenessScorePct = `${Math.round(event.livenessScore * 100)}%`;
  const recognitionScorePct = `${Math.round(event.recognitionScore * 100)}%`;

  return (
    <TouchableOpacity
      style={styles.row}
      onPress={() => onToggle(event.id)}
      activeOpacity={0.75}
    >
      {/* Summary row */}
      <View style={styles.rowSummary}>
        <View style={[styles.resultIconBox, { backgroundColor: iconColor + '22' }]}>
          <Text style={[styles.resultIconText, { color: iconColor }]}>{iconChar}</Text>
        </View>

        <View style={styles.rowMeta}>
          <Text style={styles.rowEmployee} numberOfLines={1}>
            {event.employeeId}
          </Text>
          <Text style={styles.rowTime}>
            {formatDate(event.timestampSecure)}  {formatTime(event.timestampSecure)}
          </Text>
        </View>

        <View style={styles.rowRight}>
          <View style={[styles.syncDot, { backgroundColor: syncColor }]} />
          <Text style={styles.chevron}>{expanded ? '▲' : '▼'}</Text>
        </View>
      </View>

      {/* Expanded detail panel */}
      {expanded && (
        <View style={styles.expandedPanel}>
          <View style={styles.expandDivider} />
          <DetailRow label="Event ID" value={event.id.substring(0, 18) + '…'} mono />
          <DetailRow label="Event Type" value={event.eventType} />
          <DetailRow label="Result" value={event.result} valueColor={iconColor} />
          <DetailRow
            label="Liveness Score"
            value={livenessScorePct}
            valueColor={event.livenessScore >= 0.85 ? '#22C55E' : '#EF4444'}
          />
          <DetailRow label="Liveness Method" value={event.livenessMethod} />
          <DetailRow
            label="Recognition Score"
            value={recognitionScorePct}
            valueColor={event.recognitionScore >= 0.65 ? '#22C55E' : '#EF4444'}
          />
          <DetailRow label="GPS Coordinates" value={gpsString(event)} />
          <DetailRow label="Device ID" value={event.deviceId.substring(0, 14) + '…'} mono />
          <DetailRow label="Timestamp (Secure)" value={formatTimestamp(event.timestampSecure)} />
          <DetailRow label="NTP Verified" value={event.timestampVerified ? 'Yes' : 'No'} />
          <DetailRow
            label="Sync Status"
            value={
              event.synced
                ? `Synced (${event.syncAttempts} attempt${event.syncAttempts !== 1 ? 's' : ''})`
                : `Pending (${event.syncAttempts} attempt${event.syncAttempts !== 1 ? 's' : ''})`
            }
            valueColor={event.synced ? '#22C55E' : '#F59E0B'}
          />
        </View>
      )}
    </TouchableOpacity>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

const RECORD_LIMIT = 100;

export function AttendanceLogScreen(): React.JSX.Element {
  const navigation = useNavigation<LogNavProp>();

  const [allEvents, setAllEvents] = useState<AttendanceEvent[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [activeFilter, setActiveFilter] = useState<FilterTab>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // ---- Data loading -------------------------------------------------------

  const loadEvents = useCallback(async () => {
    try {
      const repo = AttendanceRepository.getInstance();
      const events = await repo.getRecentAttendance(RECORD_LIMIT);
      setAllEvents(events);
    } catch (err) {
      Logger.error('AttendanceLogScreen', 'loadEvents failed', err);
      Alert.alert('Load Error', 'Could not load attendance records.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    loadEvents();
  }, [loadEvents]);

  // ---- Filtering ----------------------------------------------------------

  const filteredEvents = useMemo<AttendanceEvent[]>(() => {
    switch (activeFilter) {
      case 'today':
        return allEvents.filter(e => isTodayMs(e.timestampSecure));
      case 'pending':
        return allEvents.filter(e => !e.synced);
      default:
        return allEvents;
    }
  }, [allEvents, activeFilter]);

  // ---- Row toggle ---------------------------------------------------------

  const handleToggle = useCallback((id: string) => {
    setExpandedId(prev => (prev === id ? null : id));
  }, []);

  // ---- Export -------------------------------------------------------------

  const handleExport = useCallback(async () => {
    if (filteredEvents.length === 0) {
      Alert.alert('Nothing to Export', 'No records match the current filter.');
      return;
    }

    const exportData = filteredEvents.map(e => ({
      id: e.id,
      employeeId: e.employeeId,
      eventType: e.eventType,
      result: e.result,
      timestampSecure: e.timestampSecure,
      timestampVerified: e.timestampVerified,
      livenessScore: e.livenessScore,
      livenessMethod: e.livenessMethod,
      recognitionScore: e.recognitionScore,
      gpsLatitude: e.gpsLatitude ?? null,
      gpsLongitude: e.gpsLongitude ?? null,
      gpsAccuracy: e.gpsAccuracy ?? null,
      deviceId: e.deviceId,
      synced: e.synced,
      syncAttempts: e.syncAttempts,
    }));

    const jsonStr = JSON.stringify(exportData, null, 2);

    try {
      await Share.share({
        message: jsonStr,
        title: 'NHAI FaceGuard Attendance Export',
      });
    } catch (shareErr) {
      // Fallback to alert if Share sheet is unavailable (e.g., iOS simulator).
      const preview =
        jsonStr.length > 800
          ? jsonStr.substring(0, 800) + '\n\n… (truncated)'
          : jsonStr;
      Alert.alert(
        `Export (${filteredEvents.length} records)`,
        preview,
        [{ text: 'Close' }],
      );
    }
  }, [filteredEvents]);

  // ---- Counts for tab labels ----------------------------------------------

  const todayCount = allEvents.filter(e => isTodayMs(e.timestampSecure)).length;
  const pendingCount = allEvents.filter(e => !e.synced).length;

  // ---- Empty state --------------------------------------------------------

  function EmptyState(): React.JSX.Element {
    let msg = 'No attendance records exist yet.';
    if (activeFilter === 'today') {
      msg = 'No attendance has been marked today.';
    } else if (activeFilter === 'pending') {
      msg = 'All records are synced to the server.';
    }
    return (
      <View style={styles.emptyState}>
        <Text style={styles.emptyIcon}>📋</Text>
        <Text style={styles.emptyTitle}>No Records Found</Text>
        <Text style={styles.emptySubtitle}>{msg}</Text>
      </View>
    );
  }

  // ---- Render -------------------------------------------------------------

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" backgroundColor="#FFFFFF" />

      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.headerBack}>
          <Text style={styles.headerBackText}>{'< Back'}</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Attendance Log</Text>
        <TouchableOpacity style={styles.exportBtn} onPress={handleExport}>
          <Text style={styles.exportBtnText}>Export</Text>
        </TouchableOpacity>
      </View>

      {/* Filter tabs */}
      <View style={styles.tabBar}>
        {(
          [
            { key: 'all' as FilterTab,     label: `All (${allEvents.length})` },
            { key: 'today' as FilterTab,   label: `Today (${todayCount})` },
            { key: 'pending' as FilterTab, label: `Pending (${pendingCount})` },
          ]
        ).map(tab => (
          <TouchableOpacity
            key={tab.key}
            style={[styles.tab, activeFilter === tab.key && styles.tabActive]}
            onPress={() => {
              setActiveFilter(tab.key);
              setExpandedId(null);
            }}
          >
            <Text style={[styles.tabText, activeFilter === tab.key && styles.tabTextActive]}>
              {tab.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* List */}
      {loading ? (
        <View style={styles.loadingWrap}>
          <Text style={styles.loadingText}>Loading records…</Text>
        </View>
      ) : (
        <FlatList
          data={filteredEvents}
          keyExtractor={item => item.id}
          renderItem={({ item }) => (
            <AttendanceRow
              event={item}
              expanded={expandedId === item.id}
              onToggle={handleToggle}
            />
          )}
          contentContainerStyle={[
            styles.listContent,
            filteredEvents.length === 0 && styles.listContentEmpty,
          ]}
          ListEmptyComponent={<EmptyState />}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              colors={[NHAI_ORANGE]}
              tintColor={NHAI_ORANGE}
            />
          }
          ItemSeparatorComponent={() => <View style={styles.separator} />}
        />
      )}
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
    backgroundColor: '#F5F5F5',
  },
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
    flex: 1,
    fontSize: 18,
    fontWeight: '800',
    color: '#111827',
  },
  exportBtn: {
    backgroundColor: NHAI_ORANGE,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
  },
  exportBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 13,
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  tab: {
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
    borderBottomWidth: 2.5,
    borderBottomColor: 'transparent',
  },
  tabActive: {
    borderBottomColor: NHAI_ORANGE,
  },
  tabText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#6B7280',
  },
  tabTextActive: {
    color: NHAI_ORANGE,
  },
  listContent: {
    padding: 12,
    paddingBottom: 32,
  },
  listContentEmpty: {
    flex: 1,
  },
  separator: {
    height: 8,
  },
  loadingWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: {
    color: '#6B7280',
    fontSize: 15,
  },
  row: {
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    overflow: 'hidden',
    elevation: 1,
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
  },
  rowSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    gap: 12,
  },
  resultIconBox: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resultIconText: {
    fontSize: 17,
    fontWeight: '800',
  },
  rowMeta: {
    flex: 1,
  },
  rowEmployee: {
    fontSize: 14,
    fontWeight: '700',
    color: '#111827',
    marginBottom: 3,
  },
  rowTime: {
    fontSize: 12,
    color: '#6B7280',
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  syncDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  chevron: {
    color: '#9CA3AF',
    fontSize: 10,
    fontWeight: '700',
  },
  expandedPanel: {
    paddingHorizontal: 14,
    paddingBottom: 14,
  },
  expandDivider: {
    height: 1,
    backgroundColor: '#F3F4F6',
    marginBottom: 10,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 5,
    borderBottomWidth: 1,
    borderBottomColor: '#F9FAFB',
  },
  detailLabel: {
    fontSize: 12,
    color: '#6B7280',
    fontWeight: '500',
    flex: 1,
  },
  detailValue: {
    fontSize: 12,
    color: '#111827',
    fontWeight: '600',
    flex: 1.5,
    textAlign: 'right',
  },
  detailValueMono: {
    fontFamily: 'monospace',
    fontSize: 11,
  },
  emptyState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 40,
  },
  emptyIcon: {
    fontSize: 52,
    marginBottom: 16,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#374151',
    marginBottom: 8,
    textAlign: 'center',
  },
  emptySubtitle: {
    fontSize: 14,
    color: '#9CA3AF',
    textAlign: 'center',
    lineHeight: 21,
  },
});

export default AttendanceLogScreen;
