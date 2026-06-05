/**
 * SettingsScreen — Device configuration, sync endpoint, storage info, and
 * factory-reset for NHAI FaceGuard.
 */

import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  SafeAreaView,
  Alert,
  StatusBar,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import { useNavigation } from '@react-navigation/native';
import type { StackNavigationProp } from '@react-navigation/stack';
import * as Keychain from 'react-native-keychain';
import { ModelManager } from '../ml/ModelManager';
import { SyncManager } from '../sync/SyncManager';
import { DatabaseManager } from '../db/DatabaseManager';
import { EmployeeRepository } from '../db/EmployeeRepository';
import { AttendanceRepository } from '../db/AttendanceRepository';
import { Logger } from '../utils/Logger';
import type { RootStackParamList } from './HomeScreen';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type SettingsNavProp = StackNavigationProp<RootStackParamList, 'Settings'>;

interface SettingsState {
  deviceId: string;
  modelLoaded: boolean;
  delegate: string;
  isPlaceholderModel: boolean;
  enrolledCount: number;
  pendingAttendanceCount: number;
  lastSyncTime: number | null;
  loading: boolean;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SYNC_KEYCHAIN_SERVICE = 'nhai_faceguard_sync';
const CONFIRM_PHRASE = 'CONFIRM';
const APP_VERSION = '1.0.0';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatSyncTime(ts: number | null): string {
  if (!ts) { return 'Never'; }
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) { return 'Just now'; }
  if (mins < 60) { return `${mins}m ago`; }
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) { return `${hrs}h ago`; }
  return new Date(ts).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// ---------------------------------------------------------------------------
// Section header
// ---------------------------------------------------------------------------

function SectionHeader({ title }: { title: string }): React.JSX.Element {
  return <Text style={styles.sectionHeader}>{title}</Text>;
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function SettingsScreen(): React.JSX.Element {
  const navigation = useNavigation<SettingsNavProp>();

  const [settingsState, setSettingsState] = useState<SettingsState>({
    deviceId: '',
    modelLoaded: false,
    delegate: 'none',
    isPlaceholderModel: false,
    enrolledCount: 0,
    pendingAttendanceCount: 0,
    lastSyncTime: null,
    loading: true,
  });

  const [syncEndpoint, setSyncEndpoint] = useState('');
  const [syncToken, setSyncToken] = useState('');
  const [syncTokenVisible, setSyncTokenVisible] = useState(false);
  const [syncSaving, setSyncSaving] = useState(false);
  const [syncSaved, setSyncSaved] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [clearConfirmText, setClearConfirmText] = useState('');

  // ---- Data loading -------------------------------------------------------

  const loadSettings = useCallback(async () => {
    try {
      const dbManager = DatabaseManager.getInstance();
      await dbManager.initialize();
      const db = dbManager.getDB();

      let deviceId = '';
      let lastSyncTime: number | null = null;

      try {
        const cfgResult = db.execute(
          `SELECT key, value FROM app_config WHERE key IN ('device_id', 'last_sync_timestamp');`,
        );
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const rows = (cfgResult.rows?._array ?? cfgResult.rows ?? []) as any[];
        for (const row of rows) {
          if (row.key === 'device_id') {
            deviceId = row.value as string;
          } else if (row.key === 'last_sync_timestamp') {
            const parsed = parseInt(row.value as string, 10);
            if (!isNaN(parsed) && parsed > 0) { lastSyncTime = parsed; }
          }
        }
      } catch (cfgErr) {
        Logger.warn('SettingsScreen', 'Could not read app_config', cfgErr);
      }

      const modelManager = ModelManager.getInstance();
      const modelLoaded = modelManager.isInitialized();
      const delegate = modelManager.getDelegate();

      const employeeRepo = EmployeeRepository.getInstance();
      const enrolledCount = await employeeRepo.getEmployeeCount();

      const attendanceRepo = AttendanceRepository.getInstance();
      const pendingAttendanceCount = await attendanceRepo.getPendingSyncCount();

      setSettingsState({
        deviceId,
        modelLoaded,
        delegate,
        isPlaceholderModel: !modelLoaded,
        enrolledCount,
        pendingAttendanceCount,
        lastSyncTime,
        loading: false,
      });
    } catch (err) {
      Logger.error('SettingsScreen', 'loadSettings failed', err);
      setSettingsState(prev => ({ ...prev, loading: false }));
    }
  }, []);

  const loadSyncTarget = useCallback(async () => {
    try {
      const creds = await Keychain.getGenericPassword({ service: SYNC_KEYCHAIN_SERVICE });
      if (creds) {
        setSyncEndpoint(creds.username);
      }
    } catch (err) {
      Logger.warn('SettingsScreen', 'Could not load sync target', err);
    }
  }, []);

  useEffect(() => {
    loadSettings();
    loadSyncTarget();
  }, [loadSettings, loadSyncTarget]);

  // ---- Handlers -----------------------------------------------------------

  const handleCopyDeviceId = useCallback(() => {
    Clipboard.setString(settingsState.deviceId);
    Alert.alert('Copied', 'Device ID copied to clipboard.');
  }, [settingsState.deviceId]);

  const handleSaveSyncTarget = useCallback(async () => {
    if (!syncEndpoint.trim()) {
      Alert.alert('Validation Error', 'Sync endpoint cannot be empty.');
      return;
    }
    if (!syncToken.trim()) {
      Alert.alert('Validation Error', 'Bearer token is required for sync.');
      return;
    }
    setSyncSaving(true);
    try {
      await Keychain.setGenericPassword(
        syncEndpoint.trim(),
        syncToken.trim(),
        { service: SYNC_KEYCHAIN_SERVICE },
      );
      setSyncSaved(true);
      setSyncToken('');
      setTimeout(() => setSyncSaved(false), 2500);
      Alert.alert('Saved', 'Sync endpoint stored securely in Keychain.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Keychain write failed.';
      Alert.alert('Save Failed', msg);
      Logger.error('SettingsScreen', 'handleSaveSyncTarget failed', err);
    } finally {
      setSyncSaving(false);
    }
  }, [syncEndpoint, syncToken]);

  const handleSyncNow = useCallback(async () => {
    setSyncing(true);
    try {
      const syncManager = SyncManager.getInstance();
      await syncManager.triggerSync();
      await loadSettings();
      Alert.alert('Sync Complete', 'All pending records have been uploaded.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sync failed. Check network.';
      Alert.alert('Sync Failed', msg);
      Logger.error('SettingsScreen', 'handleSyncNow failed', err);
    } finally {
      setSyncing(false);
    }
  }, [loadSettings]);

  const handleClearData = useCallback(() => {
    if (clearConfirmText.trim() !== CONFIRM_PHRASE) {
      Alert.alert('Type CONFIRM', `Please type "${CONFIRM_PHRASE}" in the confirmation field.`);
      return;
    }
    Alert.alert(
      'Erase All Data?',
      'This will permanently delete all enrolled employees and attendance records. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Erase Everything',
          style: 'destructive',
          onPress: async () => {
            try {
              await DatabaseManager.getInstance().factoryReset();
              setClearConfirmText('');
              await loadSettings();
              Alert.alert(
                'Data Erased',
                'All enrolled employees and attendance records have been permanently deleted.',
                [{ text: 'OK', onPress: () => navigation.navigate('Home') }],
              );
            } catch (err) {
              const msg = err instanceof Error ? err.message : 'Could not erase data.';
              Alert.alert('Error', msg);
              Logger.error('SettingsScreen', 'handleClearData failed', err);
            }
          },
        },
      ],
    );
  }, [clearConfirmText, navigation, loadSettings]);

  // ---- Derived values -----------------------------------------------------

  const {
    deviceId, modelLoaded, delegate, isPlaceholderModel,
    enrolledCount, pendingAttendanceCount, lastSyncTime, loading,
  } = settingsState;

  const shortDeviceId = deviceId.length >= 8
    ? deviceId.substring(0, 8).toUpperCase()
    : (deviceId || 'UNKNOWN');

  // ---- Render -------------------------------------------------------------

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" backgroundColor="#FFFFFF" />

      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.headerBack}>
          <Text style={styles.headerBackText}>{'< Back'}</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Settings</Text>
        <View style={styles.headerPlaceholder} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {loading ? (
          <View style={styles.loadingWrap}>
            <Text style={styles.loadingText}>Loading settings…</Text>
          </View>
        ) : (
          <>
            {/* ── Device ID ── */}
            <SectionHeader title="Device" />
            <View style={styles.card}>
              <Text style={styles.fieldLabel}>Device ID</Text>
              <TouchableOpacity
                style={styles.readOnlyRow}
                onPress={handleCopyDeviceId}
                activeOpacity={0.7}
              >
                <Text style={styles.readOnlyValue} numberOfLines={1}>
                  {shortDeviceId}
                </Text>
                <Text style={styles.copyHint}>Tap to copy</Text>
              </TouchableOpacity>
            </View>

            {/* ── AI Models ── */}
            <SectionHeader title="AI Models" />
            <View style={styles.card}>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Status</Text>
                <View style={[styles.pill, modelLoaded ? styles.pillGreen : styles.pillRed]}>
                  <Text style={styles.pillText}>{modelLoaded ? 'Loaded' : 'Not Loaded'}</Text>
                </View>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Delegate</Text>
                <Text style={styles.infoValue}>{delegate === 'none' ? '—' : delegate}</Text>
              </View>
              {isPlaceholderModel && (
                <View style={styles.warningBox}>
                  <Text style={styles.warningText}>
                    Face recognition models are not available on this device. Contact your administrator.
                  </Text>
                </View>
              )}
            </View>

            {/* ── Storage ── */}
            <SectionHeader title="Storage" />
            <View style={styles.card}>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Enrolled Employees</Text>
                <Text style={[styles.infoValue, styles.infoValueBold]}>{enrolledCount}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Pending Attendance</Text>
                <Text
                  style={[
                    styles.infoValue,
                    pendingAttendanceCount > 0 ? styles.infoValueAmber : styles.infoValueGreen,
                  ]}
                >
                  {pendingAttendanceCount}
                </Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Database</Text>
                <Text style={styles.infoValue}>faceguard_secure.db (SQLCipher)</Text>
              </View>
            </View>

            {/* ── Sync ── */}
            <SectionHeader title="Sync" />
            <View style={styles.card}>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Last Sync</Text>
                <Text style={styles.infoValue}>{formatSyncTime(lastSyncTime)}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Pending Records</Text>
                <Text
                  style={[
                    styles.infoValue,
                    pendingAttendanceCount > 0 ? styles.infoValueAmber : styles.infoValueGreen,
                  ]}
                >
                  {pendingAttendanceCount}
                </Text>
              </View>
              <TouchableOpacity
                style={[styles.secondaryBtn, syncing && styles.btnDisabled]}
                onPress={handleSyncNow}
                disabled={syncing}
                activeOpacity={0.8}
              >
                <Text style={styles.secondaryBtnText}>
                  {syncing ? 'Syncing…' : 'Sync Now'}
                </Text>
              </TouchableOpacity>
            </View>

            {/* ── Sync Target ── */}
            <SectionHeader title="Sync Target" />
            <View style={styles.card}>
              <Text style={styles.cardSubNote}>
                Stored in the OS Keychain. Use an API Gateway/Lambda endpoint that writes batches to S3.
              </Text>
              <View style={styles.fieldWrap}>
                <Text style={styles.fieldLabel}>Upload Endpoint</Text>
                <TextInput
                  style={styles.textInput}
                  placeholder="https://…/sync"
                  placeholderTextColor="#9CA3AF"
                  value={syncEndpoint}
                  onChangeText={setSyncEndpoint}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
              </View>
              <View style={styles.fieldWrap}>
                <Text style={styles.fieldLabel}>Bearer Token</Text>
                <View style={styles.secretInputRow}>
                  <TextInput
                    style={[styles.textInput, styles.textInputFlex]}
                    placeholder="Required token..."
                    placeholderTextColor="#9CA3AF"
                    value={syncToken}
                    onChangeText={setSyncToken}
                    autoCapitalize="none"
                    autoCorrect={false}
                    secureTextEntry={!syncTokenVisible}
                  />
                  <TouchableOpacity
                    style={styles.visibilityToggle}
                    onPress={() => setSyncTokenVisible(v => !v)}
                  >
                    <Text style={styles.visibilityToggleText}>
                      {syncTokenVisible ? 'Hide' : 'Show'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
              <TouchableOpacity
                style={[styles.primaryBtn, syncSaving && styles.btnDisabled]}
                onPress={handleSaveSyncTarget}
                disabled={syncSaving}
                activeOpacity={0.85}
              >
                <Text style={styles.primaryBtnText}>
                  {syncSaving ? 'Saving…' : syncSaved ? 'Saved ✓' : 'Save Sync Target'}
                </Text>
              </TouchableOpacity>
            </View>

            {/* ── Factory Reset ── */}
            <SectionHeader title="Factory Reset" />
            <View style={[styles.card, styles.dangerCard]}>
              <Text style={styles.dangerCardNote}>
                Permanently deletes all enrolled employees and attendance records.
                Type "{CONFIRM_PHRASE}" below to enable.
              </Text>
              <TextInput
                style={[styles.textInput, styles.confirmInput]}
                placeholder={`Type ${CONFIRM_PHRASE} to proceed`}
                placeholderTextColor="#9CA3AF"
                value={clearConfirmText}
                onChangeText={setClearConfirmText}
                autoCapitalize="characters"
                autoCorrect={false}
              />
              <TouchableOpacity
                style={[
                  styles.dangerBtn,
                  clearConfirmText.trim() !== CONFIRM_PHRASE && styles.btnDisabled,
                ]}
                onPress={handleClearData}
                disabled={clearConfirmText.trim() !== CONFIRM_PHRASE}
                activeOpacity={0.85}
              >
                <Text style={styles.dangerBtnText}>Clear All Data</Text>
              </TouchableOpacity>
            </View>

            {/* ── About ── */}
            <SectionHeader title="About" />
            <View style={styles.card}>
              <View style={[styles.infoRow, styles.infoRowLast]}>
                <Text style={styles.infoLabel}>App Version</Text>
                <Text style={styles.infoValue}>{APP_VERSION}</Text>
              </View>
            </View>

            <View style={styles.footerSpacer} />
          </>
        )}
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
  headerPlaceholder: {
    width: 60,
  },
  scroll: { flex: 1 },
  scrollContent: { padding: 16, paddingTop: 20 },
  loadingWrap: {
    paddingVertical: 48,
    alignItems: 'center',
  },
  loadingText: {
    color: '#6B7280',
    fontSize: 15,
  },
  sectionHeader: {
    fontSize: 12,
    fontWeight: '700',
    color: '#6B7280',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 8,
    marginTop: 20,
    paddingHorizontal: 4,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 16,
    marginBottom: 4,
    elevation: 1,
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
  },
  dangerCard: {
    borderWidth: 1,
    borderColor: '#FECACA',
    backgroundColor: '#FEF2F2',
  },
  cardSubNote: {
    fontSize: 12,
    color: '#6B7280',
    marginBottom: 14,
    lineHeight: 18,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  infoRowLast: {
    borderBottomWidth: 0,
  },
  infoLabel: {
    fontSize: 14,
    color: '#374151',
    fontWeight: '500',
    flex: 1,
  },
  infoValue: {
    fontSize: 13,
    color: '#111827',
    fontFamily: 'monospace',
  },
  infoValueBold: {
    fontWeight: '800',
    fontFamily: undefined,
    fontSize: 16,
    color: NHAI_ORANGE,
  },
  infoValueGreen: {
    color: '#22C55E',
    fontWeight: '700',
    fontFamily: undefined,
  },
  infoValueAmber: {
    color: '#F59E0B',
    fontWeight: '700',
    fontFamily: undefined,
  },
  pill: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 12,
  },
  pillGreen: {
    backgroundColor: '#DCFCE7',
  },
  pillRed: {
    backgroundColor: '#FEE2E2',
  },
  pillText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#111827',
  },
  warningBox: {
    backgroundColor: '#FEF9C3',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 8,
    padding: 10,
    marginTop: 10,
  },
  warningText: {
    fontSize: 12,
    color: '#92400E',
    lineHeight: 18,
  },
  readOnlyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginTop: 6,
  },
  readOnlyValue: {
    fontSize: 15,
    color: '#111827',
    fontFamily: 'monospace',
    flex: 1,
  },
  copyHint: {
    fontSize: 11,
    color: NHAI_ORANGE,
    fontWeight: '600',
    marginLeft: 8,
  },
  fieldWrap: {
    marginBottom: 14,
  },
  fieldLabel: {
    fontSize: 13,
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
    paddingVertical: 11,
    fontSize: 14,
    color: '#111827',
  },
  textInputFlex: {
    flex: 1,
    marginRight: 8,
  },
  secretInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  visibilityToggle: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    backgroundColor: '#F3F4F6',
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#D1D5DB',
  },
  visibilityToggleText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#374151',
  },
  primaryBtn: {
    backgroundColor: NHAI_ORANGE,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 6,
    elevation: 2,
    shadowColor: NHAI_ORANGE,
    shadowOpacity: 0.3,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  secondaryBtn: {
    borderWidth: 2,
    borderColor: NHAI_ORANGE,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 10,
  },
  secondaryBtnText: {
    color: NHAI_ORANGE,
    fontSize: 14,
    fontWeight: '700',
  },
  btnDisabled: {
    opacity: 0.4,
  },
  dangerCardNote: {
    fontSize: 13,
    color: '#B91C1C',
    lineHeight: 19,
    marginBottom: 14,
  },
  confirmInput: {
    borderColor: '#FECACA',
    backgroundColor: '#FFFFFF',
    marginBottom: 12,
  },
  dangerBtn: {
    backgroundColor: '#EF4444',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    elevation: 2,
    shadowColor: '#EF4444',
    shadowOpacity: 0.3,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
  },
  dangerBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  footerSpacer: {
    height: 32,
  },
});

export default SettingsScreen;
