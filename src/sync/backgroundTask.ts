import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { getDb, initDb, isDbInitialized } from '../db/client';
import { metaRepo, syncJobsRepo } from '../db/repositories';
import { useSettingsStore } from '../store/settingsStore';
import { buildSyncRuntimeDeps } from '../store/syncStore';
import { isFlightSyncRunning } from './flightSync';
import {
  LAST_ROLLING_SYNC_META_KEY,
  isRollingSyncRunning,
  runRollingArticleCache,
  runRollingSync,
  type RollingArticleCacheResult,
} from './rollingSync';
import {
  isNetworkOnline,
  type RollingSyncOptions,
  type RollingSyncResult,
  type SyncRuntimeDeps,
  type SyncRuntimeSettings,
} from './types';

export const CACHERNEWS_ROLLING_SYNC = 'CACHERNEWS_ROLLING_SYNC';

/**
 * Soft time budget for a single OS-scheduled background refresh run.
 * Android WorkManager CoroutineWorker allows ~10 minutes; keeping a 7-minute soft
 * ceiling ensures we stop cleanly, keep everything already cached, and let WorkManager
 * schedule the next hourly run instead of timing out.
 */
export const BACKGROUND_SYNC_BUDGET_MS = 7 * 60 * 1000;
const MIN_ARTICLE_BUDGET_MS = 5_000;

export type BackgroundSyncDepsProvider = () => Promise<SyncRuntimeDeps> | SyncRuntimeDeps;

export interface BackgroundSyncCycleOptions extends RollingSyncOptions {
  onThreadsReady?: () => void;
}

export interface BackgroundSyncCycleResult {
  rolling: RollingSyncResult;
  articles: RollingArticleCacheResult | null;
  aborted: boolean;
  durationMs: number;
}

let depsProvider: BackgroundSyncDepsProvider | null = null;
let taskDefined = false;

export function setBackgroundSyncDepsProvider(provider: BackgroundSyncDepsProvider | null): void {
  depsProvider = provider;
}

export function intervalSettingToMinutes(
  interval: SyncRuntimeSettings['bgRefreshInterval']
): number | null {
  switch (interval) {
    case '30m':
      return 30;
    case '1h':
      return 60;
    case '3h':
      return 3 * 60;
    case 'manual':
      return null;
  }
}

export function intervalSettingToSeconds(
  interval: SyncRuntimeSettings['bgRefreshInterval']
): number | null {
  const minutes = intervalSettingToMinutes(interval);
  return minutes === null ? null : minutes * 60;
}

export function intervalSettingToMs(
  interval: SyncRuntimeSettings['bgRefreshInterval']
): number | null {
  const minutes = intervalSettingToMinutes(interval);
  return minutes === null ? null : minutes * 60 * 1000;
}

export function isRollingSyncDue(
  lastSyncAt: number | null | undefined,
  interval: SyncRuntimeSettings['bgRefreshInterval'],
  now: number = Date.now()
): boolean {
  const intervalMs = intervalSettingToMs(interval);
  if (intervalMs === null) {
    return false;
  }
  if (!lastSyncAt || !Number.isFinite(lastSyncAt) || lastSyncAt <= 0) {
    return true;
  }
  return now - lastSyncAt >= intervalMs;
}

/**
 * Headless-safe bootstrap for OS-scheduled background wakes where no React components
 * mount: initializes SQLite and hydrates persisted user settings before building sync deps.
 */
export async function createHeadlessBackgroundDeps(): Promise<SyncRuntimeDeps> {
  const db = isDbInitialized() ? getDb() : await initDb();
  if (!useSettingsStore.getState().hydrated) {
    await useSettingsStore.getState().hydrateSettings(db);
  }
  return buildSyncRuntimeDeps({ db });
}

export async function runBackgroundSyncCycle(
  deps: SyncRuntimeDeps,
  options: BackgroundSyncCycleOptions = {}
): Promise<BackgroundSyncCycleResult> {
  const startedAt = Date.now();
  const isBackground = options.isBackground ?? true;
  const budgetMs = options.maxDurationMs ?? (isBackground ? BACKGROUND_SYNC_BUDGET_MS : undefined);

  if (isFlightSyncRunning()) {
    options.onThreadsReady?.();
    return {
      rolling: {
        skipped: true,
        skipReason: 'flight_active',
        feedsSynced: [],
        storiesTotal: 0,
        storiesFetched: 0,
        storiesSkippedDelta: 0,
        commentsSynced: 0,
        prunedCount: 0,
        errors: 0,
        durationMs: Date.now() - startedAt,
      },
      articles: null,
      aborted: false,
      durationMs: Date.now() - startedAt,
    };
  }

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const budgetTimer =
    typeof budgetMs === 'number' && budgetMs > 0
      ? setTimeout(() => controller.abort(), budgetMs)
      : null;

  const { force } = options;
  const settings = deps.getSettings();
  const feeds = options.feeds ?? settings.autoIncludeFeeds;
  const limit = options.limit ?? settings.rollingDepth;
  const syncOptions = { feeds, limit, force, isBackground, signal: controller.signal };
  // A forced refresh retries failures once, even across overlapping feed snapshots.
  const attemptedIds = new Set<number>();
  let articlePass: Promise<void> | undefined;
  const totals: { articles: RollingArticleCacheResult | null } = { articles: null };

  // Start as soon as headers commit. Never hold up the next thread chunk
  // while an article host is slow. A final scan covers late arrivals.
  const drainArticles = async () => {
    if (controller.signal.aborted) return;
    if (budgetMs && budgetMs > 0 && budgetMs - (Date.now() - startedAt) < MIN_ARTICLE_BUDGET_MS) return;
    const pass = await runRollingArticleCache(deps, {
      ...syncOptions,
      attemptedIds,
    });
    const { articles } = totals;
    if (!articles || !articles.attempted) {
      totals.articles = pass;
    } else {
      articles.attempted += pass.attempted;
      articles.cached += pass.cached;
      articles.failed += pass.failed;
      articles.skippedCap = pass.skippedCap;
      articles.durationMs += pass.durationMs;
    }
  };
  const onFeedReady = () => {
    if (!articlePass) {
      // Retry any early scan error on the final pass.
      articlePass = drainArticles()
        .catch(() => {})
        .finally(() => { articlePass = undefined; });
    }
  };

  try {
    const rolling = await runRollingSync(deps, syncOptions, onFeedReady);
    options.onThreadsReady?.();
    await articlePass;
    if (!rolling.skipped) await drainArticles();

    const { articles } = totals;
    const durationMs = Date.now() - startedAt;

    if (isBackground && !rolling.skipped) {
      const secs = (durationMs / 1000).toFixed(1);
      const articleSummary = articles
        ? articles.skipped
          ? `articles skipped (${articles.skipReason ?? 'skipped'})`
          : `${articles.cached} article${articles.cached === 1 ? '' : 's'} cached${
              articles.failed > 0 ? `, ${articles.failed} failed` : ''
            }`
        : 'articles deferred (time budget)';

      const message =
        `Background refresh: ${rolling.storiesFetched} new/updated ` +
        `thread${rolling.storiesFetched === 1 ? '' : 's'} ` +
        `(${rolling.storiesSkippedDelta} unchanged), ${articleSummary} (${secs}s)`;

      await syncJobsRepo
        .addLog(
          {
            level: rolling.errors > 0 ? 'warn' : 'info',
            message,
          },
          deps.db
        )
        .catch(() => {});
    }

    return {
      rolling,
      articles,
      aborted: controller.signal.aborted,
      durationMs,
    };
  } finally {
    controller.abort();
    await articlePass?.catch(() => {});
    if (budgetTimer !== null) {
      clearTimeout(budgetTimer);
    }
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function runIfRollingSyncDue(
  deps: SyncRuntimeDeps,
  options: { now?: number } = {}
): Promise<BackgroundSyncCycleResult | null> {
  const settings = deps.getSettings();
  if (settings.manualOfflineMode || settings.bgRefreshInterval === 'manual') {
    return null;
  }
  if (isFlightSyncRunning() || isRollingSyncRunning()) {
    return null;
  }

  const db = deps.db ?? getDb();
  const lastSyncAt = await metaRepo.getNumber(LAST_ROLLING_SYNC_META_KEY, 0, db);
  const net = await deps.getNetworkState();
  if (!isNetworkOnline(net)) {
    return null;
  }

  if (!isRollingSyncDue(lastSyncAt, settings.bgRefreshInterval, options.now)) {
    // The timestamp only covers threads. A background budget or process death
    // may have interrupted articles, or left a feed with only its headers.
    const feeds = settings.autoIncludeFeeds;
    const incomplete = await db.getFirstAsync<{ missing: number }>(
      `SELECT 1 AS missing FROM feed_items f JOIN stories s ON s.id = f.story_id
       WHERE f.feed_type IN (${feeds.map(() => '?').join(',')})
         AND f.rank <= ? AND s.comments_cached = 0 LIMIT 1`,
      [...feeds, settings.rollingDepth]
    );
    if (!incomplete) {
      await runRollingArticleCache(deps);
      return null;
    }
  }
  return await runBackgroundSyncCycle(deps, { isBackground: false });
}

export function ensureBackgroundTaskDefined(): void {
  if (
    taskDefined &&
    (typeof TaskManager.isTaskDefined !== 'function' ||
      TaskManager.isTaskDefined(CACHERNEWS_ROLLING_SYNC))
  ) {
    return;
  }
  try {
    if (typeof TaskManager.defineTask !== 'function') return;
    TaskManager.defineTask(CACHERNEWS_ROLLING_SYNC, async () => {
      const controller = new AbortController();
      let expirationSub: { remove?: () => void } | null = null;
      let resolvedDb: SyncRuntimeDeps['db'];

      try {
        if (typeof BackgroundTask.addExpirationListener === 'function') {
          try {
            expirationSub = BackgroundTask.addExpirationListener(() => {
              controller.abort();
            });
          } catch {
            // Expiration listener is iOS-only; safely ignore on Android/web
          }
        }

        const deps = depsProvider ? await depsProvider() : await createHeadlessBackgroundDeps();
        resolvedDb = deps.db;

        await runBackgroundSyncCycle(deps, {
          isBackground: true,
          signal: controller.signal,
          maxDurationMs: BACKGROUND_SYNC_BUDGET_MS,
        });

        return BackgroundTask.BackgroundTaskResult.Success;
      } catch (err) {
        try {
          if (resolvedDb || isDbInitialized()) {
            const msg = err instanceof Error ? err.message : 'Background refresh failed';
            await syncJobsRepo.addLog(
              {
                level: 'error',
                message: `Background refresh failed: ${msg}`,
              },
              resolvedDb
            );
          }
        } catch {
          // Non-fatal if DB isn't available
        }
        return BackgroundTask.BackgroundTaskResult.Failed;
      } finally {
        try {
          expirationSub?.remove?.();
        } catch {
          // Ignore cleanup errors
        }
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
      await BackgroundTask.unregisterTaskAsync(CACHERNEWS_ROLLING_SYNC);
    }
  } catch {
    // Gracefully ignore when TaskManager/BackgroundTask is unavailable
  }
}

export async function registerBackgroundSyncTask(
  interval: SyncRuntimeSettings['bgRefreshInterval'],
  provider?: BackgroundSyncDepsProvider
): Promise<boolean> {
  if (provider !== undefined) {
    setBackgroundSyncDepsProvider(provider);
  }

  ensureBackgroundTaskDefined();

  const minimumInterval = intervalSettingToMinutes(interval);
  if (minimumInterval === null) {
    await unregisterBackgroundSyncTask();
    return false;
  }

  try {
    if (typeof TaskManager.isAvailableAsync === 'function') {
      const available = await TaskManager.isAvailableAsync();
      if (!available) return false;
    }

    const status = await BackgroundTask.getStatusAsync();
    if (status === BackgroundTask.BackgroundTaskStatus.Restricted) {
      return false;
    }

    const isRegistered = await TaskManager.isTaskRegisteredAsync(CACHERNEWS_ROLLING_SYNC);
    if (isRegistered) {
      const existingOptions =
        typeof TaskManager.getTaskOptionsAsync === 'function'
          ? await TaskManager.getTaskOptionsAsync<{ minimumInterval?: number }>(
              CACHERNEWS_ROLLING_SYNC
            )
          : null;

      if (existingOptions && existingOptions.minimumInterval === minimumInterval) {
        // Already registered with the same interval; avoid resetting the WorkManager schedule.
        return true;
      }

      // Interval changed (or migrating from legacy seconds-based registration):
      // unregister first because BackgroundTask.registerTaskAsync is a no-op if already registered.
      await BackgroundTask.unregisterTaskAsync(CACHERNEWS_ROLLING_SYNC);
    }

    await BackgroundTask.registerTaskAsync(CACHERNEWS_ROLLING_SYNC, {
      minimumInterval,
    });
    return true;
  } catch {
    return false;
  }
}
