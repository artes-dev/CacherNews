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
  toastMessage: string | null;
  toastId: number;
  isStatusSheetOpen: boolean;

  setRollingSyncing: (syncing: boolean) => void;
  setOutboxFlushing: (flushing: boolean) => void;
  setActiveFlightJob: (job: SyncJobRecord | null) => void;
  setLastSummary: (summary: FlightSyncSummary | null) => void;
  setLastRollingSyncAt: (timestamp: number | null) => void;
  showToast: (message: string) => void;
  dismissToast: () => void;
  setStatusSheetOpen: (open: boolean) => void;
  hydrateSyncState: (db?: DbExecutor) => Promise<void>;
}

export const useSyncStore = create<SyncStoreState>((set) => ({
  isRollingSyncing: false,
  isOutboxFlushing: false,
  activeFlightJob: null,
  lastSummary: null,
  lastRollingSyncAt: null,
  toastMessage: null,
  toastId: 0,
  isStatusSheetOpen: false,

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

  async hydrateSyncState(db?: DbExecutor): Promise<void> {
    const resolvedDb = db ?? getDb();
    try {
      const [latestJob, lastSyncAt] = await Promise.all([
        syncJobsRepo.getActiveOrLatestJob('flight', resolvedDb),
        metaRepo.getNumber(LAST_ROLLING_SYNC_META_KEY, 0, resolvedDb),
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
          store.setLastRollingSyncAt(Date.now());
        }
      }),
    onOutboxFlushStateChange:
      overrides?.onOutboxFlushStateChange ??
      ((flushing) => {
        useSyncStore.getState().setOutboxFlushing(flushing);
      }),
  };
}
