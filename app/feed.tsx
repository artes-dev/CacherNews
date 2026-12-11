import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FlightSyncBar } from '@/components/FlightSyncBar';
import { SplitLayout } from '@/components/SplitLayout';
import { StatusDot } from '@/components/StatusDot';
import { StoryCard } from '@/components/StoryCard';
import { outboxRepo, storiesRepo } from '@/db/repositories';
import type { FeedType, StoryWithStatus } from '@/db/types';
import { useDbSubscription } from '@/hooks/useDbSubscription';
import { useFoldableLayout } from '@/hooks/useFoldableLayout';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useNavigationStore, type NavigationFeed } from '@/store/navigationStore';
import { useSessionStore } from '@/store/sessionStore';
import { useSettingsStore } from '@/store/settingsStore';
import { buildSyncRuntimeDeps, getSharedFileStorage, useSyncStore } from '@/store/syncStore';
import { extractAndStoreArticle } from '@/sync/articleExtractor';
import { queueVote } from '@/sync/outboxFlusher';
import { runRollingArticleCache, runRollingSync } from '@/sync/rollingSync';
import { StoryDetailPane } from './item/[id]';

const FEED_TABS: ReadonlyArray<{ id: NavigationFeed; label: string }> = [
  { id: 'top', label: 'Top' },
  { id: 'new', label: 'New' },
  { id: 'best', label: 'Best' },
  { id: 'ask', label: 'Ask HN' },
  { id: 'show', label: 'Show HN' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'saved', label: 'Saved' },
  { id: 'offline', label: 'Offline Articles' },
];

function isStandardFeed(feed: NavigationFeed): feed is FeedType {
  return feed !== 'saved' && feed !== 'offline';
}

function areStoriesEqual(a: StoryWithStatus, b: StoryWithStatus): boolean {
  return (
    a.id === b.id &&
    a.rank === b.rank &&
    a.title === b.title &&
    a.score === b.score &&
    a.descendants === b.descendants &&
    a.is_read === b.is_read &&
    a.is_bookmarked === b.is_bookmarked &&
    a.is_upvoted === b.is_upvoted &&
    a.comments_cached === b.comments_cached &&
    a.article_status === b.article_status &&
    a.article_read_time === b.article_read_time &&
    a.article_error === b.article_error
  );
}

function mergeStoriesPreservingIdentity(
  prev: StoryWithStatus[],
  next: StoryWithStatus[]
): StoryWithStatus[] {
  if (prev.length === 0) return next;
  const prevById = new Map<number, StoryWithStatus>();
  for (const s of prev) {
    prevById.set(s.id, s);
  }
  let anyChanged = prev.length !== next.length;
  const merged = next.map((row, idx) => {
    const old = prevById.get(row.id);
    if (old && areStoriesEqual(old, row)) {
      if (prev[idx] !== old) anyChanged = true;
      return old;
    }
    anyChanged = true;
    return row;
  });
  return anyChanged ? merged : prev;
}

const storyKeyExtractor = (item: StoryWithStatus) => String(item.id);

export default function FeedScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const type = useTypography();
  const layout = useFoldableLayout();
  const { isEffectivelyOnline, manualOfflineMode } = useNetworkStatus();

  const settings = useSettingsStore((s) => s.settings);
  const isAuthenticated = useSessionStore((s) => s.isAuthenticated);
  const showToast = useSyncStore((s) => s.showToast);
  const isRollingSyncing = useSyncStore((s) => s.isRollingSyncing);

  const activeFeed = useNavigationStore((s) => s.activeFeed);
  const setActiveFeed = useNavigationStore((s) => s.setActiveFeed);
  const selectedStoryId = useNavigationStore((s) => s.selectedStoryId);
  const setSelectedStoryId = useNavigationStore((s) => s.setSelectedStoryId);
  const setActiveDetailTab = useNavigationStore((s) => s.setActiveDetailTab);
  const masterPaneCollapsed = useNavigationStore((s) => s.masterPaneCollapsed);
  const setMasterPaneCollapsed = useNavigationStore((s) => s.setMasterPaneCollapsed);
  const toggleMasterPaneCollapsed = useNavigationStore((s) => s.toggleMasterPaneCollapsed);

  const isMasterCollapsed = layout.isDualPane && masterPaneCollapsed && selectedStoryId !== null;

  useEffect(() => {
    if (!isMasterCollapsed) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setMasterPaneCollapsed(false);
      return true;
    });
    return () => {
      sub.remove();
    };
  }, [isMasterCollapsed, setMasterPaneCollapsed]);

  const [stories, setStories] = useState<StoryWithStatus[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [outboxBadgeCount, setOutboxBadgeCount] = useState(0);

  const loadStories = useCallback(async () => {
    try {
      let rows: StoryWithStatus[];
      if (activeFeed === 'saved') {
        rows = await storiesRepo.getBookmarkedStories();
      } else if (activeFeed === 'offline') {
        rows = await storiesRepo.getOfflineArticleStories();
      } else {
        rows = await storiesRepo.getFeedStories(activeFeed);
      }
      setStories((prev) => mergeStoriesPreservingIdentity(prev, rows));
    } catch {
      // Keep current stories if DB read fails transiently
    }
  }, [activeFeed]);

  const loadOutboxCounts = useCallback(async () => {
    try {
      const counts = await outboxRepo.getPendingCounts();
      setOutboxBadgeCount(counts.votes + counts.comments + counts.failed);
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    void loadStories();
  }, [loadStories]);

  useEffect(() => {
    void loadOutboxCounts();
  }, [loadOutboxCounts]);

  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastReloadAtRef = useRef(0);
  const isScrollingRef = useRef(false);
  const pendingReloadAfterScrollRef = useRef(false);
  const scrollSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleStoryReload = useCallback(() => {
    if (isScrollingRef.current) {
      pendingReloadAfterScrollRef.current = true;
      return;
    }

    const now = Date.now();
    // Leading-edge immediate reload for first-screen eagerness, coalescing rapid bursts (200ms)
    if (now - lastReloadAtRef.current >= 200) {
      lastReloadAtRef.current = now;
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
      void loadStories();
      return;
    }

    if (reloadTimerRef.current) return;
    reloadTimerRef.current = setTimeout(() => {
      reloadTimerRef.current = null;
      if (isScrollingRef.current) {
        pendingReloadAfterScrollRef.current = true;
        return;
      }
      lastReloadAtRef.current = Date.now();
      void loadStories();
    }, 200);
  }, [loadStories]);

  const flushPendingReloadAfterScroll = useCallback(() => {
    isScrollingRef.current = false;
    if (scrollSettleTimerRef.current) {
      clearTimeout(scrollSettleTimerRef.current);
      scrollSettleTimerRef.current = null;
    }
    if (pendingReloadAfterScrollRef.current) {
      pendingReloadAfterScrollRef.current = false;
      lastReloadAtRef.current = Date.now();
      void loadStories();
    }
  }, [loadStories]);

  const handleScrollBeginDrag = useCallback(() => {
    isScrollingRef.current = true;
    if (scrollSettleTimerRef.current) {
      clearTimeout(scrollSettleTimerRef.current);
      scrollSettleTimerRef.current = null;
    }
  }, []);

  const handleMomentumScrollBegin = useCallback(() => {
    isScrollingRef.current = true;
    if (scrollSettleTimerRef.current) {
      clearTimeout(scrollSettleTimerRef.current);
      scrollSettleTimerRef.current = null;
    }
  }, []);

  const handleScrollEndDrag = useCallback(() => {
    // If no momentum fling follows, settle shortly after finger lift
    if (scrollSettleTimerRef.current) {
      clearTimeout(scrollSettleTimerRef.current);
    }
    scrollSettleTimerRef.current = setTimeout(flushPendingReloadAfterScroll, 180);
  }, [flushPendingReloadAfterScroll]);

  useEffect(() => {
    return () => {
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current);
      }
      if (scrollSettleTimerRef.current) {
        clearTimeout(scrollSettleTimerRef.current);
      }
    };
  }, []);

  useDbSubscription(
    ['stories', 'feed_items', 'bookmarks', 'articles'],
    scheduleStoryReload
  );

  useDbSubscription(
    ['outbox_queue'],
    useCallback(() => {
      void loadOutboxCounts();
    }, [loadOutboxCounts])
  );

  // If user switches to a standard HN feed that hasn't been synced yet while online, populate it
  useEffect(() => {
    if (!isEffectivelyOnline || !isStandardFeed(activeFeed)) return;
    let cancelled = false;
    void storiesRepo.getFeedStories(activeFeed, { limit: 1 }).then((rows) => {
      if (!cancelled && rows.length === 0) {
        const deps = buildSyncRuntimeDeps();
        void runRollingSync(deps, { feeds: [activeFeed] })
          .then((res) => {
            if (!res.skipped) {
              void runRollingArticleCache(deps, { feeds: [activeFeed] }).catch(() => {});
            }
          })
          .catch(() => {});
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeFeed, isEffectivelyOnline]);

  const handleRefresh = useCallback(async () => {
    if (!isEffectivelyOnline) {
      setRefreshing(false);
      showToast(manualOfflineMode ? 'Manual Offline Mode' : 'Offline — showing cached stories');
      return;
    }

    setRefreshing(true);
    try {
      const feedsToSync = isStandardFeed(activeFeed) ? [activeFeed] : undefined;
      const deps = buildSyncRuntimeDeps();
      const res = await runRollingSync(deps, { feeds: feedsToSync, force: true });
      if (!res.skipped) {
        void runRollingArticleCache(deps, { feeds: feedsToSync }).catch(() => {});
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Refresh failed');
    } finally {
      setRefreshing(false);
    }
  }, [isEffectivelyOnline, manualOfflineMode, activeFeed, showToast]);

  const handlePressStory = useCallback(
    (story: StoryWithStatus) => {
      void storiesRepo.markRead(story.id, true);
      setSelectedStoryId(story.id);

      const tapMode = settings.defaultTapBehavior;
      if (tapMode === 'article' && story.url) {
        setActiveDetailTab('article');
        if (!layout.isDualPane) {
          router.push({ pathname: '/reader/[id]', params: { id: String(story.id) } });
        }
        return;
      }

      const detailPaneWidth = layout.isDualPane ? layout.detailWidth : layout.width;
      const canSplitDetail = layout.canSideBySide && detailPaneWidth >= 600;
      if (
        tapMode === 'smart_split' &&
        canSplitDetail &&
        story.url &&
        (isEffectivelyOnline || story.article_status === 'cached')
      ) {
        setActiveDetailTab('split');
        if (!layout.isDualPane) {
          router.push({ pathname: '/item/[id]', params: { id: String(story.id) } });
        }
        return;
      }

      setActiveDetailTab('comments');
      if (!layout.isDualPane) {
        router.push({ pathname: '/item/[id]', params: { id: String(story.id) } });
      }
    },
    [
      settings.defaultTapBehavior,
      layout.canSideBySide,
      layout.isDualPane,
      layout.detailWidth,
      layout.width,
      isEffectivelyOnline,
      setSelectedStoryId,
      setActiveDetailTab,
      router,
    ]
  );

  const handleOpenComments = useCallback(
    (story: StoryWithStatus) => {
      void storiesRepo.markRead(story.id, true);
      setSelectedStoryId(story.id);
      setActiveDetailTab('comments');
      if (!layout.isDualPane) {
        router.push({ pathname: '/item/[id]', params: { id: String(story.id) } });
      }
    },
    [layout.isDualPane, setSelectedStoryId, setActiveDetailTab, router]
  );

  const handleToggleBookmark = useCallback(
    (story: StoryWithStatus) => {
      void storiesRepo.toggleBookmark(story.id).then((saved) => {
        showToast(saved ? 'Saved to bookmarks' : 'Removed from bookmarks');
      });
    },
    [showToast]
  );

  const handleToggleRead = useCallback((story: StoryWithStatus) => {
    void storiesRepo.markRead(story.id, story.is_read !== 1);
  }, []);

  const handleDownloadArticle = useCallback(
    (story: StoryWithStatus) => {
      if (!story.url) {
        showToast('Self-post has no external article');
        return;
      }
      if (!isEffectivelyOnline) {
        showToast('Offline — connect to download article');
        return;
      }
      showToast(`Caching ${story.domain ?? 'article'}...`);
      const syncStore = useSyncStore.getState();
      const baseProgress = story.comments_cached === 1 ? 0.45 : 0.12;
      syncStore.setStoryCacheProgress(story.id, baseProgress);
      void extractAndStoreArticle(
        story.id,
        story.url,
        {
          articleMode: settings.articleMode,
          imageCaching: settings.imageCaching,
          perArticleMaxBytes: settings.perArticleMaxMb * 1024 * 1024,
          timeoutMs: settings.requestTimeoutSec * 1000,
          onProgress: (p) =>
            useSyncStore
              .getState()
              .setStoryCacheProgress(story.id, baseProgress + p * (0.98 - baseProgress)),
        },
        getSharedFileStorage()
      )
        .then((res) => {
          if (res.status === 'cached') {
            showToast('Article cached offline');
          } else {
            showToast(res.error_message ?? 'Article download failed');
          }
        })
        .finally(() => {
          useSyncStore.getState().clearStoryCacheProgress(story.id);
        });
    },
    [isEffectivelyOnline, settings, showToast]
  );

  const handleUpvoteStory = useCallback(
    (story: StoryWithStatus) => {
      if (!isAuthenticated) {
        Alert.alert(
          'Hacker News Sign In Required',
          'Sign in to your Hacker News account to upvote stories.',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Sign In', onPress: () => router.push('/settings') },
          ]
        );
        return;
      }
      if (story.is_upvoted === 1) {
        showToast('Already upvoted');
        return;
      }
      void queueVote(story.id, story.id, buildSyncRuntimeDeps()).then((res) => {
        if (res.duplicate) {
          showToast('Vote already queued in Outbox');
        } else if (!isEffectivelyOnline) {
          showToast('Queued • Will post when online');
        } else {
          showToast('Upvoted');
        }
      });
    },
    [isAuthenticated, isEffectivelyOnline, router, showToast]
  );

  const handleHideStory = useCallback(
    (story: StoryWithStatus) => {
      void storiesRepo.setHidden(story.id, true).then(() => {
        if (selectedStoryId === story.id) {
          setSelectedStoryId(null);
        }
        showToast('Story hidden');
      });
    },
    [selectedStoryId, setSelectedStoryId, showToast]
  );

  const handleLongPressStory = useCallback(
    (story: StoryWithStatus) => {
      const actions: Array<{
        text: string;
        style?: 'default' | 'cancel' | 'destructive';
        onPress?: () => void;
      }> = [
        {
          text: story.is_upvoted === 1 ? 'Upvoted' : 'Upvote Story',
          onPress: () => handleUpvoteStory(story),
        },
        {
          text: story.is_bookmarked === 1 ? 'Remove Bookmark' : 'Bookmark Story',
          onPress: () => handleToggleBookmark(story),
        },
        {
          text: story.is_read === 1 ? 'Mark as Unread' : 'Mark as Read',
          onPress: () => handleToggleRead(story),
        },
      ];

      if (story.url) {
        if (story.article_status !== 'cached') {
          actions.push({
            text:
              story.article_status === 'failed'
                ? 'Retry Offline Article Download'
                : 'Download Article for Offline',
            onPress: () => handleDownloadArticle(story),
          });
        }
        if (isEffectivelyOnline) {
          actions.push({
            text: 'Open in Browser',
            onPress: () => {
              void WebBrowser.openBrowserAsync(story.url!);
            },
          });
        }
      }

      actions.push({
        text: `View Author (${story.author})`,
        onPress: () => {
          router.push({ pathname: '/user/[id]', params: { id: story.author } });
        },
      });
      actions.push({
        text: 'Hide Story',
        style: 'destructive',
        onPress: () => handleHideStory(story),
      });
      actions.push({ text: 'Cancel', style: 'cancel' });

      Alert.alert(story.title, undefined, actions);
    },
    [
      handleUpvoteStory,
      handleToggleBookmark,
      handleToggleRead,
      handleDownloadArticle,
      handleHideStory,
      isEffectivelyOnline,
      router,
    ]
  );

  const handleOpenUser = useCallback(
    (username: string) => {
      router.push({ pathname: '/user/[id]', params: { id: username } });
    },
    [router]
  );

  const isNarrowMaster = layout.isDualPane && layout.masterWidth < 360;

  const effectiveSelectedStoryId = layout.isDualPane ? selectedStoryId : null;

  const listExtraData = useMemo(
    () => ({
      selectedStoryId: effectiveSelectedStoryId,
      themeId: theme.id,
      accentId: theme.accentId,
      scale: type.scale,
      density: settings.listDensity,
    }),
    [effectiveSelectedStoryId, theme.id, theme.accentId, type.scale, settings.listDensity]
  );

  const flightSyncFeeds = useMemo(
    () => (activeFeed !== 'top' && isStandardFeed(activeFeed) ? [activeFeed] : undefined),
    [activeFeed]
  );

  const listHeaderElement = useMemo(
    () => <FlightSyncBar feeds={flightSyncFeeds} />,
    [flightSyncFeeds]
  );

  const renderStoryItem = useCallback(
    ({ item, index }: { item: StoryWithStatus; index: number }) => (
      <StoryCard
        story={item}
        rank={item.rank ?? index + 1}
        isSelected={effectiveSelectedStoryId === item.id}
        onPress={handlePressStory}
        onOpenComments={handleOpenComments}
        onOpenUser={handleOpenUser}
        onToggleBookmark={handleToggleBookmark}
        onToggleRead={handleToggleRead}
        onDownloadArticle={handleDownloadArticle}
        onLongPress={handleLongPressStory}
      />
    ),
    [
      effectiveSelectedStoryId,
      handlePressStory,
      handleOpenComments,
      handleOpenUser,
      handleToggleBookmark,
      handleToggleRead,
      handleDownloadArticle,
      handleLongPressStory,
    ]
  );

  const renderMasterFeed = () => (
    <View style={[styles.masterContainer, { backgroundColor: theme.canvas }]}>
      {/* Top Navigation Chrome */}
      <View
        style={[
          styles.header,
          {
            backgroundColor: theme.surface,
            borderBottomColor: theme.border,
            paddingTop: insets.top + 8,
            paddingHorizontal: isNarrowMaster ? 10 : 14,
            gap: isNarrowMaster ? 6 : 8,
          },
        ]}
      >
        <View style={[styles.brandRow, isNarrowMaster ? { gap: 6 } : null]}>
          <Image
            source={require('../assets/brand-logo.png')}
            style={styles.brandBadge}
            resizeMode="cover"
            accessibilityIgnoresInvertColors
          />
          <Text
            numberOfLines={1}
            ellipsizeMode="tail"
            style={{
              color: theme.textPrimary,
              fontSize: isNarrowMaster ? Math.min(type.sizes.title, 17) : type.sizes.title,
              fontWeight: '800',
              flexShrink: 1,
            }}
          >
            CacherNews
          </Text>
        </View>

        <View style={[styles.headerActions, isNarrowMaster ? { gap: 4 } : null]}>
          <StatusDot testID="feed-status-dot" size={isNarrowMaster ? 10 : 12} />

          <Pressable
            onPress={() => router.push('/search')}
            hitSlop={8}
            style={[styles.iconBtn, isNarrowMaster ? { padding: 3 } : null]}
            accessibilityRole="button"
            accessibilityLabel="Search offline cache"
          >
            <Ionicons name="search-outline" size={20} color={theme.textPrimary} />
          </Pressable>

          <Pressable
            onPress={() => router.push('/outbox')}
            hitSlop={8}
            style={[styles.iconBtn, isNarrowMaster ? { padding: 3 } : null]}
            accessibilityRole="button"
            accessibilityLabel={`Outbox queue (${outboxBadgeCount})`}
          >
            <Ionicons name="paper-plane-outline" size={19} color={theme.textPrimary} />
            {outboxBadgeCount > 0 && (
              <View style={[styles.badge, { backgroundColor: theme.accent }]}>
                <Text style={{ color: theme.accentText, fontSize: 10, fontWeight: '800' }}>
                  {outboxBadgeCount > 99 ? '99+' : outboxBadgeCount}
                </Text>
              </View>
            )}
          </Pressable>

          <Pressable
            onPress={() => router.push('/settings')}
            hitSlop={8}
            style={[styles.iconBtn, isNarrowMaster ? { padding: 3 } : null]}
            accessibilityRole="button"
            accessibilityLabel="Settings"
          >
            <Ionicons name="settings-outline" size={20} color={theme.textPrimary} />
          </Pressable>
        </View>
      </View>

      {/* Feeds & Views Horizontal Bar */}
      <View
        style={[
          styles.feedsBarWrap,
          { backgroundColor: theme.surface, borderBottomColor: theme.border },
        ]}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.feedsBarContent}
        >
          {FEED_TABS.map((tab) => {
            const active = activeFeed === tab.id;
            return (
              <Pressable
                key={tab.id}
                onPress={() => setActiveFeed(tab.id)}
                style={[
                  styles.feedChip,
                  {
                    backgroundColor: active ? theme.accent : theme.surfaceSecondary,
                    borderColor: active ? theme.accent : theme.border,
                  },
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text
                  style={{
                    color: active ? theme.accentText : theme.textSecondary,
                    fontSize: type.sizes.caption,
                    fontWeight: active ? '700' : '600',
                  }}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* Story List with FlightSyncBar header */}
      <FlashList
        data={stories}
        keyExtractor={storyKeyExtractor}
        extraData={listExtraData}
        maintainVisibleContentPosition={{ disabled: true }}
        drawDistance={800}
        onScrollBeginDrag={handleScrollBeginDrag}
        onScrollEndDrag={handleScrollEndDrag}
        onMomentumScrollBegin={handleMomentumScrollBegin}
        onMomentumScrollEnd={flushPendingReloadAfterScroll}
        ListHeaderComponent={listHeaderElement}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            {activeFeed !== 'saved' && activeFeed !== 'offline' && isRollingSyncing ? (
              <>
                <ActivityIndicator size="small" color={theme.accent} />
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.subhead,
                    fontWeight: '700',
                    marginTop: 12,
                    textAlign: 'center',
                  }}
                >
                  Loading Stories...
                </Text>
                <Text
                  style={{
                    color: theme.textSecondary,
                    fontSize: type.sizes.meta,
                    marginTop: 6,
                    textAlign: 'center',
                    maxWidth: 300,
                  }}
                >
                  Displaying the first stories now while caching the rest in the background.
                </Text>
              </>
            ) : (
              <>
                <Ionicons
                  name={
                    activeFeed === 'saved'
                      ? 'bookmark-outline'
                      : activeFeed === 'offline'
                        ? 'book-outline'
                        : 'newspaper-outline'
                  }
                  size={38}
                  color={theme.textMuted}
                />
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.subhead,
                    fontWeight: '700',
                    marginTop: 12,
                    textAlign: 'center',
                  }}
                >
                  {activeFeed === 'saved'
                    ? 'No Saved Stories'
                    : activeFeed === 'offline'
                      ? 'No Offline Articles Cached'
                      : 'No Cached Stories Yet'}
                </Text>
                <Text
                  style={{
                    color: theme.textSecondary,
                    fontSize: type.sizes.meta,
                    marginTop: 6,
                    textAlign: 'center',
                    maxWidth: 300,
                  }}
                >
                  {activeFeed === 'saved'
                    ? 'Swipe right on any story to bookmark it for permanent offline reading.'
                    : activeFeed === 'offline'
                      ? 'Tap "✈ Go Offline" above or swipe left on a story to download articles.'
                      : isEffectivelyOnline
                        ? 'Pull to refresh or tap "✈ Go Offline" above to populate your offline cache.'
                        : 'You are offline. Connect to sync stories for the first time.'}
                </Text>
              </>
            )}
          </View>
        }
        renderItem={renderStoryItem}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void handleRefresh();
            }}
            tintColor={theme.accent}
            colors={[theme.accent]}
          />
        }
        contentContainerStyle={styles.listContent}
      />
    </View>
  );

  const renderDetailPane = () => {
    if (selectedStoryId == null) {
      return (
        <View style={[styles.detailEmpty, { backgroundColor: theme.canvas }]}>
          <Ionicons name="reader-outline" size={44} color={theme.textMuted} />
          <Text
            style={{
              color: theme.textPrimary,
              fontSize: type.sizes.title,
              fontWeight: '700',
              marginTop: 14,
            }}
          >
            Select a Story
          </Text>
          <Text
            style={{
              color: theme.textSecondary,
              fontSize: type.sizes.meta,
              marginTop: 6,
              textAlign: 'center',
              maxWidth: 320,
            }}
          >
            Pick a thread from the left pane to read comments and cached articles side by side.
          </Text>
        </View>
      );
    }

    return (
      <StoryDetailPane
        storyId={selectedStoryId}
        embedded
        masterCollapsed={isMasterCollapsed}
        onToggleMasterCollapsed={layout.isDualPane ? toggleMasterPaneCollapsed : undefined}
        onSelectStory={(nextId) => setSelectedStoryId(nextId)}
        onStoryHidden={() => setSelectedStoryId(null)}
      />
    );
  };

  return (
    <SplitLayout
      master={renderMasterFeed()}
      detail={renderDetailPane()}
      masterCollapsed={isMasterCollapsed}
      showDetailInCompact={false}
    />
  );
}

const styles = StyleSheet.create({
  masterContainer: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  brandRow: {
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  brandBadge: {
    width: 24,
    height: 24,
    borderRadius: 6,
    flexShrink: 0,
    overflow: 'hidden',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: 10,
  },
  iconBtn: {
    padding: 4,
    position: 'relative',
  },
  badge: {
    position: 'absolute',
    top: -2,
    right: -4,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  feedsBarWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  feedsBarContent: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  feedChip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  listContent: {
    paddingBottom: 32,
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 48,
  },
  detailEmpty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
});
