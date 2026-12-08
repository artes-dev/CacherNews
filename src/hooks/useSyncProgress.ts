import { useCallback, useEffect } from 'react';
import type { SyncJobRecord } from '@/db/types';
import { useSyncStore } from '@/store/syncStore';
import type { FlightSyncSummary } from '@/sync/types';
import { useDbSubscription } from './useDbSubscription';

export interface SyncProgressState {
  isRollingSyncing: boolean;
  isOutboxFlushing: boolean;
  isAnySyncActive: boolean;
  activeFlightJob: SyncJobRecord | null;
  lastSummary: FlightSyncSummary | null;
  lastRollingSyncAt: number | null;
  progressFraction: number;
}

export function useSyncProgress(): SyncProgressState {
  const isRollingSyncing = useSyncStore((s) => s.isRollingSyncing);
  const isOutboxFlushing = useSyncStore((s) => s.isOutboxFlushing);
  const activeFlightJob = useSyncStore((s) => s.activeFlightJob);
  const lastSummary = useSyncStore((s) => s.lastSummary);
  const lastRollingSyncAt = useSyncStore((s) => s.lastRollingSyncAt);
  const hydrateSyncState = useSyncStore((s) => s.hydrateSyncState);

  useEffect(() => {
    void hydrateSyncState();
  }, [hydrateSyncState]);

  const handleDbSyncUpdate = useCallback(() => {
    void hydrateSyncState();
  }, [hydrateSyncState]);

  useDbSubscription(['sync_jobs'], handleDbSyncUpdate);

  let progressFraction = 0;
  if (activeFlightJob) {
    if (activeFlightJob.stage === 'done' || activeFlightJob.status === 'completed') {
      progressFraction = 1;
    } else if (activeFlightJob.stage === 'websites' && activeFlightJob.total_articles > 0) {
      const done =
        activeFlightJob.completed_articles +
        activeFlightJob.failed_articles +
        activeFlightJob.skipped_articles;
      progressFraction = 0.4 + 0.6 * Math.min(1, done / activeFlightJob.total_articles);
    } else if (activeFlightJob.total_stories > 0) {
      progressFraction =
        0.4 * Math.min(1, activeFlightJob.completed_stories / activeFlightJob.total_stories);
    }
  }

  return {
    isRollingSyncing,
    isOutboxFlushing,
    isAnySyncActive:
      isRollingSyncing ||
      isOutboxFlushing ||
      activeFlightJob?.status === 'running',
    activeFlightJob,
    lastSummary,
    lastRollingSyncAt,
    progressFraction,
  };
}
