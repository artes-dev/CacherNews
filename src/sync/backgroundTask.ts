import * as BackgroundFetch from 'expo-background-fetch';
import * as TaskManager from 'expo-task-manager';
import { runRollingSync } from './rollingSync';
import type { SyncRuntimeDeps, SyncRuntimeSettings } from './types';

export const CACHERNEWS_ROLLING_SYNC = 'CACHERNEWS_ROLLING_SYNC';

export type BackgroundSyncDepsProvider = () => Promise<SyncRuntimeDeps> | SyncRuntimeDeps;

let depsProvider: BackgroundSyncDepsProvider | null = null;
let taskDefined = false;

export function setBackgroundSyncDepsProvider(provider: BackgroundSyncDepsProvider | null): void {
  depsProvider = provider;
}

export function intervalSettingToSeconds(
  interval: SyncRuntimeSettings['bgRefreshInterval']
): number | null {
  switch (interval) {
    case '30m':
      return 30 * 60;
    case '1h':
      return 60 * 60;
    case '3h':
      return 3 * 60 * 60;
    case 'manual':
      return null;
  }
}

export function ensureBackgroundTaskDefined(): void {
  if (taskDefined) return;
  try {
    if (typeof TaskManager.defineTask !== 'function') return;
    TaskManager.defineTask(CACHERNEWS_ROLLING_SYNC, async () => {
      try {
        if (!depsProvider) {
          return BackgroundFetch.BackgroundFetchResult.NoData;
        }
        const deps = await depsProvider();
        const result = await runRollingSync(deps, { isBackground: true });
        if (result.skipped) {
          return BackgroundFetch.BackgroundFetchResult.NoData;
        }
        return result.storiesFetched > 0 || result.commentsSynced > 0
          ? BackgroundFetch.BackgroundFetchResult.NewData
          : BackgroundFetch.BackgroundFetchResult.NoData;
      } catch {
        return BackgroundFetch.BackgroundFetchResult.Failed;
      }
    });
    taskDefined = true;
  } catch {
    // Gracefully ignore in unsupported/test environments
  }
}

// Define at module evaluation time per expo-task-manager requirement
ensureBackgroundTaskDefined();

export async function unregisterBackgroundSyncTask(): Promise<void> {
  try {
    const isReg = await TaskManager.isTaskRegisteredAsync(CACHERNEWS_ROLLING_SYNC);
    if (isReg) {
      await BackgroundFetch.unregisterTaskAsync(CACHERNEWS_ROLLING_SYNC);
    }
  } catch {
    // Gracefully ignore when TaskManager/BackgroundFetch is unavailable
  }
}

export async function registerBackgroundSyncTask(
  interval: SyncRuntimeSettings['bgRefreshInterval'],
  provider?: BackgroundSyncDepsProvider
): Promise<boolean> {
  if (provider) {
    setBackgroundSyncDepsProvider(provider);
  }

  ensureBackgroundTaskDefined();

  const minimumInterval = intervalSettingToSeconds(interval);
  if (minimumInterval === null) {
    await unregisterBackgroundSyncTask();
    return false;
  }

  try {
    if (typeof TaskManager.isAvailableAsync === 'function') {
      const available = await TaskManager.isAvailableAsync();
      if (!available) return false;
    }

    const status = await BackgroundFetch.getStatusAsync();
    if (
      status === BackgroundFetch.BackgroundFetchStatus.Denied ||
      status === BackgroundFetch.BackgroundFetchStatus.Restricted
    ) {
      return false;
    }

    await BackgroundFetch.registerTaskAsync(CACHERNEWS_ROLLING_SYNC, {
      minimumInterval,
      stopOnTerminate: false,
      startOnBoot: true,
    });
    return true;
  } catch {
    return false;
  }
}
