import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { searchAlgolia } from '@/api/algoliaClient';
import type { AlgoliaSearchHit } from '@/api/types';
import { StatusDot } from '@/components/StatusDot';
import { searchRepo } from '@/db/repositories';
import type { OfflineSearchResult } from '@/db/types';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useNavigationStore } from '@/store/navigationStore';
import { htmlToPlainText } from '@/utils/htmlParser';
import { formatRelativeTime } from '@/utils/timeFormat';
import { extractDomain } from '@/utils/urlNormalizer';

type SourceFilter = 'all' | 'story' | 'comment' | 'article';

interface UnifiedSearchItem {
  key: string;
  mode: 'offline' | 'online';
  source: 'story' | 'comment' | 'article';
  storyId: number;
  title: string;
  author: string;
  domain: string | null;
  snippet: string;
  time: number;
}

export default function SearchScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const type = useTypography();
  const { isEffectivelyOnline } = useNetworkStatus();

  const setSelectedStoryId = useNavigationStore((s) => s.setSelectedStoryId);
  const setActiveDetailTab = useNavigationStore((s) => s.setActiveDetailTab);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SourceFilter>('all');
  const [offlineResults, setOfflineResults] = useState<OfflineSearchResult[]>([]);
  const [onlineResults, setOnlineResults] = useState<AlgoliaSearchHit[]>([]);
  const [searchingOnline, setSearchingOnline] = useState(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [showOnlineResults, setShowOnlineResults] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setOfflineResults([]);
      setOnlineResults([]);
      setShowOnlineResults(false);
      setOnlineError(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      void searchRepo
        .searchOffline(trimmed, 60)
        .then((rows) => {
          if (!cancelled) {
            setOfflineResults(rows);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setOfflineResults([]);
          }
        });
    }, 90);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const handleSearchOnline = useCallback(async () => {
    const trimmed = query.trim();
    if (!trimmed || !isEffectivelyOnline) return;

    setSearchingOnline(true);
    setOnlineError(null);
    setShowOnlineResults(true);
    try {
      const res = await searchAlgolia(trimmed, 0);
      setOnlineResults(res.hits ?? []);
    } catch (err) {
      setOnlineError(err instanceof Error ? err.message : 'Online search failed');
    } finally {
      setSearchingOnline(false);
    }
  }, [query, isEffectivelyOnline]);

  const displayedItems = useMemo<UnifiedSearchItem[]>(() => {
    if (showOnlineResults) {
      const mapped: UnifiedSearchItem[] = [];
      for (const hit of onlineResults) {
        const isComment = hit._tags?.includes('comment') || Boolean(hit.comment_text);
        const storyId = isComment
          ? hit.story_id ?? Number.parseInt(hit.objectID, 10)
          : Number.parseInt(hit.objectID, 10);
        if (!Number.isFinite(storyId) || storyId <= 0) continue;

        const source: 'story' | 'comment' = isComment ? 'comment' : 'story';
        if (filter !== 'all' && filter !== source) continue;

        const rawSnippet = isComment ? hit.comment_text ?? '' : hit.story_text ?? '';
        const plain = htmlToPlainText(rawSnippet);
        mapped.push({
          key: `online-${hit.objectID}`,
          mode: 'online',
          source,
          storyId,
          title: hit.title ?? hit.story_title ?? `Thread #${storyId}`,
          author: hit.author ?? '[unknown]',
          domain: extractDomain(hit.url ?? hit.story_url ?? null),
          snippet: plain.length > 180 ? `${plain.slice(0, 177)}...` : plain,
          time: hit.created_at_i ?? 0,
        });
      }
      return mapped;
    }

    return offlineResults
      .filter((r) => filter === 'all' || r.source === filter)
      .map((r) => ({
        key: `offline-${r.source}-${r.id}`,
        mode: 'offline' as const,
        source: r.source,
        storyId: r.story_id,
        title: r.title,
        author: r.author,
        domain: r.domain,
        snippet: r.snippet,
        time: r.time,
      }));
  }, [showOnlineResults, onlineResults, offlineResults, filter]);

  const handlePressResult = (item: UnifiedSearchItem) => {
    setSelectedStoryId(item.storyId);
    if (item.source === 'article') {
      setActiveDetailTab('article');
      router.push({ pathname: '/reader/[id]', params: { id: String(item.storyId) } });
    } else {
      setActiveDetailTab('comments');
      router.push({ pathname: '/item/[id]', params: { id: String(item.storyId) } });
    }
  };

  const sourceBadgeColor = (source: 'story' | 'comment' | 'article') => {
    switch (source) {
      case 'article':
        return { bg: `${theme.statusOnline}1F`, fg: theme.statusOnline, label: 'Article' };
      case 'comment':
        return { bg: theme.accentSoft, fg: theme.accent, label: 'Comment' };
      case 'story':
      default:
        return { bg: theme.surfaceSecondary, fg: theme.textPrimary, label: 'Story' };
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.canvas }]}>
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
        <Pressable
          onPress={() => router.back()}
          hitSlop={10}
          style={styles.iconBtn}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Ionicons name="arrow-back" size={22} color={theme.textPrimary} />
        </Pressable>

        <View
          style={[
            styles.searchBox,
            { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
          ]}
        >
          <Ionicons name="search" size={16} color={theme.textMuted} />
          <TextInput
            value={query}
            onChangeText={(text) => {
              setQuery(text);
              if (showOnlineResults) setShowOnlineResults(false);
            }}
            placeholder="Search cached stories, comments, articles..."
            placeholderTextColor={theme.textMuted}
            autoFocus
            returnKeyType="search"
            style={[styles.input, { color: theme.textPrimary, fontSize: type.sizes.body }]}
          />
          {query.length > 0 && (
            <Pressable onPress={() => setQuery('')} hitSlop={8}>
              <Ionicons name="close-circle" size={17} color={theme.textMuted} />
            </Pressable>
          )}
        </View>

        <StatusDot />
      </View>

      {/* Filter & Mode Bar */}
      <View
        style={[
          styles.filterBar,
          { backgroundColor: theme.surface, borderBottomColor: theme.border },
        ]}
      >
        <View style={styles.filterChips}>
          {(['all', 'story', 'comment', 'article'] as SourceFilter[]).map((f) => {
            const active = filter === f;
            const label =
              f === 'all' ? 'All' : f === 'story' ? 'Stories' : f === 'comment' ? 'Comments' : 'Articles';
            return (
              <Pressable
                key={f}
                onPress={() => setFilter(f)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? theme.accent : theme.surfaceSecondary,
                    borderColor: active ? theme.accent : theme.border,
                  },
                ]}
              >
                <Text
                  style={{
                    color: active ? theme.accentText : theme.textSecondary,
                    fontSize: type.sizes.xs,
                    fontWeight: '700',
                  }}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {isEffectivelyOnline && query.trim().length > 0 && (
          <Pressable
            onPress={() => {
              if (showOnlineResults) {
                setShowOnlineResults(false);
              } else {
                void handleSearchOnline();
              }
            }}
            style={[
              styles.onlineBtn,
              {
                backgroundColor: showOnlineResults ? theme.accentSoft : theme.surfaceSecondary,
                borderColor: showOnlineResults ? theme.accent : theme.border,
              },
            ]}
          >
            {searchingOnline ? (
              <ActivityIndicator size="small" color={theme.accent} />
            ) : (
              <Text
                style={{
                  color: showOnlineResults ? theme.accent : theme.textPrimary,
                  fontSize: type.sizes.xs,
                  fontWeight: '700',
                }}
              >
                {showOnlineResults ? 'Show Offline FTS5' : 'Search Online (Algolia)'}
              </Text>
            )}
          </Pressable>
        )}
      </View>

      {onlineError && showOnlineResults && (
        <View style={[styles.errorBanner, { backgroundColor: theme.dangerSoft }]}>
          <Text style={{ color: theme.danger, fontSize: type.sizes.caption }}>{onlineError}</Text>
        </View>
      )}

      <FlashList
        data={displayedItems}
        keyExtractor={(item) => item.key}
        maintainVisibleContentPosition={{ disabled: true }}
        drawDistance={600}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Ionicons name="search-outline" size={38} color={theme.textMuted} />
            <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700', marginTop: 12 }}>
              {query.trim().length === 0
                ? 'Instant Offline FTS5 Search'
                : searchingOnline
                  ? 'Searching Algolia...'
                  : 'No Matches Found'}
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, marginTop: 6, textAlign: 'center', maxWidth: 300 }}>
              {query.trim().length === 0
                ? 'Type keywords to instantly search cached story titles, comment threads, and downloaded articles.'
                : showOnlineResults
                  ? 'No online results returned by Algolia for this query.'
                  : isEffectivelyOnline
                    ? 'No matches in your local offline cache. Tap "Search Online (Algolia)" above to search all of Hacker News.'
                    : 'No matches in your offline cache.'}
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          const badge = sourceBadgeColor(item.source);
          return (
            <Pressable
              onPress={() => handlePressResult(item)}
              style={[
                styles.resultCard,
                { backgroundColor: theme.surface, borderBottomColor: theme.border },
              ]}
            >
              <View style={styles.resultTop}>
                <View style={[styles.sourceBadge, { backgroundColor: badge.bg }]}>
                  <Text style={{ color: badge.fg, fontSize: 10, fontWeight: '700' }}>
                    {badge.label}
                  </Text>
                </View>
                {item.mode === 'online' && (
                  <View style={[styles.sourceBadge, { backgroundColor: theme.surfaceSecondary }]}>
                    <Text style={{ color: theme.textMuted, fontSize: 10, fontWeight: '600' }}>
                      Algolia
                    </Text>
                  </View>
                )}
                {item.domain && (
                  <Text style={{ color: theme.textMuted, fontSize: type.sizes.xs }} numberOfLines={1}>
                    {item.domain}
                  </Text>
                )}
                <Text style={{ color: theme.textMuted, fontSize: type.sizes.xs, marginLeft: 'auto' }}>
                  {item.author} • {formatRelativeTime(item.time)}
                </Text>
              </View>

              <Text
                style={{
                  color: theme.textPrimary,
                  fontSize: type.sizes.body,
                  fontWeight: '600',
                  marginTop: 5,
                }}
              >
                {item.title}
              </Text>

              {Boolean(item.snippet) && (
                <Text
                  numberOfLines={3}
                  style={{
                    color: theme.textSecondary,
                    fontSize: type.sizes.meta,
                    lineHeight: type.lineHeights.meta,
                    marginTop: 4,
                  }}
                >
                  {item.snippet}
                </Text>
              )}
            </Pressable>
          );
        }}
        contentContainerStyle={styles.listContent}
      />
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
    paddingHorizontal: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  iconBtn: {
    padding: 4,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 6,
  },
  input: {
    flex: 1,
    paddingVertical: 2,
  },
  filterBar: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  filterChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  chip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  onlineBtn: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  errorBanner: {
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  listContent: {
    paddingBottom: 32,
  },
  resultCard: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  resultTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sourceBadge: {
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 56,
    paddingHorizontal: 24,
  },
});
