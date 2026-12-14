import NetInfo from '@react-native-community/netinfo';
import { create } from 'zustand';
import { getDb } from '@/db/client';
import { metaRepo, syncJobsRepo } from '@/db/repositories';
import type { DbExecutor, SyncJobRecord } from '@/db/types';
import { LAST_ROLLING_SYNC_META_KEY } from '@/sync/rollingSync';
import type { FlightSyncSummary, NetworkSnapshot, SyncRuntimeDeps } from '@/sync/types';
import { ExpoFileStorageAdapter, type FileStorageAdapter } from '@/utils/fileStorage';
import { useSessionStore } from './sessionStore';
import { extractSyncRuntimeSettings, useSettingsStore } from './settingsStore';

export const ONBOARDING_SEEN_META_KEY = 'onboarding_v1_seen';

let sharedFileStorage: FileStorageAdapter | null = null;

export function getSharedFileStorage(): FileStorageAdapter {
  if (!sharedFileStorage) {
    sharedFileStorage = new ExpoFileStorageAdapter();
  }
  return sharedFileStorage;
}

export function jobToFlightSummary(job: SyncJobRecord): FlightSyncSummary {
  const totalMb = Number((job.bytes_downloaded / (1024 * 1024)).toFixed(2));
  return {
    jobId: job.id,
    status: job.status,
    threads: job.completed_stories,
    articlesCached: job.completed_articles,
    skipped: job.skipped_articles,
    failed: job.failed_articles,
    totalMb,
    bytesDownloaded: job.bytes_downloaded,
    storageCapReached: false,
  };
}

export interface SyncStoreState {
  isRollingSyncing: boolean;
  isOutboxFlushing: boolean;
  activeFlightJob: SyncJobRecord | null;
  lastSummary: FlightSyncSummary | null;
  lastRollingSyncAt: number | null;
  storyCacheProgress: Record<number, number>;
  toastMessage: string | null;
  toastId: number;
  isStatusSheetOpen: boolean;
  isOnboardingOpen: boolean;

  setRollingSyncing: (syncing: boolean) => void;
  setOutboxFlushing: (flushing: boolean) => void;
  setActiveFlightJob: (job: SyncJobRecord | null) => void;
  setLastSummary: (summary: FlightSyncSummary | null) => void;
  setLastRollingSyncAt: (timestamp: number | null) => void;
  setStoryCacheProgress: (storyId: number, progress: number) => void;
  clearStoryCacheProgress: (storyId: number) => void;
  showToast: (message: string) => void;
  dismissToast: () => void;
  setStatusSheetOpen: (open: boolean) => void;
  setOnboardingOpen: (open: boolean) => void;
  dismissOnboarding: (db?: DbExecutor) => Promise<void>;
  hydrateSyncState: (db?: DbExecutor) => Promise<void>;
}

export const useSyncStore = create<SyncStoreState>((set) => ({
  isRollingSyncing: false,
  isOutboxFlushing: false,
  activeFlightJob: null,
  lastSummary: null,
  lastRollingSyncAt: null,
  storyCacheProgress: {},
  toastMessage: null,
  toastId: 0,
  isStatusSheetOpen: false,
  isOnboardingOpen: false,

  setRollingSyncing(syncing: boolean): void {
    set({ isRollingSyncing: syncing });
  },

  setOutboxFlushing(flushing: boolean): void {
    set({ isOutboxFlushing: flushing });
  },

  setActiveFlightJob(job: SyncJobRecord | null): void {
    set((state) => ({
      activeFlightJob: job,
      lastSummary:
        job && (job.status === 'completed' || job.status === 'cancelled' || job.status === 'failed')
          ? jobToFlightSummary(job)
          : state.lastSummary,
    }));
  },

  setLastSummary(summary: FlightSyncSummary | null): void {
    set({ lastSummary: summary });
  },

  setLastRollingSyncAt(timestamp: number | null): void {
    set({ lastRollingSyncAt: timestamp });
  },

  setStoryCacheProgress(storyId: number, progress: number): void {
    const clamped = Math.round(Math.max(0.05, Math.min(1, progress)) * 100) / 100;
    set((state) => {
      if (state.storyCacheProgress[storyId] === clamped) return state;
      return {
        storyCacheProgress: {
          ...state.storyCacheProgress,
          [storyId]: clamped,
        },
      };
    });
  },

  clearStoryCacheProgress(storyId: number): void {
    set((state) => {
      if (!(storyId in state.storyCacheProgress)) return state;
      const next = { ...state.storyCacheProgress };
      delete next[storyId];
      return { storyCacheProgress: next };
    });
  },

  showToast(message: string): void {
    set((state) => ({
      toastMessage: message,
      toastId: state.toastId + 1,
    }));
  },

  dismissToast(): void {
    set({ toastMessage: null });
  },

  setStatusSheetOpen(open: boolean): void {
    set({ isStatusSheetOpen: open });
  },

  setOnboardingOpen(open: boolean): void {
    set({ isOnboardingOpen: open });
  },

  async dismissOnboarding(db?: DbExecutor): Promise<void> {
    set({ isOnboardingOpen: false });
    try {
      await metaRepo.set(ONBOARDING_SEEN_META_KEY, '1', db ?? getDb());
    } catch {
      // Non-fatal persistence failure
    }
  },

  async hydrateSyncState(db?: DbExecutor): Promise<void> {
    const resolvedDb = db ?? getDb();
    try {
      const [latestJob, lastSyncAt, onboardingSeen] = await Promise.all([
        syncJobsRepo.getActiveOrLatestJob('flight', resolvedDb),
        metaRepo.getNumber(LAST_ROLLING_SYNC_META_KEY, 0, resolvedDb),
        metaRepo.get(ONBOARDING_SEEN_META_KEY, resolvedDb),
      ]);
      set({
        activeFlightJob: latestJob,
        lastSummary:
          latestJob &&
          (latestJob.status === 'completed' ||
            latestJob.status === 'cancelled' ||
            latestJob.status === 'failed')
            ? jobToFlightSummary(latestJob)
            : null,
        lastRollingSyncAt: lastSyncAt > 0 ? lastSyncAt : null,
        isOnboardingOpen: onboardingSeen !== '1',
      });
    } catch {
      // Non-fatal on hydration
    }
  },
}));

export async function fetchCurrentNetworkSnapshot(): Promise<NetworkSnapshot> {
  try {
    const state = await NetInfo.fetch();
    return {
      isConnected: Boolean(state.isConnected),
      isInternetReachable: state.isInternetReachable ?? null,
      type: state.type ?? 'unknown',
    };
  } catch {
    return {
      isConnected: false,
      isInternetReachable: false,
      type: 'unknown',
    };
  }
}

export function buildSyncRuntimeDeps(overrides?: Partial<SyncRuntimeDeps>): SyncRuntimeDeps {
  return {
    db: overrides?.db,
    fileStorage: overrides?.fileStorage ?? getSharedFileStorage(),
    getSettings:
      overrides?.getSettings ??
      (() => extractSyncRuntimeSettings(useSettingsStore.getState().settings)),
    getNetworkState: overrides?.getNetworkState ?? fetchCurrentNetworkSnapshot,
    getAuthCookie:
      overrides?.getAuthCookie ?? (() => useSessionStore.getState().getCookie()),
    getUsername:
      overrides?.getUsername ?? (() => useSessionStore.getState().username),
    onProgress:
      overrides?.onProgress ??
      ((job) => {
        useSyncStore.getState().setActiveFlightJob(job);
      }),
    onToast:
      overrides?.onToast ??
      ((message) => {
        useSyncStore.getState().showToast(message);
      }),
    onAuthExpired:
      overrides?.onAuthExpired ??
      (() => {
        useSessionStore.getState().markSessionExpired();
        useSyncStore.getState().showToast('HN session expired — sign in again to sync queued actions');
      }),
    onRollingSyncStateChange:
      overrides?.onRollingSyncStateChange ??
      ((syncing) => {
        const store = useSyncStore.getState();
        store.setRollingSyncing(syncing);
        if (!syncing) {
          void metaRepo
            .getNumber(LAST_ROLLING_SYNC_META_KEY, 0, overrides?.db)
            .then((ts) => {
              if (ts > 0) {
                store.setLastRollingSyncAt(ts);
              }
            })
            .catch(() => {});
        }
      }),
    onOutboxFlushStateChange:
      overrides?.onOutboxFlushStateChange ??
      ((flushing) => {
        useSyncStore.getState().setOutboxFlushing(flushing);
      }),
    onStoryProgress:
      overrides?.onStoryProgress ??
      ((storyId, progress) => {
        const store = useSyncStore.getState();
        if (progress === null) {
          store.clearStoryCacheProgress(storyId);
        } else {
          store.setStoryCacheProgress(storyId, progress);
        }
      }),
  };
}
