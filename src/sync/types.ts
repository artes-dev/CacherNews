import type { DbExecutor, FeedType, SyncJobRecord } from '../db/types';
import type { FileStorageAdapter } from '../utils/fileStorage';

export interface SyncRuntimeSettings {
  manualOfflineMode: boolean;
  bgWifiOnly: boolean;
  outboxWifiOnly: boolean;
  rollingDepth: 50 | 100 | 200;
  flightSyncCount: 100 | 200 | 500;
  bgRefreshInterval: '30m' | '1h' | '3h' | 'manual';
  articleMode: 'reader' | 'reader_plus_raw';
  imageCaching: 'on' | 'thumbnails' | 'off';
  perArticleMaxMb: 2 | 5 | 10;
  requestTimeoutSec: 8 | 12 | 20;
  storageCapMb: 250 | 500 | 1024 | 0;
  autoIncludeFeeds: FeedType[];
}

export const DEFAULT_SYNC_SETTINGS: SyncRuntimeSettings = {
  manualOfflineMode: false,
  bgWifiOnly: true,
  outboxWifiOnly: false,
  rollingDepth: 100,
  flightSyncCount: 100,
  bgRefreshInterval: '1h',
  articleMode: 'reader_plus_raw',
  imageCaching: 'thumbnails',
  perArticleMaxMb: 5,
  requestTimeoutSec: 12,
  storageCapMb: 500,
  autoIncludeFeeds: ['top'],
};

export interface NetworkSnapshot {
  isConnected: boolean;
  isInternetReachable: boolean | null;
  type: 'wifi' | 'cellular' | 'none' | 'unknown' | 'ethernet' | 'other' | string;
}

export interface ExtractorOptions {
  articleMode: 'reader' | 'reader_plus_raw';
  imageCaching: 'on' | 'thumbnails' | 'off';
  perArticleMaxBytes: number;
  timeoutMs: number;
  userAgent?: string;
  onProgress?: (progress: number) => void;
}

export interface SyncRuntimeDeps {
  db?: DbExecutor;
  fileStorage: FileStorageAdapter;
  getSettings: () => SyncRuntimeSettings;
  getNetworkState: () => NetworkSnapshot | Promise<NetworkSnapshot>;
  getAuthCookie: () => Promise<string | null>;
  getUsername?: () => string | null;
  onProgress?: (job: SyncJobRecord) => void;
  onToast?: (message: string) => void;
  onAuthExpired?: () => void;
  onRollingSyncStateChange?: (syncing: boolean) => void;
  onOutboxFlushStateChange?: (flushing: boolean) => void;
  onStoryProgress?: (storyId: number, progress: number | null) => void;
}

export interface RollingSyncOptions {
  limit?: 50 | 100 | 200;
  feeds?: FeedType[];
  force?: boolean;
  isBackground?: boolean;
  signal?: AbortSignal;
  maxDurationMs?: number;
}

export interface RollingSyncResult {
  skipped: boolean;
  skipReason?: 'offline' | 'manual_offline' | 'wifi_required' | 'flight_active';
  feedsSynced: FeedType[];
  storiesTotal: number;
  storiesFetched: number;
  storiesSkippedDelta: number;
  commentsSynced: number;
  prunedCount: number;
  errors: number;
  durationMs: number;
}

export interface FlightSyncSummary {
  jobId: string;
  status: SyncJobRecord['status'];
  threads: number;
  articlesCached: number;
  skipped: number;
  failed: number;
  totalMb: number;
  bytesDownloaded: number;
  storageCapReached: boolean;
}

export interface FlushResult {
  skipped: boolean;
  skipReason?: 'offline' | 'manual_offline' | 'wifi_required' | 'empty';
  processed: number;
  syncedVotes: number;
  syncedComments: number;
  failed: number;
  authFailed: number;
  reconciled: Array<{ tempId: number; serverId?: number; storyId: number }>;
}

export function isNetworkOnline(net: NetworkSnapshot): boolean {
  return net.isConnected && net.isInternetReachable !== false;
}

export function isEffectivelyOnline(
  net: NetworkSnapshot,
  settings: Pick<SyncRuntimeSettings, 'manualOfflineMode'>
): boolean {
  return !settings.manualOfflineMode && isNetworkOnline(net);
}
