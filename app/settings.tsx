import { Ionicons } from '@expo/vector-icons';
import Slider from '@react-native-community/slider';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  useColorScheme,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SplitLayout } from '@/components/SplitLayout';
import { StatusDot } from '@/components/StatusDot';
import { APP_CONTACT } from '@/constants/contact';
import { getDb } from '@/db/client';
import { emitDbChange } from '@/db/eventBus';
import { CURRENT_SCHEMA_VERSION } from '@/db/migrations';
import { articlesRepo, metaRepo, outboxRepo, storiesRepo, syncJobsRepo } from '@/db/repositories';
import type { FeedType, StorageStats, SyncLogRecord } from '@/db/types';
import { useDbSubscription } from '@/hooks/useDbSubscription';
import { useFoldableLayout } from '@/hooks/useFoldableLayout';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useNavigationStore } from '@/store/navigationStore';
import { useSessionStore } from '@/store/sessionStore';
import {
  type DefaultTapBehavior,
  type FabHandedness,
  type ListDensity,
  type SplitRatio,
  useSettingsStore,
} from '@/store/settingsStore';
import { buildSyncRuntimeDeps, getSharedFileStorage, useSyncStore } from '@/store/syncStore';
import { flushOutbox } from '@/sync/outboxFlusher';
import { LAST_ROLLING_SYNC_META_KEY } from '@/sync/rollingSync';
import {
  ACCENT_PALETTES,
  THEME_OPTIONS,
  resolveThemeTokens,
  type AccentId,
  type ThemeId,
} from '@/theme/tokens';
import {
  TYPE_SCALE_MAX,
  TYPE_SCALE_MIN,
  TYPE_SIZE_PRESETS,
  clampTypeScale,
  getNearestTypePreset,
  stepTypeScale,
  type ReaderFontFamily,
  type ReaderLineHeight,
} from '@/theme/typography';
import { formatBytes, formatTimestamp } from '@/utils/timeFormat';

type SettingsCategoryId =
  | 'connection'
  | 'offline'
  | 'appearance'
  | 'typography'
  | 'foldable'
  | 'storage'
  | 'contact'
  | 'about';

const CATEGORIES: ReadonlyArray<{
  id: SettingsCategoryId;
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
}> = [
  { id: 'connection', title: 'Connection & Account', icon: 'wifi-outline' },
  { id: 'offline', title: 'Offline & Flight Cache', icon: 'airplane-outline' },
  { id: 'appearance', title: 'Appearance & Theme', icon: 'color-palette-outline' },
  { id: 'typography', title: 'Typography & Reading', icon: 'text-outline' },
  { id: 'foldable', title: 'Foldable & Navigation', icon: 'tablet-landscape-outline' },
  { id: 'storage', title: 'Storage & Diagnostics', icon: 'server-outline' },
  { id: 'contact', title: 'Contact Us', icon: 'mail-outline' },
  { id: 'about', title: 'About', icon: 'information-circle-outline' },
];

const FEED_OPTIONS: ReadonlyArray<{ id: FeedType; label: string }> = [
  { id: 'top', label: 'Top' },
  { id: 'ask', label: 'Ask HN' },
  { id: 'show', label: 'Show HN' },
  { id: 'best', label: 'Best' },
  { id: 'new', label: 'New' },
  { id: 'jobs', label: 'Jobs' },
];

const OSS_LICENSES: ReadonlyArray<{ name: string; license: string }> = [
  { name: 'Expo SDK & Expo Router', license: 'MIT License' },
  { name: 'React & React Native', license: 'MIT License' },
  { name: '@shopify/flash-list', license: 'MIT License' },
  { name: 'expo-sqlite & SQLite FTS5', license: 'MIT / Public Domain' },
  { name: 'Zustand', license: 'MIT License' },
  { name: 'htmlparser2 & domutils', license: 'BSD-2-Clause License' },
  { name: 'react-native-gesture-handler & reanimated', license: 'MIT License' },
  { name: 'react-native-webview', license: 'MIT License' },
  { name: '@react-native-community/netinfo & slider', license: 'MIT License' },
];

export default function SettingsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const systemScheme = useColorScheme();
  const theme = useTheme();
  const type = useTypography();
  const layout = useFoldableLayout();
  const { isEffectivelyOnline } = useNetworkStatus();

  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const showToast = useSyncStore((s) => s.showToast);

  const username = useSessionStore((s) => s.username);
  const isAuthenticated = useSessionStore((s) => s.isAuthenticated);
  const sessionExpired = useSessionStore((s) => s.sessionExpired);
  const isLoggingIn = useSessionStore((s) => s.isLoggingIn);
  const loginError = useSessionStore((s) => s.loginError);
  const login = useSessionStore((s) => s.login);
  const logout = useSessionStore((s) => s.logout);
  const clearLoginError = useSessionStore((s) => s.clearLoginError);

  const setSelectedStoryId = useNavigationStore((s) => s.setSelectedStoryId);

  const [selectedCategory, setSelectedCategory] = useState<SettingsCategoryId>('connection');
  const [expandedCompact, setExpandedCompact] = useState<Record<SettingsCategoryId, boolean>>({
    connection: true,
    offline: false,
    appearance: false,
    typography: false,
    foldable: false,
    storage: false,
    contact: false,
    about: false,
  });

  // Login inputs
  const [hnUserInput, setHnUserInput] = useState('');
  const [hnPassInput, setHnPassInput] = useState('');

  // Outbox & Storage diagnostics state
  const [outboxCounts, setOutboxCounts] = useState({ votes: 0, comments: 0, failed: 0 });
  const [storageStats, setStorageStats] = useState<StorageStats>({
    storyCount: 0,
    commentCount: 0,
    cachedArticleCount: 0,
    failedArticleCount: 0,
    articleBytes: 0,
    imageBytes: 0,
    totalBytes: 0,
  });
  const [dbSizeBytes, setDbSizeBytes] = useState(0);
  const [availableDiskBytes, setAvailableDiskBytes] = useState<number | null>(null);
  const [syncLogs, setSyncLogs] = useState<SyncLogRecord[]>([]);
  const [purgeModalOpen, setPurgeModalOpen] = useState(false);
  const [preserveBookmarks, setPreserveBookmarks] = useState(true);
  const [purging, setPurging] = useState(false);
  const [licensesModalOpen, setLicensesModalOpen] = useState(false);

  const loadDiagnostics = useCallback(async () => {
    try {
      const db = getDb();
      const [outbox, storage, logs, freeSpace, pageRow] = await Promise.all([
        outboxRepo.getPendingCounts(db),
        articlesRepo.getStorageStats(db),
        syncJobsRepo.getRecentLogs(40, db),
        getSharedFileStorage().getAvailableDiskSpace(),
        db
          .getFirstAsync<{ db_bytes: number }>(
            `SELECT (page_count * page_size) AS db_bytes FROM pragma_page_count(), pragma_page_size()`
          )
          .catch(() => null),
      ]);
      setOutboxCounts(outbox);
      setStorageStats(storage);
      setSyncLogs(logs);
      setAvailableDiskBytes(freeSpace);
      setDbSizeBytes(pageRow?.db_bytes ?? 0);
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void loadDiagnostics();
  }, [loadDiagnostics]);

  useDbSubscription(
    ['outbox_queue', 'articles', 'stories', 'sync_jobs', 'bookmarks'],
    useCallback(() => {
      void loadDiagnostics();
    }, [loadDiagnostics])
  );

  const getCategorySummary = (id: SettingsCategoryId): string => {
    switch (id) {
      case 'connection': {
        const acct = isAuthenticated
          ? `@${username}${sessionExpired ? ' (expired)' : ''}`
          : 'Not signed in';
        return `${acct} • ${settings.manualOfflineMode ? 'Manual Offline' : 'Auto'}`;
      }
      case 'offline':
        return `${settings.rollingDepth} rolling • ${settings.flightSyncCount} flight • ${settings.bgRefreshInterval}`;
      case 'appearance': {
        const tLabel = THEME_OPTIONS.find((t) => t.id === settings.themeId)?.label ?? 'Light';
        return `${tLabel} • ${settings.listDensity}`;
      }
      case 'typography':
        return `${Math.round(settings.typeScale * 100)}% • ${settings.readerFontFamily} • ${settings.readerLineHeight}`;
      case 'foldable':
        return `${settings.dualPaneEnabled ? `Dual ${settings.splitRatio}` : 'Single pane'} • FAB ${settings.fabHandedness}`;
      case 'storage':
        return `${formatBytes(storageStats.totalBytes + dbSizeBytes)} used`;
      case 'contact':
        return `${APP_CONTACT.publisherName} • ${APP_CONTACT.email}`;
      case 'about':
        return `v${Constants.expoConfig?.version ?? '1.0.0'} • ${APP_CONTACT.publisherName}`;
    }
  };

  const handleLogin = async () => {
    clearLoginError();
    if (!isEffectivelyOnline) {
      Alert.alert('Offline', 'Connect to the internet to sign in to Hacker News.');
      return;
    }
    const res = await login(hnUserInput, hnPassInput);
    if (res.ok) {
      setHnPassInput('');
      showToast(`Signed in as ${hnUserInput.trim()}`);
      try {
        const allOutbox = await outboxRepo.listAll();
        for (const item of allOutbox) {
          if (
            item.status === 'failed' &&
            item.last_error &&
            /sign in required|session expired/i.test(item.last_error)
          ) {
            await outboxRepo.resetForRetry(item.id);
          }
        }
      } catch {
        // Non-fatal
      }
      void flushOutbox(buildSyncRuntimeDeps()).catch(() => {});
    }
  };

  const handleLogout = () => {
    Alert.alert('Sign Out', 'Sign out of your Hacker News account on this device?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign Out',
        style: 'destructive',
        onPress: () => {
          void logout().then(() => showToast('Signed out'));
        },
      },
    ]);
  };

  const handleToggleIncludeFeed = (feed: FeedType) => {
    const exists = settings.autoIncludeFeeds.includes(feed);
    if (exists && settings.autoIncludeFeeds.length <= 1) {
      showToast('At least one feed must remain selected');
      return;
    }
    const next = exists
      ? settings.autoIncludeFeeds.filter((f) => f !== feed)
      : [...settings.autoIncludeFeeds, feed];
    void updateSettings({ autoIncludeFeeds: next });
  };

  const handleClearArticles = () => {
    Alert.alert(
      'Clear Cached Articles?',
      'Remove extracted article HTML and raw snapshots for unbookmarked stories?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear Articles',
          style: 'destructive',
          onPress: () => {
            void articlesRepo
              .deleteArticles(undefined, true, getSharedFileStorage())
              .then((count) => {
                showToast(`Cleared ${count} cached article(s)`);
                void loadDiagnostics();
              });
          },
        },
      ]
    );
  };

  const handleClearImages = () => {
    Alert.alert(
      'Clear Image Cache?',
      'Remove locally cached article images for unbookmarked stories?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear Images',
          style: 'destructive',
          onPress: () => {
            void articlesRepo
              .clearImages(true, getSharedFileStorage())
              .then((count) => {
                showToast(`Cleared images for ${count} article(s)`);
                void loadDiagnostics();
              });
          },
        },
      ]
    );
  };

  const handleConfirmPurgeAll = async () => {
    setPurging(true);
    try {
      const db = getDb();
      const fileStorage = getSharedFileStorage();

      if (!preserveBookmarks) {
        await db.runAsync(`DELETE FROM bookmarks`);
        setSelectedStoryId(null);
      }

      await articlesRepo.deleteArticles(undefined, preserveBookmarks, fileStorage, db);
      await storiesRepo.pruneUnbookmarked(new Set(), fileStorage, db);

      if (!preserveBookmarks) {
        await db.withTransactionAsync(async (tx) => {
          await tx.runAsync(`DELETE FROM feed_items`);
          await tx.runAsync(`DELETE FROM users`);
          await tx.runAsync(`DELETE FROM sync_logs`);
          await tx.runAsync(`DELETE FROM sync_jobs`);
        });
        await metaRepo.delete(LAST_ROLLING_SYNC_META_KEY, db);
        emitDbChange(['sync_jobs', 'feed_items', 'users', 'meta']);
        useSyncStore.setState({
          activeFlightJob: null,
          lastSummary: null,
          lastRollingSyncAt: null,
        });
      } else {
        await db.runAsync(`DELETE FROM sync_logs`);
      }

      setPurgeModalOpen(false);
      showToast(
        preserveBookmarks
          ? 'Purged offline cache (bookmarks preserved)'
          : 'Purged all offline data'
      );
      await loadDiagnostics();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Purge failed');
    } finally {
      setPurging(false);
    }
  };

  // Reusable chip selector helper
  const renderSegmentedChips = <T extends string | number>(
    options: ReadonlyArray<{ value: T; label: string }>,
    current: T,
    onSelect: (value: T) => void
  ) => (
    <View style={styles.chipWrap}>
      {options.map((opt) => {
        const selected = current === opt.value;
        return (
          <Pressable
            key={String(opt.value)}
            onPress={() => onSelect(opt.value)}
            style={[
              styles.optionChip,
              {
                backgroundColor: selected ? theme.accentSoft : theme.surfaceSecondary,
                borderColor: selected ? theme.accent : theme.border,
              },
            ]}
          >
            <Text
              style={{
                color: selected ? theme.accent : theme.textPrimary,
                fontSize: type.sizes.caption,
                fontWeight: selected ? '700' : '500',
              }}
            >
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  const renderSettingRow = (
    title: string,
    summary: string,
    control: React.ReactNode
  ) => (
    <View style={[styles.settingBlock, { borderBottomColor: theme.border }]}>
      <View style={styles.settingTitleRow}>
        <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600', flex: 1 }}>
          {title}
        </Text>
        <Text style={{ color: theme.accent, fontSize: type.sizes.caption, fontWeight: '600' }}>
          {summary}
        </Text>
      </View>
      <View style={{ marginTop: 8 }}>{control}</View>
    </View>
  );

  const renderToggleRow = (
    title: string,
    subtitle: string,
    value: boolean,
    onValueChange: (val: boolean) => void
  ) => (
    <View style={[styles.toggleRow, { borderBottomColor: theme.border }]}>
      <View style={{ flex: 1, paddingRight: 12 }}>
        <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
          {title}
        </Text>
        <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, marginTop: 2 }}>
          {subtitle}
        </Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: theme.border, true: theme.accent }}
        thumbColor={theme.surface}
      />
    </View>
  );

  const renderCategoryContent = (catId: SettingsCategoryId) => {
    switch (catId) {
      case 'connection': {
        const pendingTotal = outboxCounts.votes + outboxCounts.comments;
        return (
          <View>
            {/* HN Account */}
            <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <Text style={[styles.cardHeader, { color: theme.textSecondary, fontSize: type.sizes.xs }]}>
                HACKER NEWS ACCOUNT
              </Text>
              {isAuthenticated && !sessionExpired ? (
                <View style={styles.accountRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700' }}>
                      @{username}
                    </Text>
                    <Text style={{ color: theme.statusOnline, fontSize: type.sizes.caption, marginTop: 2 }}>
                      Session active in SecureStore
                    </Text>
                  </View>
                  <Pressable
                    onPress={handleLogout}
                    style={[styles.dangerOutlineBtn, { borderColor: theme.danger, backgroundColor: theme.dangerSoft }]}
                  >
                    <Text style={{ color: theme.danger, fontSize: type.sizes.caption, fontWeight: '700' }}>
                      Sign Out
                    </Text>
                  </Pressable>
                </View>
              ) : (
                <View>
                  {sessionExpired && (
                    <Text style={{ color: theme.danger, fontSize: type.sizes.caption, fontWeight: '600', marginBottom: 8 }}>
                      Session expired. Sign in again to resume outbox syncing.
                    </Text>
                  )}
                  <TextInput
                    value={hnUserInput}
                    onChangeText={setHnUserInput}
                    placeholder="HN Username"
                    placeholderTextColor={theme.textMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[
                      styles.textInput,
                      {
                        backgroundColor: theme.surfaceSecondary,
                        borderColor: theme.border,
                        color: theme.textPrimary,
                        fontSize: type.sizes.body,
                      },
                    ]}
                  />
                  <TextInput
                    value={hnPassInput}
                    onChangeText={setHnPassInput}
                    placeholder="Password"
                    placeholderTextColor={theme.textMuted}
                    secureTextEntry
                    style={[
                      styles.textInput,
                      {
                        backgroundColor: theme.surfaceSecondary,
                        borderColor: theme.border,
                        color: theme.textPrimary,
                        fontSize: type.sizes.body,
                        marginTop: 8,
                      },
                    ]}
                  />
                  {loginError && (
                    <Text style={{ color: theme.danger, fontSize: type.sizes.caption, marginTop: 6 }}>
                      {loginError}
                    </Text>
                  )}
                  <Pressable
                    onPress={() => {
                      void handleLogin();
                    }}
                    disabled={isLoggingIn}
                    style={[styles.primaryBtn, { backgroundColor: theme.accent, marginTop: 10 }]}
                  >
                    {isLoggingIn ? (
                      <ActivityIndicator size="small" color={theme.accentText} />
                    ) : (
                      <Text style={{ color: theme.accentText, fontSize: type.sizes.meta, fontWeight: '700' }}>
                        Sign In to Hacker News
                      </Text>
                    )}
                  </Pressable>
                </View>
              )}
            </View>

            {/* Outbox Queue Manager shortcut */}
            <Pressable
              onPress={() => router.push('/outbox')}
              style={[styles.card, styles.linkRow, { backgroundColor: theme.surface, borderColor: theme.border }]}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                  Outbox Queue Manager
                </Text>
                <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, marginTop: 2 }}>
                  {pendingTotal} pending ({outboxCounts.votes} votes, {outboxCounts.comments} comments)
                  {outboxCounts.failed > 0 ? ` • ${outboxCounts.failed} failed` : ''}
                </Text>
              </View>
              {(pendingTotal > 0 || outboxCounts.failed > 0) && (
                <View style={[styles.countBadge, { backgroundColor: outboxCounts.failed > 0 ? theme.danger : theme.accent }]}>
                  <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '800' }}>
                    {pendingTotal + outboxCounts.failed}
                  </Text>
                </View>
              )}
              <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
            </Pressable>

            <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              {renderSettingRow(
                'Auto-sync queued actions',
                settings.outboxWifiOnly ? 'Wi-Fi only' : 'Immediately',
                renderSegmentedChips(
                  [
                    { value: 'immediate', label: 'Immediately' },
                    { value: 'wifi', label: 'Wi-Fi only' },
                  ],
                  settings.outboxWifiOnly ? 'wifi' : 'immediate',
                  (val) => {
                    void updateSettings({ outboxWifiOnly: val === 'wifi' });
                  }
                )
              )}

              {renderToggleRow(
                'Manual Offline Mode',
                'Block all network requests and serve purely from local SQLite cache',
                settings.manualOfflineMode,
                (val) => {
                  void updateSettings({ manualOfflineMode: val }).then(() => {
                    if (!val) {
                      void flushOutbox(buildSyncRuntimeDeps()).catch(() => {});
                    }
                  });
                }
              )}
            </View>
          </View>
        );
      }

      case 'offline':
        return (
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            {renderSettingRow(
              'Rolling cache depth',
              `${settings.rollingDepth} threads`,
              renderSegmentedChips<50 | 100 | 200>(
                [
                  { value: 50, label: '50' },
                  { value: 100, label: '100' },
                  { value: 200, label: '200' },
                ],
                settings.rollingDepth,
                (val) => {
                  void updateSettings({ rollingDepth: val });
                }
              )
            )}

            {renderSettingRow(
              'Flight Sync batch size',
              `${settings.flightSyncCount} stories`,
              renderSegmentedChips<100 | 200 | 500>(
                [
                  { value: 100, label: '100' },
                  { value: 200, label: '200' },
                  { value: 500, label: '500' },
                ],
                settings.flightSyncCount,
                (val) => {
                  void updateSettings({ flightSyncCount: val });
                }
              )
            )}

            {renderSettingRow(
              'Background auto-refresh',
              settings.bgRefreshInterval === 'manual' ? 'Manual' : `Every ${settings.bgRefreshInterval}`,
              renderSegmentedChips<'30m' | '1h' | '3h' | 'manual'>(
                [
                  { value: '30m', label: '30m' },
                  { value: '1h', label: '1h' },
                  { value: '3h', label: '3h' },
                  { value: 'manual', label: 'Manual' },
                ],
                settings.bgRefreshInterval,
                (val) => {
                  void updateSettings({ bgRefreshInterval: val });
                }
              )
            )}

            {renderToggleRow(
              'Background sync on Wi-Fi only',
              'Skip scheduled background refresh on cellular data',
              settings.bgWifiOnly,
              (val) => {
                void updateSettings({ bgWifiOnly: val });
              }
            )}

            {renderSettingRow(
              'Article storage mode',
              settings.articleMode === 'reader' ? 'Reader Mode' : 'Reader + Raw HTML',
              renderSegmentedChips<'reader' | 'reader_plus_raw'>(
                [
                  { value: 'reader', label: 'Reader Mode' },
                  { value: 'reader_plus_raw', label: 'Reader + Raw HTML' },
                ],
                settings.articleMode,
                (val) => {
                  void updateSettings({ articleMode: val });
                }
              )
            )}

            {renderSettingRow(
              'Image caching',
              settings.imageCaching === 'on'
                ? 'On'
                : settings.imageCaching === 'thumbnails'
                  ? 'Thumbnails only'
                  : 'Text only',
              renderSegmentedChips<'on' | 'thumbnails' | 'off'>(
                [
                  { value: 'on', label: 'On' },
                  { value: 'thumbnails', label: 'Thumbnails only' },
                  { value: 'off', label: 'Text only' },
                ],
                settings.imageCaching,
                (val) => {
                  void updateSettings({ imageCaching: val });
                }
              )
            )}

            {renderSettingRow(
              'Per-article size limit',
              `${settings.perArticleMaxMb} MB`,
              renderSegmentedChips<2 | 5 | 10>(
                [
                  { value: 2, label: '2 MB' },
                  { value: 5, label: '5 MB' },
                  { value: 10, label: '10 MB' },
                ],
                settings.perArticleMaxMb,
                (val) => {
                  void updateSettings({ perArticleMaxMb: val });
                }
              )
            )}

            {renderSettingRow(
              'Request timeout',
              `${settings.requestTimeoutSec}s`,
              renderSegmentedChips<8 | 12 | 20>(
                [
                  { value: 8, label: '8s' },
                  { value: 12, label: '12s' },
                  { value: 20, label: '20s' },
                ],
                settings.requestTimeoutSec,
                (val) => {
                  void updateSettings({ requestTimeoutSec: val });
                }
              )
            )}

            {renderSettingRow(
              'Total cache cap',
              settings.storageCapMb === 0
                ? 'Unlimited'
                : settings.storageCapMb === 1024
                  ? '1 GB'
                  : `${settings.storageCapMb} MB`,
              renderSegmentedChips<250 | 500 | 1024 | 0>(
                [
                  { value: 250, label: '250 MB' },
                  { value: 500, label: '500 MB' },
                  { value: 1024, label: '1 GB' },
                  { value: 0, label: 'Unlimited' },
                ],
                settings.storageCapMb,
                (val) => {
                  void updateSettings({ storageCapMb: val });
                }
              )
            )}

            <View style={[styles.settingBlock, { borderBottomWidth: 0 }]}>
              <View style={styles.settingTitleRow}>
                <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600', flex: 1 }}>
                  Auto-include feeds
                </Text>
                <Text style={{ color: theme.accent, fontSize: type.sizes.caption, fontWeight: '600' }}>
                  {settings.autoIncludeFeeds.length} selected
                </Text>
              </View>
              <View style={[styles.chipWrap, { marginTop: 8 }]}>
                {FEED_OPTIONS.map((opt) => {
                  const selected = settings.autoIncludeFeeds.includes(opt.id);
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => handleToggleIncludeFeed(opt.id)}
                      style={[
                        styles.optionChip,
                        {
                          backgroundColor: selected ? theme.accentSoft : theme.surfaceSecondary,
                          borderColor: selected ? theme.accent : theme.border,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: selected ? theme.accent : theme.textPrimary,
                          fontSize: type.sizes.caption,
                          fontWeight: selected ? '700' : '500',
                        }}
                      >
                        {selected ? '✓ ' : ''}
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>
        );

      case 'appearance':
        return (
          <View>
            <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <Text style={[styles.cardHeader, { color: theme.textSecondary, fontSize: type.sizes.xs }]}>
                THEME
              </Text>
              <View style={styles.themeGrid}>
                {THEME_OPTIONS.map((opt) => {
                  const selected = settings.themeId === opt.id;
                  const preview = resolveThemeTokens(opt.id, settings.accentId, systemScheme);
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => {
                        void updateSettings({ themeId: opt.id as ThemeId });
                      }}
                      style={[
                        styles.themeCard,
                        {
                          backgroundColor: preview.canvas,
                          borderColor: selected ? theme.accent : preview.border,
                          borderWidth: selected ? 2 : 1,
                        },
                      ]}
                    >
                      <View style={styles.swatchRow}>
                        <View style={[styles.swatch, { backgroundColor: preview.surface, borderColor: preview.border }]} />
                        <View style={[styles.swatch, { backgroundColor: preview.accent, borderColor: preview.accent }]} />
                      </View>
                      <Text style={{ color: preview.textPrimary, fontSize: type.sizes.meta, fontWeight: '700', marginTop: 6 }}>
                        {opt.label}
                        {opt.id === 'light' ? ' (Default)' : ''}
                      </Text>
                      <Text style={{ color: preview.textSecondary, fontSize: 11, marginTop: 2 }}>
                        {opt.description}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              {renderSettingRow(
                'Accent color',
                ACCENT_PALETTES[settings.accentId].label,
                <View style={styles.chipWrap}>
                  {(Object.keys(ACCENT_PALETTES) as AccentId[]).map((accId) => {
                    const pal = ACCENT_PALETTES[accId];
                    const selected = settings.accentId === accId;
                    return (
                      <Pressable
                        key={accId}
                        onPress={() => {
                          void updateSettings({ accentId: accId });
                        }}
                        style={[
                          styles.accentBtn,
                          {
                            backgroundColor: selected ? theme.accentSoft : theme.surfaceSecondary,
                            borderColor: selected ? pal.accent : theme.border,
                          },
                        ]}
                      >
                        <View style={[styles.accentDot, { backgroundColor: pal.accent }]} />
                        <Text
                          style={{
                            color: selected ? pal.accent : theme.textPrimary,
                            fontSize: type.sizes.caption,
                            fontWeight: selected ? '700' : '500',
                          }}
                        >
                          {pal.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}

              {renderSettingRow(
                'Story list density',
                settings.listDensity,
                renderSegmentedChips<ListDensity>(
                  [
                    { value: 'compact', label: 'Compact' },
                    { value: 'comfortable', label: 'Comfortable' },
                    { value: 'spacious', label: 'Spacious' },
                  ],
                  settings.listDensity,
                  (val) => {
                    void updateSettings({ listDensity: val });
                  }
                )
              )}

              {renderToggleRow(
                'Show story metadata pills',
                'Display points, author, and relative timestamp on feed rows',
                settings.showMetadataPills,
                (val) => {
                  void updateSettings({ showMetadataPills: val });
                }
              )}

              {renderToggleRow(
                'Show domain badges',
                'Display host domain pill below each story title',
                settings.showDomainBadges,
                (val) => {
                  void updateSettings({ showDomainBadges: val });
                }
              )}

              {renderToggleRow(
                'Show cache status icons',
                'Indicate cached comments, downloaded articles, or failed URLs',
                settings.showCacheIcons,
                (val) => {
                  void updateSettings({ showCacheIcons: val });
                }
              )}
            </View>
          </View>
        );

      case 'typography': {
        const activePreset = getNearestTypePreset(settings.typeScale);
        return (
          <View>
            {/* Interactive Live Preview Box */}
            <View
              style={[
                styles.previewBox,
                { backgroundColor: theme.surface, borderColor: theme.accent },
              ]}
            >
              <Text style={[styles.cardHeader, { color: theme.accent, fontSize: type.sizes.xs }]}>
                LIVE TYPOGRAPHY PREVIEW ({type.scalePercent}%)
              </Text>
              <Text
                style={{
                  color: theme.textPrimary,
                  fontSize: type.sizes.title,
                  lineHeight: type.lineHeights.title,
                  fontWeight: '700',
                  marginTop: 4,
                }}
              >
                Show HN: Offline-first Hacker News reader in TypeScript
              </Text>
              <View
                style={[
                  styles.previewComment,
                  { borderLeftColor: theme.depthBarColors[0], backgroundColor: theme.surfaceSecondary },
                ]}
              >
                <Text style={{ color: theme.textPrimary, fontSize: type.sizes.meta, fontWeight: '700' }}>
                  pg • 2h ago
                </Text>
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.body,
                    lineHeight: type.lineHeights.body,
                    marginTop: 3,
                  }}
                >
                  Comments and nested quote blocks scale dynamically across every screen.
                </Text>
              </View>
              <Text
                style={{
                  color: theme.textPrimary,
                  fontFamily: type.nativeReaderFontFamily,
                  fontSize: type.sizes.readerBody,
                  lineHeight: type.lineHeights.readerBody,
                  marginTop: 10,
                }}
              >
                Reader Mode paragraph: Long-form articles render offline with your chosen font family ({settings.readerFontFamily}) and {settings.readerLineHeight} line height inside a comfortable ~68ch measure.
              </Text>
            </View>

            <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <View style={[styles.settingBlock, { borderBottomColor: theme.border }]}>
                <View style={styles.settingTitleRow}>
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                    Text size scale
                  </Text>
                  <Text style={{ color: theme.accent, fontSize: type.sizes.meta, fontWeight: '700' }}>
                    {type.scalePercent}% {activePreset ? `(${activePreset})` : ''}
                  </Text>
                </View>

                <View style={styles.sliderRow}>
                  <Pressable
                    onPress={() => {
                      void updateSettings({ typeScale: stepTypeScale(settings.typeScale, -1) });
                    }}
                    style={[styles.stepperCircle, { backgroundColor: theme.surfaceSecondary, borderColor: theme.border }]}
                    accessibilityLabel="Decrease text size"
                  >
                    <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700' }}>-</Text>
                  </Pressable>

                  <Slider
                    style={{ flex: 1, height: 38 }}
                    minimumValue={TYPE_SCALE_MIN}
                    maximumValue={TYPE_SCALE_MAX}
                    step={0.05}
                    value={settings.typeScale}
                    onValueChange={(val) => {
                      void updateSettings({ typeScale: clampTypeScale(val) });
                    }}
                    minimumTrackTintColor={theme.accent}
                    maximumTrackTintColor={theme.border}
                    thumbTintColor={theme.accent}
                  />

                  <Pressable
                    onPress={() => {
                      void updateSettings({ typeScale: stepTypeScale(settings.typeScale, 1) });
                    }}
                    style={[styles.stepperCircle, { backgroundColor: theme.surfaceSecondary, borderColor: theme.border }]}
                    accessibilityLabel="Increase text size"
                  >
                    <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700' }}>+</Text>
                  </Pressable>
                </View>

                <View style={styles.chipWrap}>
                  {TYPE_SIZE_PRESETS.map((preset) => {
                    const selected = activePreset === preset.label;
                    return (
                      <Pressable
                        key={preset.label}
                        onPress={() => {
                          void updateSettings({ typeScale: preset.scale });
                        }}
                        style={[
                          styles.optionChip,
                          {
                            backgroundColor: selected ? theme.accentSoft : theme.surfaceSecondary,
                            borderColor: selected ? theme.accent : theme.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: selected ? theme.accent : theme.textPrimary,
                            fontSize: type.sizes.caption,
                            fontWeight: selected ? '700' : '500',
                          }}
                        >
                          {preset.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {renderSettingRow(
                'Reader font family',
                settings.readerFontFamily,
                renderSegmentedChips<ReaderFontFamily>(
                  [
                    { value: 'sans', label: 'Sans' },
                    { value: 'serif', label: 'Serif' },
                    { value: 'mono', label: 'Mono' },
                  ],
                  settings.readerFontFamily,
                  (val) => {
                    void updateSettings({ readerFontFamily: val });
                  }
                )
              )}

              {renderSettingRow(
                'Reader line height',
                settings.readerLineHeight,
                renderSegmentedChips<ReaderLineHeight>(
                  [
                    { value: 'compact', label: 'Compact' },
                    { value: 'comfortable', label: 'Comfortable' },
                    { value: 'relaxed', label: 'Relaxed' },
                  ],
                  settings.readerLineHeight,
                  (val) => {
                    void updateSettings({ readerLineHeight: val });
                  }
                )
              )}

              {renderSettingRow(
                'Default story tap behavior',
                settings.defaultTapBehavior === 'comments'
                  ? 'Open Comments'
                  : settings.defaultTapBehavior === 'article'
                    ? 'Open Cached Article'
                    : 'Smart Split',
                renderSegmentedChips<DefaultTapBehavior>(
                  [
                    { value: 'comments', label: 'Open Comments' },
                    { value: 'article', label: 'Open Cached Article' },
                    { value: 'smart_split', label: 'Smart Split on Foldables' },
                  ],
                  settings.defaultTapBehavior,
                  (val) => {
                    void updateSettings({ defaultTapBehavior: val });
                  }
                )
              )}
            </View>
          </View>
        );
      }

      case 'foldable':
        return (
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            {renderToggleRow(
              'Dual-pane layout when unfolded',
              'Show master feed and story detail side-by-side on ≥600dp screens',
              settings.dualPaneEnabled,
              (val) => {
                void updateSettings({ dualPaneEnabled: val });
              }
            )}

            {renderSettingRow(
              'Pane split ratio',
              settings.splitRatio,
              renderSegmentedChips<SplitRatio>(
                [
                  { value: '35/65', label: '35 / 65' },
                  { value: '40/60', label: '40 / 60' },
                  { value: '45/55', label: '45 / 55' },
                ],
                settings.splitRatio,
                (val) => {
                  void updateSettings({ splitRatio: val });
                }
              )
            )}

            {renderToggleRow(
              'Side-by-side Article + Comments',
              'Allow splitting detail pane into Comments and Reader on ≥840dp screens',
              settings.sideBySideEnabled,
              (val) => {
                void updateSettings({ sideBySideEnabled: val });
              }
            )}

            {renderSettingRow(
              'Default comment collapse depth',
              settings.defaultCollapseDepth === 0 ? 'Off' : `Depth ${settings.defaultCollapseDepth}`,
              renderSegmentedChips<number>(
                [
                  { value: 0, label: 'Off' },
                  { value: 2, label: '2' },
                  { value: 3, label: '3' },
                  { value: 4, label: '4' },
                ],
                settings.defaultCollapseDepth,
                (val) => {
                  void updateSettings({ defaultCollapseDepth: val });
                }
              )
            )}

            {renderToggleRow(
              'Thread navigation FAB',
              'Show floating prev/next root comment buttons in threads',
              settings.showThreadFab,
              (val) => {
                void updateSettings({ showThreadFab: val });
              }
            )}

            {renderSettingRow(
              'Thread FAB placement',
              settings.fabHandedness === 'left' ? 'Left' : 'Right',
              renderSegmentedChips<FabHandedness>(
                [
                  { value: 'left', label: 'Left-handed' },
                  { value: 'right', label: 'Right-handed' },
                ],
                settings.fabHandedness,
                (val) => {
                  void updateSettings({ fabHandedness: val });
                }
              )
            )}
          </View>
        );

      case 'storage': {
        const totalUsed = Math.max(1, dbSizeBytes + storageStats.articleBytes + storageStats.imageBytes);
        const dbPct = Math.round((dbSizeBytes / totalUsed) * 100);
        const artPct = Math.round((storageStats.articleBytes / totalUsed) * 100);
        const imgPct = Math.max(0, 100 - dbPct - artPct);

        return (
          <View>
            <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <Text style={[styles.cardHeader, { color: theme.textSecondary, fontSize: type.sizes.xs }]}>
                STORAGE BREAKDOWN
              </Text>

              <View style={[styles.storageBar, { backgroundColor: theme.surfaceSecondary }]}>
                <View style={{ width: `${dbPct}%`, backgroundColor: theme.accent }} />
                <View style={{ width: `${artPct}%`, backgroundColor: theme.statusInfo }} />
                <View style={{ width: `${imgPct}%`, backgroundColor: theme.statusOnline }} />
              </View>

              <View style={styles.legendGrid}>
                <Text style={{ color: theme.textPrimary, fontSize: type.sizes.caption }}>
                  ● Database: {formatBytes(dbSizeBytes)} ({storageStats.storyCount} stories, {storageStats.commentCount} comments)
                </Text>
                <Text style={{ color: theme.textPrimary, fontSize: type.sizes.caption }}>
                  ● Articles: {formatBytes(storageStats.articleBytes)} ({storageStats.cachedArticleCount} cached)
                </Text>
                <Text style={{ color: theme.textPrimary, fontSize: type.sizes.caption }}>
                  ● Images: {formatBytes(storageStats.imageBytes)}
                </Text>
                <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, fontWeight: '700' }}>
                  Total Offline Cache: {formatBytes(dbSizeBytes + storageStats.totalBytes)}
                  {availableDiskBytes != null ? ` • Free: ${formatBytes(availableDiskBytes)}` : ''}
                </Text>
              </View>

              <View style={styles.cleanupStack}>
                <Pressable
                  onPress={handleClearArticles}
                  style={[styles.cleanupBtn, { backgroundColor: theme.surfaceSecondary, borderColor: theme.border }]}
                >
                  <Ionicons name="document-text-outline" size={16} color={theme.textPrimary} />
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.meta, fontWeight: '600', marginLeft: 8 }}>
                    Clear Cached Articles
                  </Text>
                </Pressable>

                <Pressable
                  onPress={handleClearImages}
                  style={[styles.cleanupBtn, { backgroundColor: theme.surfaceSecondary, borderColor: theme.border }]}
                >
                  <Ionicons name="images-outline" size={16} color={theme.textPrimary} />
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.meta, fontWeight: '600', marginLeft: 8 }}>
                    Clear Image Cache
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => setPurgeModalOpen(true)}
                  style={[styles.cleanupBtn, { backgroundColor: theme.dangerSoft, borderColor: theme.danger }]}
                >
                  <Ionicons name="trash-outline" size={16} color={theme.danger} />
                  <Text style={{ color: theme.danger, fontSize: type.sizes.meta, fontWeight: '700', marginLeft: 8 }}>
                    Purge All Offline Data
                  </Text>
                </Pressable>
              </View>
            </View>

            {/* Sync History & Error Log Viewer */}
            <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <View style={styles.settingTitleRow}>
                <Text style={[styles.cardHeader, { color: theme.textSecondary, fontSize: type.sizes.xs, marginBottom: 0 }]}>
                  SYNC HISTORY & ERROR LOG ({syncLogs.length})
                </Text>
                <Pressable onPress={() => void loadDiagnostics()} hitSlop={8}>
                  <Ionicons name="refresh" size={16} color={theme.accent} />
                </Pressable>
              </View>

              {syncLogs.length === 0 ? (
                <Text style={{ color: theme.textMuted, fontSize: type.sizes.caption, marginTop: 10 }}>
                  No sync logs recorded yet.
                </Text>
              ) : (
                <View style={{ marginTop: 10, gap: 8 }}>
                  {syncLogs.map((log) => (
                    <View
                      key={log.id}
                      style={[
                        styles.logItem,
                        { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
                      ]}
                    >
                      <View style={styles.settingTitleRow}>
                        <Text
                          style={{
                            color:
                              log.level === 'error'
                                ? theme.danger
                                : log.level === 'warn'
                                  ? theme.statusWarning
                                  : theme.statusOnline,
                            fontSize: 10,
                            fontWeight: '800',
                          }}
                        >
                          {log.level.toUpperCase()}
                        </Text>
                        <Text style={{ color: theme.textMuted, fontSize: 10 }}>
                          {formatTimestamp(log.created_at)}
                        </Text>
                      </View>
                      <Text style={{ color: theme.textPrimary, fontSize: type.sizes.caption, marginTop: 3 }}>
                        {log.message}
                      </Text>
                      {log.url && (
                        <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: 11, marginTop: 2 }}>
                          {log.url}
                        </Text>
                      )}
                    </View>
                  ))}
                </View>
              )}
            </View>
          </View>
        );
      }

      case 'contact':
        return (
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.cardHeader, { color: theme.textSecondary, fontSize: type.sizes.xs }]}>
              DEVELOPER CONTACT INFORMATION
            </Text>

            <View style={[styles.toggleRow, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                Publisher
              </Text>
              <Text selectable style={{ color: theme.textSecondary, fontSize: type.sizes.meta }}>
                {APP_CONTACT.publisherName}
              </Text>
            </View>

            <View style={[styles.toggleRow, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                Email
              </Text>
              <Pressable
                onPress={() => {
                  void Linking.openURL(APP_CONTACT.mailtoUrl).catch(() => {
                    Alert.alert('Contact Email', APP_CONTACT.email);
                  });
                }}
                hitSlop={6}
              >
                <Text selectable style={{ color: theme.accent, fontSize: type.sizes.meta, fontWeight: '700' }}>
                  {APP_CONTACT.email}
                </Text>
              </Pressable>
            </View>

            <View style={[styles.toggleRow, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                Website
              </Text>
              <Pressable
                onPress={() => {
                  void WebBrowser.openBrowserAsync(APP_CONTACT.contactUrl).catch(() => {
                    void Linking.openURL(APP_CONTACT.contactUrl).catch(() => {});
                  });
                }}
                hitSlop={6}
              >
                <Text selectable style={{ color: theme.accent, fontSize: type.sizes.caption, fontWeight: '600' }}>
                  cachernews.app/contact
                </Text>
              </Pressable>
            </View>

            <View style={[styles.settingBlock, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, lineHeight: type.lineHeights.caption }}>
                {APP_CONTACT.appName} is an independent news aggregator and offline reader for Hacker News,
                published by {APP_CONTACT.publisherName}. Every story credits its original publisher domain and author.
              </Text>
            </View>

            <Pressable
              onPress={() => {
                void Linking.openURL(APP_CONTACT.mailtoUrl).catch(() => {
                  Alert.alert('Contact Email', APP_CONTACT.email);
                });
              }}
              style={[styles.primaryBtn, { backgroundColor: theme.accent, marginTop: 12 }]}
            >
              <Text style={{ color: theme.accentText, fontSize: type.sizes.meta, fontWeight: '700' }}>
                Email {APP_CONTACT.email}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => router.push('/contact')}
              style={[styles.linkRow, { paddingTop: 14 }]}
            >
              <Text style={{ color: theme.accent, fontSize: type.sizes.body, fontWeight: '600', flex: 1 }}>
                Open Full Contact Us Page
              </Text>
              <Ionicons name="chevron-forward" size={18} color={theme.accent} />
            </Pressable>
          </View>
        );

      case 'about':
        return (
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <View style={[styles.toggleRow, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                Publisher
              </Text>
              <Text selectable style={{ color: theme.textSecondary, fontSize: type.sizes.meta }}>
                {APP_CONTACT.publisherName}
              </Text>
            </View>

            <View style={[styles.toggleRow, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                Contact Email
              </Text>
              <Pressable
                onPress={() => {
                  void Linking.openURL(APP_CONTACT.mailtoUrl).catch(() => {
                    Alert.alert('Contact Email', APP_CONTACT.email);
                  });
                }}
                hitSlop={6}
              >
                <Text selectable style={{ color: theme.accent, fontSize: type.sizes.meta, fontWeight: '700' }}>
                  {APP_CONTACT.email}
                </Text>
              </Pressable>
            </View>

            <View style={[styles.toggleRow, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                App Version
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta }}>
                {Constants.expoConfig?.version ?? '1.0.0'}
              </Text>
            </View>

            <View style={[styles.toggleRow, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                Offline SQLite Schema
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta }}>
                v{CURRENT_SCHEMA_VERSION} (WAL + FTS5)
              </Text>
            </View>

            <View style={[styles.settingBlock, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                Hacker News API Attribution
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, marginTop: 4, lineHeight: type.lineHeights.caption }}>
                Powered by the Official Hacker News Firebase API (hacker-news.firebaseio.com) and Algolia HN Search API (hn.algolia.com). Not affiliated with Y Combinator.
              </Text>
            </View>

            <Pressable
              onPress={() => router.push('/contact')}
              style={[styles.linkRow, { borderBottomColor: theme.border, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 12 }]}
            >
              <Text style={{ color: theme.accent, fontSize: type.sizes.body, fontWeight: '700', flex: 1 }}>
                Contact Us &amp; Publishing Sources
              </Text>
              <Ionicons name="chevron-forward" size={18} color={theme.accent} />
            </Pressable>

            <Pressable
              onPress={() => useSyncStore.getState().setOnboardingOpen(true)}
              style={[styles.linkRow, { borderBottomColor: theme.border, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 12 }]}
            >
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600', flex: 1 }}>
                Welcome Guide &amp; Dot Legend
              </Text>
              <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
            </Pressable>

            <Pressable
              onPress={() => setLicensesModalOpen(true)}
              style={[styles.linkRow, { paddingTop: 12 }]}
            >
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600', flex: 1 }}>
                Open Source Licenses
              </Text>
              <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
            </Pressable>
          </View>
        );
    }
  };

  const renderHeader = () => (
    <View
      style={[
        styles.header,
        {
          backgroundColor: theme.surface,
          borderBottomColor: theme.border,
          paddingTop: insets.top + 8,
        },
      ]}
    >
      <View style={styles.headerLeft}>
        <Pressable
          onPress={() => router.back()}
          hitSlop={10}
          style={styles.iconBtn}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Ionicons name="arrow-back" size={22} color={theme.textPrimary} />
        </Pressable>
        <Text style={{ color: theme.textPrimary, fontSize: type.sizes.title, fontWeight: '700' }}>
          Settings
        </Text>
      </View>
      <StatusDot />
    </View>
  );

  const renderDualPane = () => (
    <View style={[styles.container, { backgroundColor: theme.canvas }]}>
      {renderHeader()}
      <SplitLayout
        master={
          <ScrollView contentContainerStyle={styles.categoryList}>
            {CATEGORIES.map((cat) => {
              const selected = selectedCategory === cat.id;
              return (
                <Pressable
                  key={cat.id}
                  onPress={() => setSelectedCategory(cat.id)}
                  style={[
                    styles.categoryRow,
                    {
                      backgroundColor: selected ? theme.accentSoft : theme.surface,
                      borderBottomColor: theme.border,
                      borderLeftColor: selected ? theme.accent : 'transparent',
                      borderLeftWidth: selected ? 3 : 0,
                    },
                  ]}
                >
                  <Ionicons
                    name={cat.icon}
                    size={20}
                    color={selected ? theme.accent : theme.textSecondary}
                    style={{ marginRight: 12 }}
                  />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={{
                        color: selected ? theme.accent : theme.textPrimary,
                        fontSize: type.sizes.body,
                        fontWeight: selected ? '700' : '600',
                      }}
                    >
                      {cat.title}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={{ color: theme.textMuted, fontSize: type.sizes.caption, marginTop: 2 }}
                    >
                      {getCategorySummary(cat.id)}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        }
        detail={
          <ScrollView contentContainerStyle={styles.detailScroll}>
            <Text
              style={{
                color: theme.textPrimary,
                fontSize: type.sizes.headline,
                fontWeight: '800',
                marginBottom: 12,
              }}
            >
              {CATEGORIES.find((c) => c.id === selectedCategory)?.title}
            </Text>
            {renderCategoryContent(selectedCategory)}
          </ScrollView>
        }
      />
    </View>
  );

  const renderCompact = () => (
    <View style={[styles.container, { backgroundColor: theme.canvas }]}>
      {renderHeader()}
      <ScrollView contentContainerStyle={styles.compactScroll}>
        {CATEGORIES.map((cat) => {
          const isContactRoute = cat.id === 'contact';
          const isOpen = !isContactRoute && expandedCompact[cat.id];
          return (
            <View key={cat.id} style={styles.compactSection}>
              <Pressable
                onPress={() => {
                  if (isContactRoute) {
                    router.push('/contact');
                    return;
                  }
                  setExpandedCompact((prev) => ({
                    ...prev,
                    [cat.id]: !prev[cat.id],
                  }));
                }}
                style={[
                  styles.compactHeader,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                ]}
              >
                <Ionicons
                  name={cat.icon}
                  size={20}
                  color={theme.accent}
                  style={{ marginRight: 10 }}
                />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700' }}>
                    {cat.title}
                  </Text>
                  <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.sizes.caption, marginTop: 2 }}>
                    {getCategorySummary(cat.id)}
                  </Text>
                </View>
                <Ionicons
                  name={isContactRoute ? 'chevron-forward' : isOpen ? 'chevron-up' : 'chevron-down'}
                  size={18}
                  color={theme.textSecondary}
                />
              </Pressable>

              {isOpen && <View style={styles.compactBody}>{renderCategoryContent(cat.id)}</View>}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );

  return (
    <View style={styles.container}>
      {layout.isDualPane ? renderDualPane() : renderCompact()}

      {/* Purge Confirmation Modal */}
      <Modal
        visible={purgeModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setPurgeModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={{ color: theme.danger, fontSize: type.sizes.title, fontWeight: '800' }}>
              Purge Offline Data?
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, marginTop: 8, lineHeight: type.lineHeights.meta }}>
              This deletes cached threads, comments, extracted articles, and images from disk.
            </Text>

            <View style={[styles.preserveRow, { backgroundColor: theme.surfaceSecondary, borderColor: theme.border }]}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                  Preserve Bookmarks
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: type.sizes.caption }}>
                  Keep bookmarked stories and their threads
                </Text>
              </View>
              <Switch
                value={preserveBookmarks}
                onValueChange={setPreserveBookmarks}
                trackColor={{ false: theme.border, true: theme.accent }}
                thumbColor={theme.surface}
              />
            </View>

            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setPurgeModalOpen(false)}
                disabled={purging}
                style={[styles.modalBtn, { borderColor: theme.border }]}
              >
                <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, fontWeight: '600' }}>
                  Cancel
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  void handleConfirmPurgeAll();
                }}
                disabled={purging}
                style={[styles.modalBtn, { backgroundColor: theme.danger, borderColor: theme.danger }]}
              >
                <Text style={{ color: '#FFFFFF', fontSize: type.sizes.meta, fontWeight: '700' }}>
                  {purging ? 'Purging...' : 'Purge Now'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Open Source Licenses Modal */}
      <Modal
        visible={licensesModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setLicensesModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.surface, borderColor: theme.border, maxHeight: '75%' }]}>
            <View style={styles.settingTitleRow}>
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.title, fontWeight: '700' }}>
                Open Source Licenses
              </Text>
              <Pressable onPress={() => setLicensesModalOpen(false)} hitSlop={10}>
                <Ionicons name="close" size={20} color={theme.textSecondary} />
              </Pressable>
            </View>
            <ScrollView style={{ marginTop: 12 }}>
              {OSS_LICENSES.map((pkg) => (
                <View key={pkg.name} style={[styles.licenseRow, { borderBottomColor: theme.border }]}>
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                    {pkg.name}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
                    {pkg.license}
                  </Text>
                </View>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconBtn: {
    padding: 4,
  },
  categoryList: {
    paddingBottom: 24,
  },
  categoryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  detailScroll: {
    padding: 16,
    paddingBottom: 48,
  },
  compactScroll: {
    padding: 12,
    paddingBottom: 48,
    gap: 10,
  },
  compactSection: {
    marginBottom: 2,
  },
  compactHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  compactBody: {
    marginTop: 8,
  },
  card: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
  },
  cardHeader: {
    fontWeight: '700',
    marginBottom: 10,
    letterSpacing: 0.4,
  },
  accountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  textInput: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  primaryBtn: {
    borderRadius: 8,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerOutlineBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  countBadge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingBlock: {
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  settingTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  optionChip: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  themeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  themeCard: {
    width: '48%',
    minWidth: 136,
    borderRadius: 10,
    padding: 10,
  },
  swatchRow: {
    flexDirection: 'row',
    gap: 6,
  },
  swatch: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1,
  },
  accentBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 6,
  },
  accentDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  previewBox: {
    borderWidth: 1.5,
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
  },
  previewComment: {
    borderLeftWidth: 3,
    borderRadius: 6,
    padding: 10,
    marginTop: 10,
  },
  sliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginVertical: 10,
  },
  stepperCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  storageBar: {
    flexDirection: 'row',
    height: 10,
    borderRadius: 5,
    overflow: 'hidden',
    marginBottom: 10,
  },
  legendGrid: {
    gap: 4,
    marginBottom: 12,
  },
  cleanupStack: {
    gap: 8,
  },
  cleanupBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  logItem: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    padding: 9,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
  },
  preserveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginTop: 14,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 14,
  },
  modalBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  licenseRow: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
