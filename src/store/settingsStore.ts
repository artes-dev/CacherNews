import { create } from 'zustand';
import { getDb } from '@/db/client';
import { metaRepo } from '@/db/repositories';
import type { DbExecutor, FeedType } from '@/db/types';
import type { SyncRuntimeSettings } from '@/sync/types';
import type { AccentId, ThemeId } from '@/theme/tokens';
import { clampTypeScale, type ReaderFontFamily, type ReaderLineHeight } from '@/theme/typography';

export const SETTINGS_META_KEY = 'settings_v1';

export type ListDensity = 'compact' | 'comfortable' | 'spacious';
export type SplitRatio = '35/65' | '40/60' | '45/55';
export type DefaultTapBehavior = 'comments' | 'article' | 'smart_split';
export type FabHandedness = 'left' | 'right';

export interface AppSettings extends SyncRuntimeSettings {
  // 3. Appearance & Theme
  themeId: ThemeId;
  accentId: AccentId;
  listDensity: ListDensity;
  showMetadataPills: boolean;
  showDomainBadges: boolean;
  showCacheIcons: boolean;

  // 4. Typography & Reading
  typeScale: number;
  readerFontFamily: ReaderFontFamily;
  readerLineHeight: ReaderLineHeight;
  defaultTapBehavior: DefaultTapBehavior;

  // 5. Foldable & Navigation
  dualPaneEnabled: boolean;
  splitRatio: SplitRatio;
  sideBySideEnabled: boolean;
  defaultCollapseDepth: number;
  showThreadFab: boolean;
  fabHandedness: FabHandedness;
}

export const DEFAULT_SETTINGS: AppSettings = {
  // 1. Connection & Account
  outboxWifiOnly: false,
  manualOfflineMode: false,

  // 2. Offline & Flight Cache
  rollingDepth: 100,
  flightSyncCount: 100,
  bgRefreshInterval: '1h',
  bgWifiOnly: true,
  articleMode: 'reader_plus_raw',
  imageCaching: 'thumbnails',
  perArticleMaxMb: 5,
  requestTimeoutSec: 12,
  storageCapMb: 500,
  autoIncludeFeeds: ['top'],

  // 3. Appearance & Theme
  themeId: 'light',
  accentId: 'orange',
  listDensity: 'comfortable',
  showMetadataPills: true,
  showDomainBadges: true,
  showCacheIcons: true,

  // 4. Typography & Reading
  typeScale: 1.0,
  readerFontFamily: 'serif',
  readerLineHeight: 'comfortable',
  defaultTapBehavior: 'smart_split',

  // 5. Foldable & Navigation
  dualPaneEnabled: true,
  splitRatio: '40/60',
  sideBySideEnabled: true,
  defaultCollapseDepth: 0,
  showThreadFab: true,
  fabHandedness: 'right',
};

const VALID_FEED_TYPES = new Set<FeedType>(['top', 'new', 'best', 'ask', 'show', 'jobs']);

function sanitizeSettings(raw: Partial<AppSettings> | null | undefined): AppSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SETTINGS };
  }

  const autoIncludeFeeds = Array.isArray(raw.autoIncludeFeeds)
    ? raw.autoIncludeFeeds.filter((f): f is FeedType => VALID_FEED_TYPES.has(f))
    : DEFAULT_SETTINGS.autoIncludeFeeds;

  return {
    outboxWifiOnly:
      typeof raw.outboxWifiOnly === 'boolean'
        ? raw.outboxWifiOnly
        : DEFAULT_SETTINGS.outboxWifiOnly,
    manualOfflineMode:
      typeof raw.manualOfflineMode === 'boolean'
        ? raw.manualOfflineMode
        : DEFAULT_SETTINGS.manualOfflineMode,
    rollingDepth:
      raw.rollingDepth === 50 || raw.rollingDepth === 100 || raw.rollingDepth === 200
        ? raw.rollingDepth
        : DEFAULT_SETTINGS.rollingDepth,
    flightSyncCount:
      raw.flightSyncCount === 100 || raw.flightSyncCount === 200 || raw.flightSyncCount === 500
        ? raw.flightSyncCount
        : DEFAULT_SETTINGS.flightSyncCount,
    bgRefreshInterval:
      raw.bgRefreshInterval === '30m' ||
      raw.bgRefreshInterval === '1h' ||
      raw.bgRefreshInterval === '3h' ||
      raw.bgRefreshInterval === 'manual'
        ? raw.bgRefreshInterval
        : DEFAULT_SETTINGS.bgRefreshInterval,
    bgWifiOnly: typeof raw.bgWifiOnly === 'boolean' ? raw.bgWifiOnly : DEFAULT_SETTINGS.bgWifiOnly,
    articleMode:
      raw.articleMode === 'reader' || raw.articleMode === 'reader_plus_raw'
        ? raw.articleMode
        : DEFAULT_SETTINGS.articleMode,
    imageCaching:
      raw.imageCaching === 'on' ||
      raw.imageCaching === 'thumbnails' ||
      raw.imageCaching === 'off'
        ? raw.imageCaching
        : DEFAULT_SETTINGS.imageCaching,
    perArticleMaxMb:
      raw.perArticleMaxMb === 2 || raw.perArticleMaxMb === 5 || raw.perArticleMaxMb === 10
        ? raw.perArticleMaxMb
        : DEFAULT_SETTINGS.perArticleMaxMb,
    requestTimeoutSec:
      raw.requestTimeoutSec === 8 || raw.requestTimeoutSec === 12 || raw.requestTimeoutSec === 20
        ? raw.requestTimeoutSec
        : DEFAULT_SETTINGS.requestTimeoutSec,
    storageCapMb:
      raw.storageCapMb === 250 ||
      raw.storageCapMb === 500 ||
      raw.storageCapMb === 1024 ||
      raw.storageCapMb === 0
        ? raw.storageCapMb
        : DEFAULT_SETTINGS.storageCapMb,
    autoIncludeFeeds: autoIncludeFeeds.length > 0 ? [...new Set(autoIncludeFeeds)] : ['top'],

    themeId:
      raw.themeId === 'light' ||
      raw.themeId === 'sepia' ||
      raw.themeId === 'dark' ||
      raw.themeId === 'oled' ||
      raw.themeId === 'system'
        ? raw.themeId
        : DEFAULT_SETTINGS.themeId,
    accentId:
      raw.accentId === 'orange' ||
      raw.accentId === 'rust' ||
      raw.accentId === 'indigo' ||
      raw.accentId === 'emerald'
        ? raw.accentId
        : DEFAULT_SETTINGS.accentId,
    listDensity:
      raw.listDensity === 'compact' ||
      raw.listDensity === 'comfortable' ||
      raw.listDensity === 'spacious'
        ? raw.listDensity
        : DEFAULT_SETTINGS.listDensity,
    showMetadataPills:
      typeof raw.showMetadataPills === 'boolean'
        ? raw.showMetadataPills
        : DEFAULT_SETTINGS.showMetadataPills,
    showDomainBadges:
      typeof raw.showDomainBadges === 'boolean'
        ? raw.showDomainBadges
        : DEFAULT_SETTINGS.showDomainBadges,
    showCacheIcons:
      typeof raw.showCacheIcons === 'boolean'
        ? raw.showCacheIcons
        : DEFAULT_SETTINGS.showCacheIcons,

    typeScale:
      typeof raw.typeScale === 'number'
        ? clampTypeScale(raw.typeScale)
        : DEFAULT_SETTINGS.typeScale,
    readerFontFamily:
      raw.readerFontFamily === 'sans' ||
      raw.readerFontFamily === 'serif' ||
      raw.readerFontFamily === 'mono'
        ? raw.readerFontFamily
        : DEFAULT_SETTINGS.readerFontFamily,
    readerLineHeight:
      raw.readerLineHeight === 'compact' ||
      raw.readerLineHeight === 'comfortable' ||
      raw.readerLineHeight === 'relaxed'
        ? raw.readerLineHeight
        : DEFAULT_SETTINGS.readerLineHeight,
    defaultTapBehavior:
      raw.defaultTapBehavior === 'comments' ||
      raw.defaultTapBehavior === 'article' ||
      raw.defaultTapBehavior === 'smart_split'
        ? raw.defaultTapBehavior
        : DEFAULT_SETTINGS.defaultTapBehavior,

    dualPaneEnabled:
      typeof raw.dualPaneEnabled === 'boolean'
        ? raw.dualPaneEnabled
        : DEFAULT_SETTINGS.dualPaneEnabled,
    splitRatio:
      raw.splitRatio === '35/65' ||
      raw.splitRatio === '40/60' ||
      raw.splitRatio === '45/55'
        ? raw.splitRatio
        : DEFAULT_SETTINGS.splitRatio,
    sideBySideEnabled:
      typeof raw.sideBySideEnabled === 'boolean'
        ? raw.sideBySideEnabled
        : DEFAULT_SETTINGS.sideBySideEnabled,
    defaultCollapseDepth:
      typeof raw.defaultCollapseDepth === 'number' &&
      Number.isFinite(raw.defaultCollapseDepth) &&
      raw.defaultCollapseDepth >= 0
        ? Math.floor(raw.defaultCollapseDepth)
        : DEFAULT_SETTINGS.defaultCollapseDepth,
    showThreadFab:
      typeof raw.showThreadFab === 'boolean'
        ? raw.showThreadFab
        : DEFAULT_SETTINGS.showThreadFab,
    fabHandedness:
      raw.fabHandedness === 'left' || raw.fabHandedness === 'right'
        ? raw.fabHandedness
        : DEFAULT_SETTINGS.fabHandedness,
  };
}

export interface SettingsStoreState {
  settings: AppSettings;
  hydrated: boolean;
  hydrateSettings: (db?: DbExecutor) => Promise<AppSettings>;
  updateSettings: (patch: Partial<AppSettings>, db?: DbExecutor) => Promise<AppSettings>;
  resetSettings: (db?: DbExecutor) => Promise<AppSettings>;
}

let persistChain: Promise<void> = Promise.resolve();

async function persistSettings(settings: AppSettings, db?: DbExecutor): Promise<void> {
  persistChain = persistChain
    .catch(() => {})
    .then(async () => {
      await metaRepo.setJson(SETTINGS_META_KEY, settings, db ?? getDb());
    });
  await persistChain;
}

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  settings: { ...DEFAULT_SETTINGS },
  hydrated: false,

  async hydrateSettings(db?: DbExecutor): Promise<AppSettings> {
    try {
      const stored = await metaRepo.getJson<Partial<AppSettings> | null>(
        SETTINGS_META_KEY,
        null,
        db ?? getDb()
      );
      const next = sanitizeSettings(stored);
      set({ settings: next, hydrated: true });
      return next;
    } catch {
      set({ settings: { ...DEFAULT_SETTINGS }, hydrated: true });
      return get().settings;
    }
  },

  async updateSettings(patch: Partial<AppSettings>, db?: DbExecutor): Promise<AppSettings> {
    const merged = sanitizeSettings({ ...get().settings, ...patch });
    set({ settings: merged, hydrated: true });
    await persistSettings(merged, db);
    return merged;
  },

  async resetSettings(db?: DbExecutor): Promise<AppSettings> {
    const next = { ...DEFAULT_SETTINGS };
    set({ settings: next, hydrated: true });
    await persistSettings(next, db);
    return next;
  },
}));

export function extractSyncRuntimeSettings(settings: AppSettings): SyncRuntimeSettings {
  return {
    manualOfflineMode: settings.manualOfflineMode,
    bgWifiOnly: settings.bgWifiOnly,
    outboxWifiOnly: settings.outboxWifiOnly,
    rollingDepth: settings.rollingDepth,
    flightSyncCount: settings.flightSyncCount,
    bgRefreshInterval: settings.bgRefreshInterval,
    articleMode: settings.articleMode,
    imageCaching: settings.imageCaching,
    perArticleMaxMb: settings.perArticleMaxMb,
    requestTimeoutSec: settings.requestTimeoutSec,
    storageCapMb: settings.storageCapMb,
    autoIncludeFeeds: settings.autoIncludeFeeds,
  };
}
