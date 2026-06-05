/**
 * BackgroundSync — registers a react-native-background-fetch task that
 * periodically calls SyncManager.triggerSync() even when the app is
 * suspended or terminated.
 *
 * Configuration:
 *   minimumFetchInterval: 15 minutes (the OS minimum; actual interval is
 *     discretionary and may be longer to respect battery / connectivity state).
 *   stopOnTerminate:  false  — iOS continues scheduling after the user kills
 *     the app.
 *   startOnBoot:      true   — Android reschedules after device reboot.
 *   enableHeadless:   true   — Android headless task support for background
 *     execution without a foreground UI.
 *
 * Usage:
 *   Call configureBackgroundSync() once during app bootstrap (after DB init),
 *   typically inside App.tsx useEffect.
 */

import BackgroundFetch from 'react-native-background-fetch';
import { SyncManager } from './SyncManager';
import { Logger } from '../utils/Logger';

const TAG = 'BackgroundSync';

/**
 * Configure and start the background fetch schedule.
 *
 * The returned Promise resolves with the BackgroundFetch status code so the
 * caller can log or surface configuration failures to the user.
 *
 * Background task callback responsibilities:
 *   1. Invoke SyncManager.triggerSync() and await its completion.
 *   2. Call BackgroundFetch.finish(taskId) in the `finally` block — the OS
 *      requires this to be called within the OS-allotted time window (≈ 30 s
 *      on iOS, varies on Android) or the task is penalised / disabled.
 */
export async function configureBackgroundSync(): Promise<void> {
  const status = await BackgroundFetch.configure(
    {
      minimumFetchInterval: 15,    // minutes
      stopOnTerminate: false,
      startOnBoot: true,
      enableHeadless: true,
      // Require network connectivity before waking the task on Android.
      requiredNetworkType: BackgroundFetch.NETWORK_TYPE_ANY,
    },
    async (taskId: string) => {
      Logger.info(TAG, `Background task started: ${taskId}`);
      try {
        const result = await SyncManager.getInstance().triggerSync();
        Logger.info(TAG, `Background sync result: ${result.status}`, result);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        Logger.error(TAG, 'Background sync threw an unhandled error', message);
      } finally {
        // Must always be called — signals the OS that the task is done.
        BackgroundFetch.finish(taskId);
      }
    },
    (taskId: string) => {
      // Called when the OS kills the task for exceeding the time limit.
      Logger.warn(TAG, `Background task timed out: ${taskId}`);
      BackgroundFetch.finish(taskId);
    },
  );

  Logger.info(TAG, `Background fetch configured — status code: ${status}`);
}
