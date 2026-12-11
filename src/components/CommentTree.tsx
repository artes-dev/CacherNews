import { Ionicons } from '@expo/vector-icons';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { CommentRecord } from '@/db/types';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useSettingsStore } from '@/store/settingsStore';
import { formatRelativeTime } from '@/utils/timeFormat';
import { CommentHtml } from './CommentHtml';

export interface FlattenedCommentNode {
  comment: CommentRecord;
  depth: number;
  childCount: number;
  descendantCount: number;
  isCollapsed: boolean;
  isRoot: boolean;
}

export interface BuildCommentTreeOptions {
  storyId?: number;
  collapsedIds?: Set<number>;
}

function compareComments(a: CommentRecord, b: CommentRecord): number {
  const aPending = a.is_pending === 1 ? 1 : 0;
  const bPending = b.is_pending === 1 ? 1 : 0;

  // Server comments come before pending replies under the same parent
  if (aPending !== bPending) {
    return aPending - bPending;
  }

  // Pending optimistic replies: sorted (time ASC, id DESC)
  if (aPending === 1) {
    if (a.time !== b.time) return a.time - b.time;
    return b.id - a.id;
  }

  // Server comments: sorted (position ASC, time ASC, id ASC)
  if (a.position !== b.position) return a.position - b.position;
  if (a.time !== b.time) return a.time - b.time;
  return a.id - b.id;
}

export function buildFlattenedCommentTree(
  comments: CommentRecord[],
  options: BuildCommentTreeOptions = {}
): FlattenedCommentNode[] {
  if (comments.length === 0) return [];

  const collapsedIds = options.collapsedIds ?? new Set<number>();
  const byId = new Map<number, CommentRecord>();
  for (const c of comments) {
    byId.set(c.id, c);
  }

  const childrenMap = new Map<number, CommentRecord[]>();
  const roots: CommentRecord[] = [];

  for (const c of comments) {
    const isRoot =
      (options.storyId !== undefined && c.parent_id === options.storyId) ||
      !byId.has(c.parent_id);

    if (isRoot) {
      roots.push(c);
    } else {
      const list = childrenMap.get(c.parent_id);
      if (list) {
        list.push(c);
      } else {
        childrenMap.set(c.parent_id, [c]);
      }
    }
  }

  roots.sort(compareComments);
  for (const list of childrenMap.values()) {
    list.sort(compareComments);
  }

  const descendantMemo = new Map<number, number>();
  const visiting = new Set<number>();

  const countDescendants = (commentId: number): number => {
    const cached = descendantMemo.get(commentId);
    if (cached !== undefined) return cached;
    if (visiting.has(commentId)) return 0;
    visiting.add(commentId);
    const children = childrenMap.get(commentId) ?? [];
    let total = children.length;
    for (const child of children) {
      total += countDescendants(child.id);
    }
    visiting.delete(commentId);
    descendantMemo.set(commentId, total);
    return total;
  };

  const result: FlattenedCommentNode[] = [];
  const emitted = new Set<number>();

  const visit = (comment: CommentRecord, depth: number, isRoot: boolean) => {
    if (emitted.has(comment.id)) return;
    emitted.add(comment.id);

    const children = childrenMap.get(comment.id) ?? [];
    const descendantCount = countDescendants(comment.id);
    const isCollapsed = collapsedIds.has(comment.id);

    result.push({
      comment,
      depth,
      childCount: children.length,
      descendantCount,
      isCollapsed,
      isRoot,
    });

    if (!isCollapsed) {
      for (const child of children) {
        visit(child, depth + 1, false);
      }
    }
  };

  for (const root of roots) {
    visit(root, 0, true);
  }

  return result;
}

export function computeCollapsedIdsForDepth(
  comments: CommentRecord[],
  defaultCollapseDepth: number
): Set<number> {
  if (defaultCollapseDepth <= 0) return new Set<number>();
  const flat = buildFlattenedCommentTree(comments);
  const collapsed = new Set<number>();
  for (const node of flat) {
    if (node.depth >= defaultCollapseDepth && node.childCount > 0) {
      collapsed.add(node.comment.id);
    }
  }
  return collapsed;
}

export interface CollapseToggleMeta {
  symbol: '[+]' | '[-]';
  countText: string | null;
  accessibilityLabel: string;
}

export function formatCollapseToggleLabel(
  isCollapsed: boolean,
  descendantCount: number,
  author?: string | null
): CollapseToggleMeta {
  const who = author ? ` by ${author}` : '';
  const replyWord = descendantCount === 1 ? 'reply' : 'replies';
  if (isCollapsed) {
    return {
      symbol: '[+]',
      countText: descendantCount > 0 ? `${descendantCount} ${replyWord}` : null,
      accessibilityLabel:
        descendantCount > 0
          ? `Expand comment${who} and ${descendantCount} ${replyWord}`
          : `Expand comment${who}`,
    };
  }
  return {
    symbol: '[-]',
    countText: null,
    accessibilityLabel:
      descendantCount > 0
        ? `Collapse comment${who} and ${descendantCount} ${replyWord}`
        : `Collapse comment${who}`,
  };
}

export interface CommentTreeProps {
  storyId: number;
  storyAuthor?: string;
  comments: CommentRecord[];
  listHeaderComponent?: React.ReactElement | null;
  listEmptyComponent?: React.ReactElement | null;
  onUpvoteComment?: (comment: CommentRecord) => void;
  onReplyComment?: (comment: CommentRecord) => void;
  onEditPendingComment?: (comment: CommentRecord) => void;
  onDeletePendingComment?: (comment: CommentRecord) => void;
  onOpenUser?: (username: string) => void;
  onOpenCachedStory?: (storyId: number) => void;
  onOpenCachedArticle?: (storyId: number) => void;
}

const VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 20 };

const keyExtractorComment = (item: FlattenedCommentNode) => String(item.comment.id);
const getCommentItemType = (item: FlattenedCommentNode) =>
  item.isCollapsed ? 'collapsed' : 'expanded';

export function CommentTree({
  storyId,
  storyAuthor,
  comments,
  listHeaderComponent,
  listEmptyComponent,
  onUpvoteComment,
  onReplyComment,
  onEditPendingComment,
  onDeletePendingComment,
  onOpenUser,
  onOpenCachedStory,
  onOpenCachedArticle,
}: CommentTreeProps) {
  const theme = useTheme();
  const type = useTypography();
  const defaultCollapseDepth = useSettingsStore((s) => s.settings.defaultCollapseDepth);
  const showThreadFab = useSettingsStore((s) => s.settings.showThreadFab);
  const fabHandedness = useSettingsStore((s) => s.settings.fabHandedness);

  const listRef = useRef<FlashListRef<FlattenedCommentNode>>(null);
  const initializedKeyRef = useRef<string | null>(
    comments.length > 0 && comments[0]?.story_id === storyId
      ? `${storyId}:${defaultCollapseDepth}`
      : null
  );
  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(() =>
    comments.length > 0 && comments[0]?.story_id === storyId
      ? computeCollapsedIdsForDepth(comments, defaultCollapseDepth)
      : new Set<number>()
  );
  const currentVisibleIndexRef = useRef(0);

  useEffect(() => {
    currentVisibleIndexRef.current = 0;
  }, [storyId]);

  useEffect(() => {
    const targetKey = `${storyId}:${defaultCollapseDepth}`;
    if (initializedKeyRef.current === targetKey) {
      return;
    }

    if (comments.length === 0 || comments[0]?.story_id !== storyId) {
      initializedKeyRef.current = null;
      setCollapsedIds(new Set<number>());
      return;
    }

    initializedKeyRef.current = targetKey;
    setCollapsedIds(computeCollapsedIdsForDepth(comments, defaultCollapseDepth));
  }, [storyId, defaultCollapseDepth, comments]);

  const flattenedNodes = useMemo(
    () => buildFlattenedCommentTree(comments, { storyId, collapsedIds }),
    [comments, storyId, collapsedIds]
  );

  const rootIndices = useMemo(() => {
    const indices: number[] = [];
    flattenedNodes.forEach((node, idx) => {
      if (node.isRoot) indices.push(idx);
    });
    return indices;
  }, [flattenedNodes]);

  const toggleCollapse = useCallback((commentId: number) => {
    void Haptics.selectionAsync().catch(() => {});
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(commentId)) {
        next.delete(commentId);
      } else {
        next.add(commentId);
      }
      return next;
    });
  }, []);

  const jumpToRoot = useCallback(
    (direction: 'prev' | 'next') => {
      if (rootIndices.length === 0) return;

      const currentIdx = currentVisibleIndexRef.current;
      let targetIndex = rootIndices[0]!;
      if (direction === 'next') {
        const nextRoot = rootIndices.find((idx) => idx > currentIdx);
        targetIndex = nextRoot ?? rootIndices[rootIndices.length - 1]!;
      } else {
        const prevRoots = rootIndices.filter((idx) => idx < currentIdx);
        targetIndex = prevRoots.length > 0 ? prevRoots[prevRoots.length - 1]! : rootIndices[0]!;
      }

      currentVisibleIndexRef.current = targetIndex;
      void listRef.current?.scrollToIndex({
        index: targetIndex,
        animated: true,
        viewPosition: 0,
      });
    },
    [rootIndices]
  );

  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: Array<{ index: number | null }> }) => {
      const first = viewableItems.find((v) => typeof v.index === 'number');
      if (first && typeof first.index === 'number') {
        currentVisibleIndexRef.current = first.index;
      }
    }
  ).current;

  const renderItem = useCallback(
    ({ item }: { item: FlattenedCommentNode }) => {
      const { comment, depth, descendantCount, isCollapsed } = item;
      const isPending = comment.is_pending === 1;
      const isDeleted = comment.is_deleted === 1;
      const isDead = comment.is_dead === 1;
      const isOp = Boolean(storyAuthor && comment.author && comment.author === storyAuthor);
      const isUpvoted = comment.is_upvoted === 1;

      const indentWidth = Math.min(depth, 7) * 14;
      const barColor =
        depth > 0
          ? theme.depthBarColors[(depth - 1) % theme.depthBarColors.length]!
          : 'transparent';
      const collapseMeta = formatCollapseToggleLabel(
        isCollapsed,
        descendantCount,
        isDeleted ? 'deleted' : comment.author
      );

      return (
        <View
          style={[
            styles.rowWrapper,
            {
              backgroundColor: theme.surface,
              borderBottomColor: theme.border,
              paddingLeft: 12 + indentWidth,
            },
          ]}
        >
          {depth > 0 && (
            <View
              style={[
                styles.depthBar,
                {
                  left: 12 + indentWidth - 8,
                  backgroundColor: barColor,
                },
              ]}
            />
          )}

          <View style={styles.headerRow}>
            <Pressable
              onPress={() => toggleCollapse(comment.id)}
              style={styles.authorMeta}
              accessibilityRole="button"
              accessibilityLabel={collapseMeta.accessibilityLabel}
            >
              <Pressable
                onPress={() => {
                  if (comment.author && onOpenUser) {
                    onOpenUser(comment.author);
                  }
                }}
                disabled={!comment.author || !onOpenUser}
                hitSlop={6}
              >
                <Text
                  style={{
                    color: isOp ? theme.accent : theme.textPrimary,
                    fontSize: type.sizes.meta,
                    fontWeight: '700',
                  }}
                >
                  {isDeleted ? '[deleted]' : comment.author ?? '[unknown]'}
                </Text>
              </Pressable>

              {isOp && (
                <View style={[styles.opBadge, { backgroundColor: theme.accentSoft }]}>
                  <Text style={{ color: theme.accent, fontSize: 10, fontWeight: '800' }}>OP</Text>
                </View>
              )}

              {isDead && (
                <View style={[styles.statusTag, { backgroundColor: theme.dangerSoft }]}>
                  <Text style={{ color: theme.danger, fontSize: 10, fontWeight: '700' }}>
                    [dead]
                  </Text>
                </View>
              )}

              <Text style={{ color: theme.textMuted, fontSize: type.sizes.caption }}>
                {formatRelativeTime(comment.time)}
              </Text>
            </Pressable>

            <View style={styles.collapseControls}>
              {collapseMeta.countText && (
                <Pressable
                  onPress={() => toggleCollapse(comment.id)}
                  hitSlop={6}
                  style={[styles.collapsedPill, { backgroundColor: theme.surfaceSecondary }]}
                  accessibilityRole="button"
                  accessibilityLabel={collapseMeta.accessibilityLabel}
                >
                  <Text
                    style={{
                      color: theme.textSecondary,
                      fontSize: type.sizes.xs,
                      fontWeight: '600',
                    }}
                  >
                    {collapseMeta.countText}
                  </Text>
                </Pressable>
              )}

              <Pressable
                onPress={() => toggleCollapse(comment.id)}
                hitSlop={10}
                style={[
                  styles.collapseToggleBtn,
                  isCollapsed
                    ? {
                        backgroundColor: theme.accentSoft,
                        borderColor: theme.accent,
                      }
                    : {
                        backgroundColor: theme.surfaceSecondary,
                        borderColor: theme.border,
                      },
                ]}
                accessibilityRole="button"
                accessibilityLabel={collapseMeta.accessibilityLabel}
                testID={`comment-collapse-toggle-${comment.id}`}
              >
                <Text
                  style={[
                    styles.collapseToggleText,
                    {
                      color: isCollapsed ? theme.accent : theme.textSecondary,
                      fontSize: type.sizes.xs,
                    },
                  ]}
                >
                  {collapseMeta.symbol}
                </Text>
              </Pressable>
            </View>
          </View>

          {isPending && (
            <View
              style={[
                styles.pendingPill,
                {
                  backgroundColor: theme.accentSoft,
                  borderColor: theme.accent,
                },
              ]}
            >
              <Ionicons name="time-outline" size={12} color={theme.accent} />
              <Text
                style={{
                  color: theme.accent,
                  fontSize: type.sizes.xs,
                  fontWeight: '600',
                  marginLeft: 4,
                  flex: 1,
                }}
              >
                Queued • Will post when online
              </Text>
              {onEditPendingComment && (
                <Pressable
                  onPress={() => onEditPendingComment(comment)}
                  hitSlop={6}
                  style={styles.pendingActionBtn}
                >
                  <Text style={{ color: theme.accent, fontSize: type.sizes.xs, fontWeight: '700' }}>
                    Edit
                  </Text>
                </Pressable>
              )}
              {onDeletePendingComment && (
                <Pressable
                  onPress={() => onDeletePendingComment(comment)}
                  hitSlop={6}
                  style={styles.pendingActionBtn}
                >
                  <Text style={{ color: theme.danger, fontSize: type.sizes.xs, fontWeight: '700' }}>
                    Delete
                  </Text>
                </Pressable>
              )}
            </View>
          )}

          {!isCollapsed && (
            <>
              {isDeleted ? (
                <Text
                  style={{
                    color: theme.textMuted,
                    fontSize: type.sizes.body,
                    fontStyle: 'italic',
                    marginTop: 4,
                  }}
                >
                  [deleted]
                </Text>
              ) : (
                <View style={styles.bodyWrapper}>
                  <CommentHtml
                    html={comment.text}
                    dimmed={isDead}
                    onOpenCachedStory={onOpenCachedStory}
                    onOpenCachedArticle={onOpenCachedArticle}
                  />
                </View>
              )}

              {!isDeleted && (
                <View style={styles.actionsRow}>
                  <Pressable
                    onPress={() => onUpvoteComment?.(comment)}
                    disabled={!onUpvoteComment || isPending}
                    hitSlop={6}
                    style={styles.actionBtn}
                    accessibilityRole="button"
                  >
                    <Ionicons
                      name={isUpvoted ? 'arrow-up-circle' : 'arrow-up-circle-outline'}
                      size={15}
                      color={isUpvoted ? theme.accent : theme.textSecondary}
                    />
                    <Text
                      style={{
                        color: isUpvoted ? theme.accent : theme.textSecondary,
                        fontSize: type.sizes.caption,
                        marginLeft: 4,
                        fontWeight: isUpvoted ? '700' : '500',
                      }}
                    >
                      {isUpvoted ? 'Upvoted' : 'Upvote'}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      if (!isPending) onReplyComment?.(comment);
                    }}
                    disabled={isPending || !onReplyComment}
                    hitSlop={6}
                    style={[styles.actionBtn, isPending ? { opacity: 0.55 } : null]}
                    accessibilityRole="button"
                  >
                    <Ionicons
                      name="return-down-back-outline"
                      size={15}
                      color={theme.textSecondary}
                    />
                    <Text
                      style={{
                        color: theme.textSecondary,
                        fontSize: type.sizes.caption,
                        marginLeft: 4,
                      }}
                    >
                      {isPending ? 'Wait for sync to reply' : 'Reply'}
                    </Text>
                  </Pressable>
                </View>
              )}
            </>
          )}
        </View>
      );
    },
    [
      theme,
      type,
      storyAuthor,
      toggleCollapse,
      onOpenUser,
      onEditPendingComment,
      onDeletePendingComment,
      onOpenCachedStory,
      onOpenCachedArticle,
      onUpvoteComment,
      onReplyComment,
    ]
  );

  return (
    <View style={styles.container}>
      <FlashList
        ref={listRef}
        data={flattenedNodes}
        keyExtractor={keyExtractorComment}
        getItemType={getCommentItemType}
        renderItem={renderItem}
        ListHeaderComponent={listHeaderComponent}
        ListEmptyComponent={listEmptyComponent}
        maintainVisibleContentPosition={{ disabled: true }}
        drawDistance={900}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY_CONFIG}
        contentContainerStyle={styles.listContent}
      />

      {showThreadFab && rootIndices.length > 1 && (
        <View
          style={[
            styles.fabContainer,
            fabHandedness === 'left' ? styles.fabLeft : styles.fabRight,
            {
              backgroundColor: theme.surface,
              borderColor: theme.border,
            },
          ]}
        >
          <Pressable
            onPress={() => jumpToRoot('prev')}
            hitSlop={6}
            style={styles.fabBtn}
            accessibilityRole="button"
            accessibilityLabel="Previous root comment"
          >
            <Ionicons name="chevron-up" size={20} color={theme.textPrimary} />
          </Pressable>
          <View style={[styles.fabDivider, { backgroundColor: theme.border }]} />
          <Pressable
            onPress={() => jumpToRoot('next')}
            hitSlop={6}
            style={styles.fabBtn}
            accessibilityRole="button"
            accessibilityLabel="Next root comment"
          >
            <Ionicons name="chevron-down" size={20} color={theme.textPrimary} />
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  listContent: {
    paddingBottom: 96,
  },
  rowWrapper: {
    paddingRight: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  depthBar: {
    position: 'absolute',
    top: 6,
    bottom: 6,
    width: 2.5,
    borderRadius: 2,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  authorMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    flex: 1,
  },
  opBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  statusTag: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  collapsedPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
  },
  collapseControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  collapseToggleBtn: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
    minWidth: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  collapseToggleText: {
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  pendingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginTop: 6,
  },
  pendingActionBtn: {
    marginLeft: 10,
  },
  bodyWrapper: {
    marginTop: 6,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginTop: 8,
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  fabContainer: {
    position: 'absolute',
    bottom: 22,
    borderWidth: 1,
    borderRadius: 24,
    overflow: 'hidden',
    elevation: 5,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  fabRight: {
    right: 16,
  },
  fabLeft: {
    left: 16,
  },
  fabBtn: {
    width: 44,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fabDivider: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
  },
});
