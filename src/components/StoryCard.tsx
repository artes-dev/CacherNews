import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useMemo } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  GestureDetector,
  usePanGesture,
  type PanGestureActiveEvent,
} from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import type { StoryWithStatus } from '@/db/types';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useSettingsStore } from '@/store/settingsStore';
import { useSyncStore } from '@/store/syncStore';
import { formatRelativeTime } from '@/utils/timeFormat';
import { CacheProgressPie } from './CacheProgressPie';

const LEFT_ACTION_WIDTH = 92;
const RIGHT_ACTION_BTN_WIDTH = 72;
const SWIPE_SPRING_CONFIG = {
  damping: 26,
  stiffness: 280,
  overshootClamping: true,
};

export interface StoryCardProps {
  story: StoryWithStatus;
  rank?: number | null;
  isSelected?: boolean;
  onPress?: (story: StoryWithStatus) => void;
  onOpenComments?: (story: StoryWithStatus) => void;
  onOpenUser?: (username: string) => void;
  onToggleBookmark?: (story: StoryWithStatus) => void;
  onToggleRead?: (story: StoryWithStatus) => void;
  onDownloadArticle?: (story: StoryWithStatus) => void;
  onLongPress?: (story: StoryWithStatus) => void;
}

export const StoryCard = React.memo(function StoryCard({
  story,
  rank,
  isSelected = false,
  onPress,
  onOpenComments,
  onOpenUser,
  onToggleBookmark,
  onToggleRead,
  onDownloadArticle,
  onLongPress,
}: StoryCardProps) {
  const theme = useTheme();
  const type = useTypography();
  const listDensity = useSettingsStore((s) => s.settings.listDensity);
  const showMetadataPills = useSettingsStore((s) => s.settings.showMetadataPills);
  const showDomainBadges = useSettingsStore((s) => s.settings.showDomainBadges);
  const showCacheIcons = useSettingsStore((s) => s.settings.showCacheIcons);
  const cacheProgress = useSyncStore((s) => s.storyCacheProgress[story.id]);
  const isCachingEntry = cacheProgress !== undefined;

  const translateX = useSharedValue(0);
  const startX = useSharedValue(0);

  const isRead = story.is_read === 1;
  const isBookmarked = story.is_bookmarked === 1;
  const displayRank = rank ?? story.rank;
  const isSelfPost = !story.url;
  const fullyCached = story.comments_cached === 1 && (isSelfPost || story.article_status === 'cached');

  const canSwipeRead = Boolean(onToggleRead);
  const canSwipeCache = Boolean(
    onDownloadArticle && !isSelfPost && story.article_status !== 'cached'
  );
  const hasLeftActions = Boolean(onToggleBookmark);
  const maxLeftDrag = hasLeftActions ? LEFT_ACTION_WIDTH : 0;
  const maxRightDrag =
    (canSwipeRead ? RIGHT_ACTION_BTN_WIDTH : 0) + (canSwipeCache ? RIGHT_ACTION_BTN_WIDTH : 0);
  const hasRightActions = maxRightDrag > 0;

  // Reset swipe offset when FlashList recycles a cell for a different story
  useEffect(() => {
    translateX.value = 0;
    startX.value = 0;
  }, [story.id, translateX, startX]);

  // Clamp swipe offset if the Cache button disappears after background caching finishes
  useEffect(() => {
    if (translateX.value < -maxRightDrag) {
      translateX.value = withSpring(-maxRightDrag, SWIPE_SPRING_CONFIG);
    }
  }, [maxRightDrag, translateX]);

  const closeSwipe = useCallback(() => {
    translateX.value = withSpring(0, SWIPE_SPRING_CONFIG);
  }, [translateX]);

  const panConfig = useMemo(
    () => ({
      enabled: hasLeftActions || hasRightActions,
      // Require a deliberate 32dp horizontal drag and yield immediately on 8dp vertical scroll
      activeOffsetX: [-32, 32] as [number, number],
      failOffsetY: [-8, 8] as [number, number],
      onActivate: () => {
        'worklet';
        startX.value = translateX.value;
      },
      onUpdate: (event: PanGestureActiveEvent) => {
        'worklet';
        const next = startX.value + event.translationX;
        translateX.value = Math.max(-maxRightDrag, Math.min(maxLeftDrag, next));
      },
      onDeactivate: (event: PanGestureActiveEvent) => {
        'worklet';
        const projected = translateX.value + event.velocityX * 0.06;
        let dest = 0;
        if (maxLeftDrag > 0 && projected > maxLeftDrag * 0.45) {
          dest = maxLeftDrag;
        } else if (maxRightDrag > 0 && projected < -maxRightDrag * 0.45) {
          dest = -maxRightDrag;
        }
        translateX.value = withSpring(dest, SWIPE_SPRING_CONFIG);
      },
    }),
    [hasLeftActions, hasRightActions, maxLeftDrag, maxRightDrag, startX, translateX]
  );

  const panGesture = usePanGesture(panConfig);

  const cardAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const leftTrayAnimatedStyle = useAnimatedStyle(() => ({
    opacity: translateX.value > 1 ? 1 : 0,
  }));

  const rightTrayAnimatedStyle = useAnimatedStyle(() => ({
    opacity: translateX.value < -1 ? 1 : 0,
  }));

  const verticalPad =
    listDensity === 'compact' ? 8 : listDensity === 'spacious' ? 16 : 12;

  const handlePressCacheDot = () => {
    if (isCachingEntry) {
      const pct = Math.round(cacheProgress * 100);
      Alert.alert(
        'Caching Offline',
        `Downloading this entry for offline reading (${pct}%).`
      );
      return;
    }

    if (story.article_status === 'failed') {
      Alert.alert(
        'Article Cache Failed',
        story.article_error ?? 'Could not download article for offline reading.',
        onDownloadArticle
          ? [
              { text: 'Dismiss', style: 'cancel' },
              { text: 'Retry Download', onPress: () => onDownloadArticle(story) },
            ]
          : [{ text: 'OK' }]
      );
      return;
    }

    if (fullyCached) {
      Alert.alert(
        'Cached Offline',
        isSelfPost
          ? 'This discussion and its comments are cached for offline reading.'
          : 'This article and its comments are cached for offline reading.'
      );
      return;
    }

    if (story.article_status === 'cached') {
      Alert.alert('Article Cached Only', 'The article is saved offline. Comments are not cached yet.');
      return;
    }

    if (story.comments_cached === 1) {
      Alert.alert(
        'Comments Cached Only',
        'Comments are saved offline, and the linked article is not cached yet.',
        onDownloadArticle
          ? [
              { text: 'Close', style: 'cancel' },
              { text: 'Cache Article Now', onPress: () => onDownloadArticle(story) },
            ]
          : [{ text: 'OK' }]
      );
    }
  };

  const renderCacheIndicator = () => {
    if (!showCacheIcons) return null;

    if (isCachingEntry) {
      const pct = Math.round(cacheProgress * 100);
      return (
        <Pressable
          onPress={handlePressCacheDot}
          hitSlop={8}
          style={styles.cacheDotHit}
          accessibilityRole="button"
          accessibilityLabel={`Caching offline (${pct}%)`}
        >
          <CacheProgressPie
            progress={cacheProgress}
            size={12}
            color={theme.statusOnline}
          />
        </Pressable>
      );
    }

    let dotColor = `${theme.textMuted}66`;
    let label = 'Not cached offline yet';

    if (fullyCached) {
      dotColor = theme.statusOnline;
      label = isSelfPost
        ? 'Discussion cached offline'
        : 'Comments and article cached offline';
    } else if (story.article_status === 'cached') {
      dotColor = theme.statusWarning;
      label = 'Article cached offline, comments not yet cached';
    } else if (story.article_status === 'failed') {
      dotColor = theme.danger;
      label = 'Article download failed';
    } else if (story.comments_cached === 1) {
      dotColor = theme.statusWarning;
      label = 'Comments cached offline, article not yet cached';
    }

    return (
      <Pressable
        onPress={handlePressCacheDot}
        hitSlop={8}
        style={styles.cacheDotHit}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        <View
          style={[
            styles.cacheDot,
            {
              backgroundColor: dotColor,
              borderColor: `${dotColor}44`,
            },
          ]}
        />
      </Pressable>
    );
  };

  const renderLeftActions = () => (
    <Animated.View style={[styles.leftTrayWrap, leftTrayAnimatedStyle]}>
      <Pressable
        onPress={() => {
          closeSwipe();
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          onToggleBookmark?.(story);
        }}
        style={[styles.swipeActionLeft, { backgroundColor: theme.swipeBookmark }]}
        accessibilityRole="button"
        accessibilityLabel={isBookmarked ? 'Remove bookmark' : 'Bookmark story'}
      >
        <Ionicons
          name={isBookmarked ? 'bookmark' : 'bookmark-outline'}
          size={20}
          color="#FFFFFF"
        />
        <Text style={styles.swipeActionLabel}>
          {isBookmarked ? 'Unbookmark' : 'Bookmark'}
        </Text>
      </Pressable>
    </Animated.View>
  );

  const renderRightActions = () => (
    <Animated.View style={[styles.rightTrayWrap, rightTrayAnimatedStyle]}>
      <View style={styles.swipeTrayRight}>
        {canSwipeRead && (
          <Pressable
            onPress={() => {
              closeSwipe();
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onToggleRead?.(story);
            }}
            style={[styles.swipeActionRightBtn, { backgroundColor: theme.swipeRead }]}
            accessibilityRole="button"
            accessibilityLabel={isRead ? 'Mark unread' : 'Mark read'}
          >
            <Ionicons
              name={isRead ? 'mail-unread-outline' : 'checkmark-done-outline'}
              size={19}
              color="#FFFFFF"
            />
            <Text style={styles.swipeActionLabel}>{isRead ? 'Unread' : 'Read'}</Text>
          </Pressable>
        )}

        {canSwipeCache && (
          <Pressable
            onPress={() => {
              closeSwipe();
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onDownloadArticle?.(story);
            }}
            style={[styles.swipeActionRightBtn, { backgroundColor: theme.swipeDownload }]}
            accessibilityRole="button"
            accessibilityLabel={
              story.article_status === 'failed' ? 'Retry article cache' : 'Download article'
            }
          >
            <Ionicons
              name={
                story.article_status === 'failed' ? 'refresh-outline' : 'cloud-download-outline'
              }
              size={19}
              color="#FFFFFF"
            />
            <Text style={styles.swipeActionLabel}>
              {story.article_status === 'failed' ? 'Retry' : 'Cache'}
            </Text>
          </Pressable>
        )}
      </View>
    </Animated.View>
  );

  return (
    <View style={[styles.swipeContainer, { backgroundColor: theme.surface }]}>
      <View style={styles.actionsBackdrop} pointerEvents="box-none">
        {hasLeftActions ? renderLeftActions() : <View />}
        {hasRightActions ? renderRightActions() : <View />}
      </View>

      <GestureDetector gesture={panGesture} touchAction="pan-y">
        <Animated.View
          style={[
            styles.cardSurfaceWrap,
            { backgroundColor: theme.surface },
            cardAnimatedStyle,
          ]}
        >
          <Pressable
            onPress={() => {
              if (Math.abs(translateX.value) > 4) {
                closeSwipe();
                return;
              }
              onPress?.(story);
            }}
            onLongPress={() => {
              if (Math.abs(translateX.value) > 4) {
                closeSwipe();
                return;
              }
              onLongPress?.(story);
            }}
            style={[
              styles.card,
              {
                backgroundColor: isSelected ? theme.accentSoft : theme.surface,
                borderBottomColor: theme.border,
                paddingVertical: verticalPad,
                borderLeftColor: isSelected ? theme.accent : 'transparent',
                borderLeftWidth: isSelected ? 3 : 0,
              },
            ]}
            accessibilityRole="button"
          >
        <View style={styles.mainRow}>
          {displayRank != null && (
            <Text
              style={[
                styles.rank,
                {
                  color: theme.textMuted,
                  fontSize: type.sizes.meta,
                },
              ]}
            >
              {displayRank}.
            </Text>
          )}

          <View style={styles.contentCol}>
            <View style={styles.titleRow}>
              <Text
                style={{
                  color: isRead ? theme.textMuted : theme.textPrimary,
                  fontSize: type.sizes.body,
                  lineHeight: type.lineHeights.subhead,
                  fontWeight: isRead ? '400' : '600',
                  flex: 1,
                }}
              >
                {story.title}
              </Text>
              {isBookmarked && (
                <Ionicons
                  name="bookmark"
                  size={14}
                  color={theme.accent}
                  style={{ marginLeft: 6, marginTop: 3 }}
                />
              )}
            </View>

            <View style={styles.pillsRow}>
              {renderCacheIndicator()}

              {showDomainBadges && story.domain && (
                <View
                  style={[
                    styles.domainPill,
                    { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
                  ]}
                >
                  <Text
                    style={{
                      color: theme.textSecondary,
                      fontSize: type.sizes.xs,
                      fontWeight: '500',
                    }}
                    numberOfLines={1}
                  >
                    {story.domain}
                  </Text>
                </View>
              )}

              {story.article_status === 'cached' && story.article_read_time != null && (
                <Text style={{ color: theme.textMuted, fontSize: type.sizes.xs }}>
                  {story.article_read_time}m read
                </Text>
              )}
            </View>

            {showMetadataPills && (
              <View style={styles.metaRow}>
                <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
                  {story.is_upvoted === 1 ? '▲ ' : ''}
                  {story.score} pts
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: type.sizes.caption }}> • </Text>
                <Pressable
                  onPress={() => onOpenUser?.(story.author)}
                  hitSlop={6}
                  disabled={!onOpenUser}
                >
                  <Text
                    style={{
                      color: onOpenUser ? theme.accent : theme.textSecondary,
                      fontSize: type.sizes.caption,
                      fontWeight: '500',
                    }}
                  >
                    {story.author}
                  </Text>
                </Pressable>
                <Text style={{ color: theme.textMuted, fontSize: type.sizes.caption }}>
                  {' '}
                  • {formatRelativeTime(story.time)}
                </Text>
              </View>
            )}
          </View>

          <Pressable
            onPress={() => (onOpenComments ?? onPress)?.(story)}
            hitSlop={8}
            style={[
              styles.commentBtn,
              {
                backgroundColor: theme.surfaceSecondary,
                borderColor: theme.border,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel={`${story.descendants} comments`}
          >
            <Ionicons name="chatbox-outline" size={14} color={theme.textSecondary} />
            <Text
              style={{
                color: theme.textPrimary,
                fontSize: type.sizes.caption,
                fontWeight: '600',
                marginTop: 2,
              }}
            >
              {story.descendants}
            </Text>
          </Pressable>
        </View>
          </Pressable>
        </Animated.View>
      </GestureDetector>
    </View>
  );
});

const styles = StyleSheet.create({
  swipeContainer: {
    position: 'relative',
    overflow: 'hidden',
  },
  actionsBackdrop: {
    ...StyleSheet.absoluteFill,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  leftTrayWrap: {
    height: '100%',
  },
  rightTrayWrap: {
    height: '100%',
  },
  cardSurfaceWrap: {
    width: '100%',
  },
  card: {
    paddingHorizontal: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  mainRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  rank: {
    minWidth: 28,
    paddingTop: 2,
    fontWeight: '600',
  },
  contentCol: {
    flex: 1,
    paddingRight: 10,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  pillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 5,
  },
  domainPill: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 2,
    maxWidth: 180,
  },
  cacheDotHit: {
    paddingVertical: 2,
    paddingHorizontal: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cacheDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    borderWidth: 1.5,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    marginTop: 5,
  },
  commentBtn: {
    minWidth: 44,
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  swipeActionLeft: {
    justifyContent: 'center',
    alignItems: 'center',
    width: LEFT_ACTION_WIDTH,
    height: '100%',
    paddingHorizontal: 8,
  },
  swipeTrayRight: {
    flexDirection: 'row',
    height: '100%',
  },
  swipeActionRightBtn: {
    justifyContent: 'center',
    alignItems: 'center',
    width: RIGHT_ACTION_BTN_WIDTH,
    height: '100%',
    paddingHorizontal: 6,
  },
  swipeActionLabel: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
    marginTop: 3,
  },
});
