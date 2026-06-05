/**
 * HomeScreen - Datalake 3.0 styled FaceGuard dashboard.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  RefreshControl,
  Alert,
  SafeAreaView,
  StatusBar,
  Linking,
} from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { StackNavigationProp } from '@react-navigation/stack';
import { ModelManager } from '../ml/ModelManager';
import { SyncManager } from '../sync/SyncManager';
import { DatabaseManager } from '../db/DatabaseManager';
import { AttendanceRepository } from '../db/AttendanceRepository';
import { EmployeeRepository } from '../db/EmployeeRepository';
import { Logger } from '../utils/Logger';

export type RootStackParamList = {
  Home: undefined;
  Attendance: undefined;
  Enrollment: undefined;
  AttendanceLog: undefined;
  Settings: undefined;
};

type HomeNavProp = StackNavigationProp<RootStackParamList, 'Home'>;

type AttendanceTab = 'me' | 'team';
type OverviewPeriod = '7d' | '30d';

interface TeamMember {
  id: string;
  nhaiId: string;
  name: string;
  role: string;
}

interface HomeState {
  deviceId: string;
  modelLoaded: boolean;
  delegate: string;
  pendingSyncCount: number;
  lastSyncTime: number | null;
  enrolledCount: number;
  periodAttendanceCount: number;
  loading: boolean;
  refreshing: boolean;
  modelError: string | null;
  attendanceTab: AttendanceTab;
  overviewPeriod: OverviewPeriod;
  teamMembers: TeamMember[];
  brandFocus: 'in' | 'dl';
}

function formatLastSync(ts: number | null): string {
  if (!ts) {
    return 'Never';
  }
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) {
    return 'Just now';
  }
  if (mins < 60) {
    return `${mins}m ago`;
  }
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) {
    return `${hrs}h ago`;
  }
  return new Date(ts).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function syncTone(pending: number): { label: string; color: string; bg: string } {
  if (pending === 0) {
    return { label: 'Synced', color: '#138A4B', bg: '#E8F7EF' };
  }
  if (pending <= 50) {
    return { label: 'Pending', color: '#A15C00', bg: '#FFF4D8' };
  }
  return { label: 'Backlog', color: '#B42318', bg: '#FEEBE9' };
}

export function HomeScreen(): React.JSX.Element {
  const navigation = useNavigation<HomeNavProp>();

  const [state, setState] = useState<HomeState>({
    deviceId: '',
    modelLoaded: false,
    delegate: 'none',
    pendingSyncCount: 0,
    lastSyncTime: null,
    enrolledCount: 0,
    periodAttendanceCount: 0,
    loading: true,
    refreshing: false,
    modelError: null,
    attendanceTab: 'me',
    overviewPeriod: '7d',
    teamMembers: [],
    brandFocus: 'dl',
  });

  const loadData = useCallback(async () => {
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
        const rows: Array<{ key: string; value: string }> =
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (cfgResult.rows?._array ?? cfgResult.rows ?? []) as any;

        for (const row of rows) {
          if (row.key === 'device_id') {
            deviceId = row.value;
          } else if (row.key === 'last_sync_timestamp') {
            const parsed = parseInt(row.value, 10);
            if (!isNaN(parsed) && parsed > 0) {
              lastSyncTime = parsed;
            }
          }
        }
      } catch (cfgErr) {
        Logger.warn('HomeScreen', 'Could not read app_config', cfgErr);
      }

      const employeeRepo = EmployeeRepository.getInstance();
      const attendanceRepo = AttendanceRepository.getInstance();
      const enrolledCount = await employeeRepo.getEmployeeCount();
      const pendingSyncCount = await attendanceRepo.getPendingSyncCount();
      const modelManager = ModelManager.getInstance();
      const modelLoaded = modelManager.isInitialized();

      const periodDays = state.overviewPeriod === '7d' ? 7 : 30;
      const periodAttendanceCount = await attendanceRepo.countAttendanceSince(
        Date.now() - periodDays * 24 * 60 * 60 * 1000,
      );

      const teamRows = await employeeRepo.getAllActiveEmployees();
      const teamMembers: TeamMember[] = teamRows.map(e => ({
        id: e.id,
        nhaiId: e.nhaiId,
        name: e.name,
        role: e.role,
      }));

      setState(prev => ({
        ...prev,
        deviceId,
        modelLoaded,
        delegate: modelManager.getDelegate(),
        pendingSyncCount,
        lastSyncTime,
        enrolledCount,
        periodAttendanceCount,
        teamMembers,
        loading: false,
        refreshing: false,
        modelError: modelLoaded ? null : prev.modelError,
      }));
    } catch (err) {
      Logger.error('HomeScreen', 'loadData failed', err);
      setState(prev => ({ ...prev, loading: false, refreshing: false }));
    }
  }, [state.overviewPeriod]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData]),
  );

  const initModels = useCallback(async () => {
    setState(prev => ({ ...prev, modelError: null }));
    try {
      const result = await ModelManager.getInstance().initialize();
      setState(prev => ({
        ...prev,
        modelLoaded: result.success,
        delegate: result.delegate,
        modelError: result.success
          ? null
          : result.error ?? 'Model initialization failed',
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setState(prev => ({ ...prev, modelLoaded: false, modelError: msg }));
    }
  }, []);

  useEffect(() => {
    initModels();
  }, [initModels]);

  const handleSyncNow = useCallback(async () => {
    try {
      const result = await SyncManager.getInstance().triggerSync();
      await loadData();
      if (result.status === 'success') {
        Alert.alert(
          'Sync Complete',
          `Uploaded ${result.syncedCount ?? 0} record(s). Old synced rows purged per policy.`,
        );
      } else if (result.status === 'no_credentials') {
        Alert.alert(
          'Sync Not Configured',
          'Open Settings and enter the sync endpoint URL and bearer token from your AWS deploy.',
        );
      } else if (result.status === 'nothing_to_sync') {
        Alert.alert('Nothing to Sync', 'All local records are already uploaded.');
      } else if (result.status === 'no_network') {
        Alert.alert('Offline', 'Connect to the internet, then tap Sync again.');
      } else {
        Alert.alert('Sync', `Status: ${result.status}${result.error ? ` — ${result.error}` : ''}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sync failed. Check network.';
      Alert.alert('Sync Failed', msg);
      Logger.error('HomeScreen', 'handleSyncNow failed', err);
    }
  }, [loadData]);

  const onRefresh = useCallback(() => {
    setState(prev => ({ ...prev, refreshing: true }));
    loadData();
  }, [loadData]);

  const {
    loading,
    refreshing,
    modelLoaded,
    modelError,
    deviceId,
    delegate,
    pendingSyncCount,
    lastSyncTime,
    enrolledCount,
    periodAttendanceCount,
    attendanceTab,
    overviewPeriod,
    teamMembers,
    brandFocus,
  } = state;

  const openAttendance = useCallback(() => {
    if (!modelLoaded) {
      Alert.alert(
        'Models Loading',
        'Face AI is still initializing. Tap Retry in the banner or wait a few seconds.',
      );
      return;
    }
    navigation.navigate('Attendance');
  }, [modelLoaded, navigation]);

  const showHelpTopic = useCallback((topic: string) => {
    const answers: Record<string, string> = {
      Attendance:
        'Tap Mark on My Today\'s Attendance, position your face in the oval, and wait for automatic verification. Works fully offline.',
      RFI:
        'RFI workflows live in the main Datalake 3.0 server app. FaceGuard handles biometric attendance only.',
      'Safety Audit':
        'Safety audits are recorded in Datalake when online. This offline module stores attendance until sync.',
      Maintenance:
        'Road Maintenance defect counts are synced from Datalake when integrated. The 24 defects shown here are a demo placeholder.',
      'Login & Registration':
        'Enroll workers with Enroll, then mark attendance offline. Configure AWS sync under Settings.',
    };
    Alert.alert(topic, answers[topic] ?? 'Contact NHAI IT support.');
  }, []);

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const attendanceDay = String(now.getDate()).padStart(2, '0');
  const attendanceWeekday = now
    .toLocaleDateString('en-IN', { weekday: 'short' })
    .toUpperCase();
  const attendanceMonth = now
    .toLocaleDateString('en-IN', { month: 'short' })
    .toUpperCase();
  const attendanceTime = now.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const shortDeviceId =
    deviceId.length >= 8 ? deviceId.substring(0, 8).toUpperCase() : deviceId || 'UNKNOWN';
  const tone = syncTone(pendingSyncCount);

  if (loading) {
    return (
      <SafeAreaView style={styles.loadingContainer}>
        <StatusBar barStyle="dark-content" backgroundColor={DL_BG} />
        <Text style={styles.loadingText}>Loading DataLake 3.0 FaceGuard</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" backgroundColor={DL_BG} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[DL_NAVY]}
            tintColor={DL_NAVY}
          />
        }>
        <View style={styles.topLine}>
          <TouchableOpacity
            style={styles.backGlyph}
            accessibilityRole="button"
            accessibilityLabel="About offline mode"
            onPress={() =>
              Alert.alert(
                'Offline Site Mode',
                'This app is designed for NHAI sites with no mobile network. Attendance and enrollment work offline. When connectivity returns, use Sync in Settings or the Sync button to upload to AWS.',
              )
            }>
            <Text style={styles.backGlyphText}>{'<'}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.locationPill}
            onPress={() =>
              Alert.alert(
                'Offline Site Mode',
                'You are operating without internet. Biometric attendance is stored locally in encrypted SQLCipher storage until sync.',
              )
            }>
            <Text style={styles.locationPin}>o</Text>
            <Text style={styles.locationText}>Offline Site Mode</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.hero}>
          <View style={styles.emblemRow}>
            <TouchableOpacity
              style={[styles.govMark, brandFocus === 'in' && styles.emblemActive]}
              onPress={() => setState(prev => ({ ...prev, brandFocus: 'in' }))}>
              <Text style={styles.govMarkText}>IN</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.datalakeMark,
                brandFocus === 'dl' && styles.emblemActiveDl,
              ]}
              onPress={() => setState(prev => ({ ...prev, brandFocus: 'dl' }))}>
              <Text style={styles.datalakeMarkText}>DL</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.heroEyebrow}>Welcome to</Text>
          <Text style={styles.heroTitle}>DataLake 3.0</Text>
          <Text style={styles.heroCopy}>
            FaceGuard adds secure offline attendance with on-device liveness,
            SQLCipher storage, and sync-and-purge for AWS recovery.
          </Text>

          <View style={styles.roadScene}>
            <View style={styles.roadShoulder} />
            <View style={styles.road}>
              <View style={styles.laneLine} />
              <View style={[styles.laneLine, styles.laneLineTwo]} />
            </View>
          </View>
        </View>

        {!modelLoaded && (
          <View style={styles.warningBanner}>
            <View style={styles.warningIcon}>
              <Text style={styles.warningIconText}>!</Text>
            </View>
            <View style={styles.warningBody}>
              <Text style={styles.warningTitle}>Offline AI models need attention</Text>
              <Text style={styles.warningText}>
                {modelError ??
                  'Model initialization failed. Rebuild with valid TFLite assets or retry loading.'}
              </Text>
            </View>
            <TouchableOpacity style={styles.retryButton} onPress={initModels}>
              <Text style={styles.retryButtonText}>Retry</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={styles.sectionHeaderRow}>
          <Text style={styles.screenTitle}>Attendance</Text>
          <View style={styles.segment}>
            <TouchableOpacity
              style={[
                styles.segmentItem,
                attendanceTab === 'me' && styles.segmentItemActive,
              ]}
              onPress={() => setState(prev => ({ ...prev, attendanceTab: 'me' }))}>
              <Text
                style={
                  attendanceTab === 'me' ? styles.segmentLabelActive : styles.segmentLabel
                }>
                Me
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.segmentItem,
                attendanceTab === 'team' && styles.segmentItemActive,
              ]}
              onPress={() => setState(prev => ({ ...prev, attendanceTab: 'team' }))}>
              <Text
                style={
                  attendanceTab === 'team'
                    ? styles.segmentLabelActive
                    : styles.segmentLabel
                }>
                My Team
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {attendanceTab === 'team' ? (
          <View style={styles.teamCard}>
            <Text style={styles.teamTitle}>Enrolled on this device ({teamMembers.length})</Text>
            {teamMembers.length === 0 ? (
              <Text style={styles.teamEmpty}>No workers enrolled yet. Tap Enroll below.</Text>
            ) : (
              teamMembers.map(m => (
                <View key={m.id} style={styles.teamRow}>
                  <Text style={styles.teamName}>{m.name}</Text>
                  <Text style={styles.teamMeta}>
                    {m.nhaiId} · {m.role}
                  </Text>
                </View>
              ))
            )}
          </View>
        ) : (
          <View style={styles.attendanceCard}>
            <View style={styles.attendanceDate}>
              <Text style={styles.attendanceDay}>{attendanceDay}</Text>
              <Text style={styles.attendanceWeekday}>{attendanceWeekday}</Text>
              <Text style={styles.attendanceMonth}>{attendanceMonth}</Text>
            </View>
            <TouchableOpacity style={styles.attendanceInfo} onPress={openAttendance}>
              <Text style={styles.attendanceTitle}>My Today's Attendance</Text>
              <Text style={styles.attendanceTime}>{attendanceTime}</Text>
              <Text style={styles.attendanceMeta}>
                Device {shortDeviceId} · {modelLoaded ? 'AI ready' : 'AI loading…'}
              </Text>
              <Text style={styles.attendanceMeta}>
                Delegate {delegate === 'none' ? 'CPU' : delegate}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.markButton, !modelLoaded && styles.disabledButton]}
              onPress={openAttendance}>
              <Text style={styles.markButtonText}>Mark</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={styles.overviewCard}>
          <View style={styles.cardTitleRow}>
            <Text style={styles.cardTitle}>My Overview</Text>
            <TouchableOpacity
              onPress={() =>
                setState(prev => ({
                  ...prev,
                  overviewPeriod: prev.overviewPeriod === '7d' ? '30d' : '7d',
                }))
              }>
              <Text style={styles.cardLink}>
                Last {overviewPeriod === '7d' ? '7' : '30'} Days ▾
              </Text>
            </TouchableOpacity>
          </View>
          <View style={styles.metricGrid}>
            <Metric label="Enrolled" value={String(enrolledCount)} />
            <Metric label="Attendance" value={String(periodAttendanceCount)} />
            <Metric label="Pending Sync" value={String(pendingSyncCount)} />
            <Metric label="Mode" value="Offline" />
          </View>
        </View>

        <View style={styles.moduleGrid}>
          <ModuleCard
            title="Road Maintenance"
            subtitle="Defect visibility"
            stat="24"
            status="Datalake sync"
            accent="#B42318"
            onPress={() =>
              Alert.alert(
                'Road Maintenance',
                'Defect counts come from the main Datalake 3.0 app when online. FaceGuard only syncs biometric attendance and enrollment metadata via the Sync button — not road defects.',
              )
            }
          />
          <ModuleCard
            title="Sync & Purge"
            subtitle={formatLastSync(lastSyncTime)}
            stat={tone.label}
            status="AWS recovery"
            accent={tone.color}
            badgeBg={tone.bg}
            onPress={handleSyncNow}
          />
        </View>

        <View style={styles.helpCard}>
          <Text style={styles.helpTitle}>How can we help?</Text>
          <View style={styles.searchBar}>
            <Text style={styles.searchIcon}>Q</Text>
            <Text style={styles.searchText}>Search help topics</Text>
          </View>
          {['Attendance', 'RFI', 'Safety Audit', 'Maintenance', 'Login & Registration'].map(
            topic => (
              <TouchableOpacity
                key={topic}
                style={styles.helpTopicRow}
                onPress={() => showHelpTopic(topic)}>
                <View style={styles.helpTopicIcon}>
                  <Text style={styles.helpTopicIconText}>{topic.charAt(0)}</Text>
                </View>
                <Text style={styles.helpTopicText}>{topic}</Text>
                <Text style={styles.chevron}>{'>'}</Text>
              </TouchableOpacity>
            ),
          )}
          <View style={styles.supportRow}>
            <TouchableOpacity
              style={styles.supportButton}
              onPress={() =>
                Linking.openURL(
                  `mailto:${SUPPORT_EMAIL}?subject=FaceGuard%20Datalake%203.0`,
                ).catch(() =>
                  Alert.alert('Ask us', `Email: ${SUPPORT_EMAIL}`),
                )
              }>
              <Text style={styles.supportIcon}>?</Text>
              <Text style={styles.supportText}>Ask us</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.supportButton}
              onPress={() =>
                Linking.openURL(`mailto:${SUPPORT_EMAIL}`).catch(() =>
                  Alert.alert('Mail us', `Email: ${SUPPORT_EMAIL}`),
                )
              }>
              <Text style={styles.mailIcon}>M</Text>
              <Text style={styles.supportText}>Mail us</Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.actionRow}>
          <TouchableOpacity
            style={styles.actionButton}
            onPress={() => navigation.navigate('Enrollment')}>
            <Text style={styles.actionIcon}>+</Text>
            <Text style={styles.actionText}>Enroll</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.actionButton}
            onPress={() => navigation.navigate('AttendanceLog')}>
            <Text style={styles.actionIcon}>L</Text>
            <Text style={styles.actionText}>Logs</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.actionButton} onPress={handleSyncNow}>
            <Text style={styles.actionIcon}>S</Text>
            <Text style={styles.actionText}>Sync</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.actionButton}
            onPress={() => navigation.navigate('Settings')}>
            <Text style={styles.actionIcon}>G</Text>
            <Text style={styles.actionText}>Settings</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function Metric({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <View style={styles.metricCell}>
      <Text style={styles.metricValue}>{value}</Text>
      <Text style={styles.metricLabel}>{label}</Text>
    </View>
  );
}

function ModuleCard({
  title,
  subtitle,
  stat,
  status,
  accent,
  badgeBg,
  onPress,
}: {
  title: string;
  subtitle: string;
  stat: string;
  status: string;
  accent: string;
  badgeBg?: string;
  onPress?: () => void;
}): React.JSX.Element {
  return (
    <TouchableOpacity
      style={styles.moduleCard}
      onPress={onPress}
      disabled={!onPress}
      activeOpacity={onPress ? 0.7 : 1}>
      <Text style={styles.moduleTitle}>{title}</Text>
      <Text style={styles.moduleSubtitle}>{subtitle}</Text>
      <View style={[styles.moduleBadge, { backgroundColor: badgeBg ?? '#F5F7FA' }]}>
        <Text style={[styles.moduleStat, { color: accent }]}>{stat}</Text>
      </View>
      <Text style={styles.moduleStatus}>{status}</Text>
    </TouchableOpacity>
  );
}

const DL_NAVY = '#063B73';
const DL_NAVY_DARK = '#052D56';
const DL_BG = '#EAF4FF';
const TEXT = '#111827';
const MUTED = '#6B7280';
const BORDER = '#E7ECF2';
const SUPPORT_EMAIL = 'support.dl3@digitalindia.gov.in';

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: DL_BG,
  },
  loadingContainer: {
    flex: 1,
    backgroundColor: DL_BG,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: {
    color: DL_NAVY,
    fontSize: 15,
    fontWeight: '700',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 28,
  },
  topLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  backGlyph: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backGlyphText: {
    color: TEXT,
    fontSize: 26,
    fontWeight: '500',
  },
  locationPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: DL_NAVY,
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 7,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowOffset: { width: 0, height: 3 },
    shadowRadius: 6,
    elevation: 3,
  },
  locationPin: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    color: '#FFFFFF',
    textAlign: 'center',
    lineHeight: 15,
    fontSize: 10,
    marginRight: 6,
  },
  locationText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  hero: {
    minHeight: 340,
    backgroundColor: '#F8FCFF',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#BBD2EA',
    overflow: 'hidden',
    padding: 24,
    marginBottom: 14,
  },
  emblemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 28,
  },
  govMark: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F0F2F5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  govMarkText: {
    fontSize: 11,
    color: '#3D4652',
    fontWeight: '900',
  },
  datalakeMark: {
    width: 42,
    height: 28,
    borderRadius: 6,
    backgroundColor: '#E5F1FF',
    borderWidth: 1,
    borderColor: '#85B6E8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  datalakeMarkText: {
    color: DL_NAVY,
    fontSize: 13,
    fontWeight: '900',
  },
  emblemActive: {
    borderWidth: 2,
    borderColor: '#3D4652',
  },
  emblemActiveDl: {
    borderWidth: 2,
    borderColor: DL_NAVY,
  },
  teamCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: BORDER,
  },
  teamTitle: {
    color: TEXT,
    fontSize: 13,
    fontWeight: '900',
    marginBottom: 10,
  },
  teamEmpty: {
    color: MUTED,
    fontSize: 12,
  },
  teamRow: {
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: BORDER,
  },
  teamName: {
    color: TEXT,
    fontSize: 13,
    fontWeight: '700',
  },
  teamMeta: {
    color: MUTED,
    fontSize: 11,
    marginTop: 2,
  },
  heroEyebrow: {
    color: TEXT,
    fontSize: 25,
    lineHeight: 32,
    fontWeight: '400',
  },
  heroTitle: {
    color: TEXT,
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '900',
    marginBottom: 14,
  },
  heroCopy: {
    color: '#4B5563',
    fontSize: 13,
    lineHeight: 20,
    maxWidth: 270,
  },
  roadScene: {
    position: 'absolute',
    left: -20,
    right: -20,
    bottom: -2,
    height: 110,
    transform: [{ rotate: '-7deg' }],
  },
  roadShoulder: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 10,
    height: 18,
    backgroundColor: '#D9DEE5',
  },
  road: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 30,
    height: 58,
    backgroundColor: '#3B4048',
    borderTopWidth: 5,
    borderTopColor: '#FFFFFF',
    borderBottomWidth: 5,
    borderBottomColor: '#FFFFFF',
  },
  laneLine: {
    position: 'absolute',
    left: 20,
    right: 20,
    top: 18,
    height: 2,
    backgroundColor: '#DADDE2',
  },
  laneLineTwo: {
    top: 35,
  },
  warningBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF7ED',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#FED7AA',
    padding: 12,
    marginBottom: 14,
  },
  warningIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#F97316',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  warningIconText: {
    color: '#FFFFFF',
    fontWeight: '900',
  },
  warningBody: {
    flex: 1,
  },
  warningTitle: {
    color: '#8A3E00',
    fontSize: 13,
    fontWeight: '800',
  },
  warningText: {
    color: '#9A5B1C',
    fontSize: 11,
    lineHeight: 16,
    marginTop: 2,
  },
  retryButton: {
    backgroundColor: DL_NAVY,
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginLeft: 10,
  },
  retryButtonText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
    marginBottom: 10,
  },
  screenTitle: {
    color: TEXT,
    fontSize: 20,
    fontWeight: '900',
  },
  segment: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#E8ECF2',
    borderRadius: 20,
    padding: 3,
  },
  segmentItem: {
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 7,
    minWidth: 56,
    alignItems: 'center',
  },
  segmentItemActive: {
    backgroundColor: DL_NAVY,
  },
  segmentLabel: {
    color: DL_NAVY,
    fontSize: 12,
    fontWeight: '700',
  },
  segmentLabelActive: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  attendanceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    padding: 14,
    marginBottom: 10,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 5,
    elevation: 2,
  },
  attendanceDate: {
    width: 52,
    minHeight: 52,
    borderRadius: 6,
    backgroundColor: '#EAF7EF',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
    paddingVertical: 4,
  },
  attendanceDay: {
    color: TEXT,
    fontSize: 15,
    fontWeight: '900',
    lineHeight: 17,
  },
  attendanceWeekday: {
    color: MUTED,
    fontSize: 8,
    fontWeight: '800',
    letterSpacing: 0.3,
    marginTop: 1,
  },
  attendanceMonth: {
    color: MUTED,
    fontSize: 9,
    fontWeight: '700',
    marginTop: 1,
  },
  attendanceTime: {
    color: DL_NAVY,
    fontSize: 12,
    fontWeight: '800',
    marginBottom: 4,
  },
  attendanceInfo: {
    flex: 1,
  },
  attendanceTitle: {
    color: TEXT,
    fontSize: 13,
    fontWeight: '900',
    marginBottom: 5,
  },
  attendanceMeta: {
    color: MUTED,
    fontSize: 11,
    lineHeight: 16,
  },
  markButton: {
    backgroundColor: DL_NAVY,
    borderRadius: 18,
    paddingHorizontal: 17,
    paddingVertical: 9,
  },
  markButtonText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '900',
  },
  disabledButton: {
    backgroundColor: '#AAB4C2',
  },
  overviewCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: BORDER,
  },
  cardTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  cardTitle: {
    color: TEXT,
    fontSize: 15,
    fontWeight: '900',
  },
  cardLink: {
    color: DL_NAVY,
    fontSize: 11,
    fontWeight: '700',
  },
  metricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  metricCell: {
    width: '50%',
    paddingVertical: 8,
  },
  metricValue: {
    color: TEXT,
    fontSize: 22,
    fontWeight: '900',
  },
  metricLabel: {
    color: MUTED,
    fontSize: 11,
    marginTop: 2,
  },
  moduleGrid: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 12,
  },
  moduleCard: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    padding: 13,
    borderWidth: 1,
    borderColor: BORDER,
  },
  moduleTitle: {
    color: TEXT,
    fontSize: 13,
    fontWeight: '900',
  },
  moduleSubtitle: {
    color: MUTED,
    fontSize: 10,
    marginTop: 3,
    marginBottom: 10,
  },
  moduleBadge: {
    alignSelf: 'flex-start',
    borderRadius: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginBottom: 7,
  },
  moduleStat: {
    fontSize: 13,
    fontWeight: '900',
  },
  moduleStatus: {
    color: MUTED,
    fontSize: 10,
  },
  helpCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    padding: 16,
    borderWidth: 1,
    borderColor: BORDER,
    marginBottom: 12,
  },
  helpTitle: {
    color: TEXT,
    fontSize: 18,
    fontWeight: '900',
    marginBottom: 14,
  },
  searchBar: {
    height: 44,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BORDER,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    marginBottom: 14,
  },
  searchIcon: {
    color: '#9CA3AF',
    fontSize: 12,
    marginRight: 10,
  },
  searchText: {
    color: '#9CA3AF',
    fontSize: 12,
  },
  helpTopicRow: {
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
  },
  helpTopicIcon: {
    width: 20,
    height: 20,
    borderRadius: 4,
    backgroundColor: '#F3F5F8',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  helpTopicIconText: {
    color: TEXT,
    fontSize: 10,
    fontWeight: '900',
  },
  helpTopicText: {
    flex: 1,
    color: TEXT,
    fontSize: 12,
    fontWeight: '600',
  },
  chevron: {
    color: '#9AA9B9',
    fontSize: 17,
  },
  supportRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
  },
  supportButton: {
    flex: 1,
    height: 48,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: BORDER,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
    elevation: 2,
  },
  supportIcon: {
    color: '#20A464',
    fontSize: 15,
    fontWeight: '900',
    marginRight: 8,
  },
  mailIcon: {
    color: '#F2B100',
    fontSize: 15,
    fontWeight: '900',
    marginRight: 8,
  },
  supportText: {
    color: TEXT,
    fontSize: 12,
    fontWeight: '800',
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  actionButton: {
    flex: 1,
    minHeight: 60,
    borderRadius: 8,
    backgroundColor: DL_NAVY_DARK,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionIcon: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '900',
    marginBottom: 4,
  },
  actionText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
});

export default HomeScreen;
