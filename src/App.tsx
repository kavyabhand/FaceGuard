/**
 * App.tsx — Root component for NHAI FaceGuard.
 *
 * Initialization order:
 *   1. Ensure hardware-backed encryption key exists (KeyManager)
 *   2. Open and migrate the encrypted SQLite database (DatabaseManager)
 *   3. Resolve or generate a persistent device ID stored in app_config
 *   4. Initialise TFLite ML models in a non-blocking fire-and-forget call
 *      so the app UI is immediately usable while models load in the background
 *   5. Configure background sync job
 *   6. Register a NetInfo listener that triggers opportunistic sync whenever
 *      the device regains connectivity
 *   7. Subscribe to AppState changes for camera lifecycle management
 *
 * If any step in 1–3 fails the user sees an error screen with a Retry button.
 * Model init failures (step 4) are non-fatal and surfaced via HomeScreen's
 * model-error banner instead.
 */

import React, { useEffect, useState } from 'react';
import {
  AppState,
  AppStateStatus,
  StatusBar,
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
} from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { AppNavigator } from './navigation/AppNavigator';
import { DatabaseManager } from './db/DatabaseManager';
import { ModelManager } from './ml/ModelManager';
import KeyManager from './security/KeyManager';
import { SyncManager } from './sync/SyncManager';
import { configureBackgroundSync } from './sync/BackgroundSync';
import { generateUUID } from './utils/uuid';
import { Logger } from './utils/Logger';
import { normalizeRows } from './db/rows';
import { CONFIG } from './constants/config';

// ── Component ─────────────────────────────────────────────────────────────────

export default function App(): React.ReactElement {
  const [isInitialized, setIsInitialized] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);

  useEffect(() => {
    initializeApp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function initializeApp(): Promise<void> {
    // Reset any previous error so the Retry flow starts clean.
    setInitError(null);

    try {
      // ── Step 1: encryption key ─────────────────────────────────────────────
      await KeyManager.getInstance().ensureKey();
      Logger.debug('App', 'KeyManager ready');

      // ── Step 2: encrypted database ─────────────────────────────────────────
      await DatabaseManager.getInstance().initialize();
      Logger.debug('App', 'DatabaseManager ready');

      // ── Step 3: device ID ──────────────────────────────────────────────────
      const db = DatabaseManager.getInstance().getDB();
      const cfgResult = await db.executeAsync(
        'SELECT value FROM app_config WHERE key = ?',
        ['device_id'],
      );
      const cfgRows = normalizeRows<{ value: string }>(cfgResult.rows);
      const existingId: string | undefined = cfgRows[0]?.value;

      if (!existingId) {
        const deviceId = generateUUID();
        await db.executeAsync(
          'UPDATE app_config SET value = ? WHERE key = ?',
          [deviceId, 'device_id'],
        );
        SyncManager.getInstance().setDeviceId(deviceId);
        Logger.info('App', `New device ID generated: ${deviceId.slice(0, 8)}`);
      } else {
        SyncManager.getInstance().setDeviceId(existingId);
        Logger.debug('App', `Device ID loaded: ${existingId.slice(0, 8)}`);
      }

      // ── Step 4: ML models (non-blocking) ───────────────────────────────────
      if (CONFIG.ENABLE_NATIVE_MODEL_BOOTSTRAP) {
        ModelManager.getInstance()
          .initialize()
          .then(result => {
            Logger.info('App', `Models ready — delegate: ${result.delegate}`);
          })
          .catch(err => {
            Logger.error('App', 'Model init failed (non-fatal)', err);
          });
      } else {
        Logger.warn(
          'App',
          'Native model bootstrap disabled until real TFLite assets are bundled.',
        );
      }

      // ── Step 5: background sync (non-fatal — must not block app launch) ───
      try {
        await configureBackgroundSync();
        Logger.debug('App', 'Background sync configured');
      } catch (bgErr) {
        Logger.warn('App', 'Background sync setup skipped', bgErr);
      }

      // ── Step 6: opportunistic sync on connectivity change ──────────────────
      NetInfo.addEventListener(state => {
        if (state.isConnected && state.isInternetReachable) {
          Logger.debug('App', 'Network available — triggering opportunistic sync');
          SyncManager.getInstance().triggerSync().catch(() => {
            // Best-effort; failures are logged inside SyncManager.
          });
        }
      });

      // ── Step 7: app-state subscription ─────────────────────────────────────
      AppState.addEventListener('change', (nextState: AppStateStatus) => {
        Logger.debug('App', `AppState → ${nextState}`);
      });

      setIsInitialized(true);
      Logger.info('App', 'Initialization complete');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      Logger.error('App', 'Initialization failed', message);
      setInitError(message);
    }
  }

  // ── Error screen ───────────────────────────────────────────────────────────

  if (initError) {
    return (
      <View style={errorStyles.container}>
        <StatusBar barStyle="dark-content" />
        <View style={errorStyles.iconWrap}>
          <Text style={errorStyles.icon}>!</Text>
        </View>
        <Text style={errorStyles.title}>Initialization Failed</Text>
        <Text style={errorStyles.body}>{initError}</Text>
        <TouchableOpacity
          style={errorStyles.retryBtn}
          onPress={initializeApp}
          accessibilityRole="button"
          accessibilityLabel="Retry initialization">
          <Text style={errorStyles.retryBtnText}>Retry</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // ── Loading / splash ───────────────────────────────────────────────────────
  // The app shows a blank screen briefly while the navigator renders.
  // In production you would swap this for a native splash screen.

  if (!isInitialized) {
    return (
      <View style={errorStyles.splashContainer}>
        <StatusBar barStyle="dark-content" backgroundColor="#EAF4FF" />
        <Text style={errorStyles.splashLogo}>DataLake 3.0</Text>
        <Text style={errorStyles.splashTag}>FaceGuard Offline Attendance</Text>
      </View>
    );
  }

  // ── Main app ───────────────────────────────────────────────────────────────

  return (
    <>
      <StatusBar barStyle="dark-content" />
      <AppNavigator />
    </>
  );
}

// ── Inline styles for the pre-navigator screens ───────────────────────────────

const errorStyles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
    backgroundColor: '#FFFFFF',
  },
  iconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#FEF2F2',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  icon: {
    fontSize: 32,
    fontWeight: '900',
    color: '#EF4444',
  },
  title: {
    fontSize: 20,
    fontWeight: '800',
    color: '#111827',
    marginBottom: 12,
    textAlign: 'center',
  },
  body: {
    fontSize: 14,
    color: '#6B7280',
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 32,
  },
  retryBtn: {
    backgroundColor: '#063B73',
    paddingVertical: 14,
    paddingHorizontal: 40,
    borderRadius: 10,
    elevation: 2,
    shadowColor: '#063B73',
    shadowOpacity: 0.3,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
  },
  retryBtnText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  splashContainer: {
    flex: 1,
    backgroundColor: '#EAF4FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  splashLogo: {
    fontSize: 48,
    fontWeight: '900',
    color: '#063B73',
    marginBottom: 4,
  },
  splashTag: {
    fontSize: 18,
    fontWeight: '600',
    color: '#375F89',
  },
});
