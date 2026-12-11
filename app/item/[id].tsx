import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetchAlgoliaItem, normalizeAlgoliaItem } from '@/api/algoliaClient';
import { fetchFirebaseTree } from '@/api/firebaseClient';
import { CommentHtml } from '@/components/CommentHtml';
import { CommentTree } from '@/components/CommentTree';
import { ReaderView } from '@/components/ReaderView';
import { StatusDot } from '@/components/StatusDot';
import { TypographyPopover } from '@/components/TypographyPopover';
import { commentsRepo, outboxRepo, storiesRepo } from '@/db/repositories';
import type { CommentRecord, StoryWithStatus } from '@/db/types';
import { useDbSubscription } from '@/hooks/useDbSubscription';
import { useFoldableLayout } from '@/hooks/useFoldableLayout';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useNavigationStore, type DetailTab } from '@/store/navigationStore';
import { useSessionStore } from '@/store/sessionStore';
import { useSettingsStore } from '@/store/settingsStore';
import { buildSyncRuntimeDeps, getSharedFileStorage, useSyncStore } from '@/store/syncStore';
import { extractAndStoreArticle } from '@/sync/articleExtractor';
import { queueComment, queueVote } from '@/sync/outboxFlusher';
import { formatRelativeTime } from '@/utils/timeFormat';

export interface StoryDetailPaneProps {
  storyId: number;
  embedded?: boolean;
  masterCollapsed?: boolean;
  onToggleMasterCollapsed?: () => void;
  onSelectStory?: (storyId: number) => void;
  onStoryHidden?: (storyId: number) => void;
}

interface ReplyTarget {
  id: number;
  author: string;
  isStory: boolean;
}

const ALLOW_NATIVE_SELECTABLE = Platform.OS === 'ios';

function areStoryRecordsEqual(a: StoryWithStatus | null, b: StoryWithStatus | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.url === b.url &&
    a.domain === b.domain &&
    a.text === b.text &&
    a.author === b.author &&
    a.score === b.score &&
    a.time === b.time &&
    a.descendants === b.descendants &&
    a.comments_cached === b.comments_cached &&
    a.article_status === b.article_status &&
    a.article_error === b.article_error &&
    a.is_read === b.is_read &&
    a.is_bookmarked === b.is_bookmarked &&
    a.is_upvoted === b.is_upvoted
  );
}

function areCommentListsEqual(prev: CommentRecord[], next: CommentRecord[]): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i]!;
    const b = next[i]!;
    if (
      a.id !== b.id ||
      a.parent_id !== b.parent_id ||
      a.author !== b.author ||
      a.text !== b.text ||
      a.time !== b.time ||
      a.depth !== b.depth ||
      a.position !== b.position ||
      a.is_deleted !== b.is_deleted ||
      a.is_dead !== b.is_dead ||
      a.is_upvoted !== b.is_upvoted ||
      a.is_pending !== b.is_pending ||
      a.outbox_id !== b.outbox_id
    ) {
      return false;
    }
  }
  return true;
}

export function StoryDetailPane({
  storyId,
  embedded = false,
  masterCollapsed = false,
  onToggleMasterCollapsed,
  onSelectStory,
  onStoryHidden,
}: StoryDetailPaneProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const type = useTypography();
  const layout = useFoldableLayout();
  const { isEffectivelyOnline } = useNetworkStatus();

  const isAuthenticated = useSessionStore((s) => s.isAuthenticated);
  const username = useSessionStore((s) => s.username);
  const settings = useSettingsStore((s) => s.settings);
  const showToast = useSyncStore((s) => s.showToast);

  const activeDetailTab = useNavigationStore((s) => s.activeDetailTab);
  const setActiveDetailTab = useNavigationStore((s) => s.setActiveDetailTab);
  const draftComments = useNavigationStore((s) => s.draftComments);
  const setDraftComment = useNavigationStore((s) => s.setDraftComment);
  const clearDraftComment = useNavigationStore((s) => s.clearDraftComment);

  const [story, setStory] = useState<StoryWithStatus | null>(null);
  const [comments, setComments] = useState<CommentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshingThread, setRefreshingThread] = useState(false);
  const [downloadingArticle, setDownloadingArticle] = useState(false);
  const [aaOpen, setAaOpen] = useState(false);
  const [replyTarget, setReplyTarget] = useState<ReplyTarget | null>(null);
  const [submittingReply, setSubmittingReply] = useState(false);
  const [editingComment, setEditingComment] = useState<CommentRecord | null>(null);
  const [editingText, setEditingText] = useState('');

  const restoredDraftForStoryRef = useRef<number | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [loadedStory, loadedComments] = await Promise.all([
        storiesRepo.getStoryById(storyId),
        commentsRepo.getCommentsForStory(storyId),
      ]);
      setStory((prev) => (areStoryRecordsEqual(prev, loadedStory) ? prev : loadedStory));
      setComments((prev) => (areCommentListsEqual(prev, loadedComments) ? prev : loadedComments));
    } catch {
      // Keep existing state on transient error
    } finally {
      setLoading(false);
    }
  }, [storyId]);

  useEffect(() => {
    setLoading(true);
    setReplyTarget(null);
    restoredDraftForStoryRef.current = null;
    void loadData();
  }, [storyId, loadData]);

  // Restore any active draft for this thread after fold/unfold or screen transition
  useEffect(() => {
    if (restoredDraftForStoryRef.current === storyId) return;
    if (!story) return;

    if (draftComments[storyId]) {
      setReplyTarget({ id: storyId, author: story.author, isStory: true });
      restoredDraftForStoryRef.current = storyId;
      return;
    }

    const commentWithDraft = comments.find((c) => Boolean(draftComments[c.id]));
    if (commentWithDraft) {
      setReplyTarget({
        id: commentWithDraft.id,
        author: commentWithDraft.author ?? 'user',
        isStory: false,
      });
      restoredDraftForStoryRef.current = storyId;
    }
  }, [storyId, story, comments, draftComments]);

  useDbSubscription(
    ['stories', 'comments', 'articles', 'bookmarks', 'outbox_queue'],
    useCallback(
      (evt) => {
        if (evt.storyId === undefined || evt.storyId === storyId) {
          void loadData();
        }
      },
      [storyId, loadData]
    )
  );

  const refreshThreadFromNetwork = useCallback(
    async (forceToast = false) => {
      if (!isEffectivelyOnline) {
        if (forceToast) {
          showToast('Offline — showing cached comments');
        }
        return;
      }

      setRefreshingThread(true);
      try {
        const timeoutMs = settings.requestTimeoutSec * 1000;
        let payload;
        try {
          const item = await fetchAlgoliaItem(storyId, undefined, timeoutMs);
          payload = normalizeAlgoliaItem(item);
        } catch {
          payload = await fetchFirebaseTree(storyId);
        }

        await storiesRepo.upsertStories([payload.story]);
        await commentsRepo.replaceStoryComments(storyId, payload.comments);
        await storiesRepo.markCommentsSynced(
          storyId,
          payload.story.descendants ?? payload.comments.length
        );
        if (forceToast) {
          showToast('Thread refreshed');
        }
      } catch (err) {
        if (forceToast) {
          showToast(err instanceof Error ? err.message : 'Failed to refresh thread');
        }
      } finally {
        setRefreshingThread(false);
      }
    },
    [isEffectivelyOnline, settings.requestTimeoutSec, storyId, showToast]
  );

  // Auto-fetch missing thread if online and uncached
  useEffect(() => {
    if (!loading && isEffectivelyOnline && (!story || story.comments_cached === 0)) {
      void refreshThreadFromNetwork(false);
    }
  }, [loading, isEffectivelyOnline, story?.id, story?.comments_cached, refreshThreadFromNetwork]);

  const promptSignIn = useCallback(
    (actionLabel: string) => {
      Alert.alert(
        'Hacker News Sign In Required',
        `Sign in to your Hacker News account to ${actionLabel}.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Go to Account Settings',
            onPress: () => {
              router.push('/settings');
            },
          },
        ]
      );
    },
    [router]
  );

  const handleUpvoteStory = useCallback(async () => {
    if (!story) return;
    if (!isAuthenticated) {
      promptSignIn('upvote stories');
      return;
    }
    if (story.is_upvoted === 1) {
      showToast('Already upvoted');
      return;
    }
    const res = await queueVote(story.id, story.id, buildSyncRuntimeDeps());
    if (res.duplicate) {
      showToast('Vote already queued in Outbox');
    } else if (!isEffectivelyOnline) {
      showToast('Queued • Will post when online');
    } else {
      showToast('Upvoted');
    }
  }, [story, isAuthenticated, promptSignIn, showToast, isEffectivelyOnline]);

  const handleUpvoteComment = useCallback(
    (comment: CommentRecord) => {
      void (async () => {
        if (!isAuthenticated) {
          promptSignIn('upvote comments');
          return;
        }
        if (comment.is_upvoted === 1) {
          showToast('Already upvoted');
          return;
        }
        const res = await queueVote(storyId, comment.id, buildSyncRuntimeDeps());
        if (res.duplicate) {
          showToast('Vote already queued in Outbox');
        } else if (!isEffectivelyOnline) {
          showToast('Queued • Will post when online');
        } else {
          showToast('Comment upvoted');
        }
      })();
    },
    [isAuthenticated, promptSignIn, storyId, isEffectivelyOnline, showToast]
  );

  const handleOpenReplyToStory = useCallback(() => {
    if (!story) return;
    if (!isAuthenticated) {
      promptSignIn('reply to stories');
      return;
    }
    setReplyTarget({ id: story.id, author: story.author, isStory: true });
  }, [story, isAuthenticated, promptSignIn]);

  const handleReplyComment = useCallback(
    (comment: CommentRecord) => {
      if (!isAuthenticated) {
        promptSignIn('reply to comments');
        return;
      }
      setReplyTarget({
        id: comment.id,
        author: comment.author ?? 'user',
        isStory: false,
      });
    },
    [isAuthenticated, promptSignIn]
  );

  const handleSubmitReply = async () => {
    if (!replyTarget || !story) return;
    const text = (draftComments[replyTarget.id] ?? '').trim();
    if (!text) return;

    setSubmittingReply(true);
    try {
      await queueComment(story.id, replyTarget.id, text, buildSyncRuntimeDeps(), {
        author: username ?? 'you',
      });
      clearDraftComment(replyTarget.id);
      setReplyTarget(null);
      if (!isEffectivelyOnline) {
        showToast('Queued • Will post when online');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to queue reply');
    } finally {
      setSubmittingReply(false);
    }
  };

  const handleEditPendingComment = useCallback(
    (comment: CommentRecord) => {
      void (async () => {
        if (comment.outbox_id !== null) {
          const outboxItem = await outboxRepo.getById(comment.outbox_id);
          if (outboxItem?.status === 'processing') {
            showToast('Reply is currently sending — cannot edit mid-flight');
            return;
          }
          if (outboxItem?.status === 'synced') {
            showToast('Reply has already been posted');
            return;
          }
        }
        setEditingComment(comment);
        setEditingText(comment.text ?? '');
      })();
    },
    [showToast]
  );

  const handleSaveEditedComment = async () => {
    if (!editingComment) return;
    const trimmed = editingText.trim();
    if (!trimmed) {
      Alert.alert('Empty Comment', 'Comment text cannot be empty.');
      return;
    }
    if (editingComment.outbox_id !== null) {
      const outboxItem = await outboxRepo.getById(editingComment.outbox_id);
      if (outboxItem?.status === 'processing') {
        setEditingComment(null);
        showToast('Reply is currently sending — edit cancelled');
        return;
      }
      if (outboxItem?.status === 'synced') {
        setEditingComment(null);
        showToast('Reply was already posted');
        return;
      }
      await outboxRepo.updateCommentText(editingComment.outbox_id, trimmed);
    } else {
      await commentsRepo.updateOptimisticComment(editingComment.id, trimmed);
    }
    setEditingComment(null);
    setEditingText('');
    showToast('Queued comment updated');
  };

  const handleDeletePendingComment = useCallback(
    (comment: CommentRecord) => {
      void (async () => {
        if (comment.outbox_id !== null) {
          const outboxItem = await outboxRepo.getById(comment.outbox_id);
          if (outboxItem?.status === 'processing') {
            showToast('Reply is currently sending — cannot discard mid-flight');
            return;
          }
          if (outboxItem?.status === 'synced') {
            showToast('Reply has already been posted');
            return;
          }
        }

        Alert.alert(
          'Discard Queued Reply?',
          'Remove this pending reply from the thread and outbox queue?',
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Discard',
              style: 'destructive',
              onPress: () => {
                void (async () => {
                  if (comment.outbox_id !== null) {
                    const latest = await outboxRepo.getById(comment.outbox_id);
                    if (latest?.status === 'processing') {
                      showToast('Reply is currently sending — cannot discard');
                      return;
                    }
                    if (latest?.status === 'synced') {
                      showToast('Reply has already been posted');
                      return;
                    }
                    await outboxRepo.deleteItem(comment.outbox_id);
                  } else {
                    await commentsRepo.deleteOptimisticComment(comment.id);
                  }
                  showToast('Queued reply discarded');
                })();
              },
            },
          ]
        );
      })();
    },
    [showToast]
  );

  const handleToggleBookmark = useCallback(async () => {
    if (!story) return;
    const next = await storiesRepo.toggleBookmark(story.id);
    showToast(next ? 'Saved to bookmarks' : 'Removed from bookmarks');
  }, [story, showToast]);

  const handleHideStory = useCallback(() => {
    if (!story) return;
    Alert.alert('Hide Story', 'Hide this story from your feeds?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Hide',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            await storiesRepo.setHidden(story.id, true);
            showToast('Story hidden');
            if (embedded) {
              onStoryHidden?.(story.id);
            } else {
              router.back();
            }
          })();
        },
      },
    ]);
  }, [story, showToast, embedded, onStoryHidden, router]);

  const handleOpenInBrowser = useCallback(async () => {
    if (!story?.url) return;
    if (!isEffectivelyOnline) {
      showToast('Offline — open cached article instead');
      return;
    }
    try {
      await WebBrowser.openBrowserAsync(story.url);
    } catch {
      await Linking.openURL(story.url).catch(() => {
        Alert.alert('Unable to Open URL', story.url ?? '');
      });
    }
  }, [story?.url, isEffectivelyOnline, showToast]);

  const handleDownloadArticle = useCallback(
    async (targetStoryId: number) => {
      const targetUrl = story?.id === targetStoryId ? story.url : null;
      if (!targetUrl) {
        showToast('No external URL for this story');
        return;
      }
      if (!isEffectivelyOnline) {
        showToast('Go online to download article');
        return;
      }
      setDownloadingArticle(true);
      const baseProgress = story?.comments_cached === 1 ? 0.45 : 0.12;
      useSyncStore.getState().setStoryCacheProgress(targetStoryId, baseProgress);
      try {
        const res = await extractAndStoreArticle(
          targetStoryId,
          targetUrl,
          {
            articleMode: settings.articleMode,
            imageCaching: settings.imageCaching,
            perArticleMaxBytes: settings.perArticleMaxMb * 1024 * 1024,
            timeoutMs: settings.requestTimeoutSec * 1000,
            onProgress: (p) =>
              useSyncStore
                .getState()
                .setStoryCacheProgress(targetStoryId, baseProgress + p * (0.98 - baseProgress)),
          },
          getSharedFileStorage()
        );
        if (res.status === 'cached') {
          showToast('Article cached for offline reading');
        } else {
          showToast(res.error_message ?? 'Article download failed');
        }
      } finally {
        useSyncStore.getState().clearStoryCacheProgress(targetStoryId);
        setDownloadingArticle(false);
      }
    },
    [story, isEffectivelyOnline, settings, showToast]
  );

  const openCachedStory = useCallback(
    (targetId: number) => {
      if (embedded && onSelectStory) {
        onSelectStory(targetId);
      } else {
        router.push({ pathname: '/item/[id]', params: { id: String(targetId) } });
      }
    },
    [embedded, onSelectStory, router]
  );

  const openCachedArticle = useCallback(
    (targetId: number) => {
      if (embedded && targetId === storyId) {
        setActiveDetailTab('article');
      } else {
        router.push({ pathname: '/reader/[id]', params: { id: String(targetId) } });
      }
    },
    [embedded, storyId, setActiveDetailTab, router]
  );

  const openUser = useCallback(
    (user: string) => {
      router.push({ pathname: '/user/[id]', params: { id: user } });
    },
    [router]
  );

  const paneWidth = embedded && !masterCollapsed ? layout.detailWidth : layout.width;
  const isNarrowHeader = paneWidth > 0 && paneWidth < 360;
  const canSplitInPane = layout.canSideBySide && paneWidth >= 600;

  const hasUrl = Boolean(story?.url);
  const resolvedTab: DetailTab = (() => {
    if (!hasUrl) return 'comments';
    if (activeDetailTab === 'split' && !canSplitInPane) return 'comments';
    return activeDetailTab;
  })();

  const availableTabs: Array<{ id: DetailTab; label: string }> = hasUrl
    ? canSplitInPane
      ? [
          { id: 'comments', label: 'Comments' },
          { id: 'article', label: 'Article' },
          { id: 'split', label: 'Side-by-Side' },
        ]
      : [
          { id: 'comments', label: 'Comments' },
          { id: 'article', label: 'Article' },
        ]
    : [{ id: 'comments', label: 'Comments' }];

  const currentDraft = replyTarget ? draftComments[replyTarget.id] ?? '' : '';

  const opHeaderElement = useMemo(() => {
    if (!story) return null;
    return (
      <View
        style={[
          styles.opCard,
          { backgroundColor: theme.surface, borderBottomColor: theme.border },
        ]}
      >
        <Text
          selectable={ALLOW_NATIVE_SELECTABLE}
          style={{
            color: theme.textPrimary,
            fontSize: type.sizes.title,
            lineHeight: type.lineHeights.title,
            fontWeight: '700',
          }}
        >
          {story.title}
        </Text>

        <View style={styles.opMetaRow}>
          {story.domain && (
            <View
              style={[
                styles.domainPill,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
            >
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.xs, fontWeight: '600' }}>
                {story.domain}
              </Text>
            </View>
          )}
          <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
            {story.score} pts •{' '}
          </Text>
          <Pressable onPress={() => openUser(story.author)} hitSlop={6}>
            <Text style={{ color: theme.accent, fontSize: type.sizes.caption, fontWeight: '600' }}>
              {story.author}
            </Text>
          </Pressable>
          <Text style={{ color: theme.textMuted, fontSize: type.sizes.caption }}>
            {' '}
            • {formatRelativeTime(story.time)} • {story.descendants} comments
          </Text>
        </View>

        {Boolean(story.text && story.text.trim()) && (
          <View
            style={[
              styles.selfTextCard,
              { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
            ]}
          >
            <CommentHtml
              html={story.text}
              onOpenCachedStory={openCachedStory}
              onOpenCachedArticle={openCachedArticle}
            />
          </View>
        )}

        <View style={styles.opActionsRow}>
          <Pressable
            onPress={() => {
              void handleUpvoteStory();
            }}
            style={[
              styles.actionChip,
              {
                backgroundColor: story.is_upvoted === 1 ? theme.accentSoft : theme.surfaceSecondary,
                borderColor: story.is_upvoted === 1 ? theme.accent : theme.border,
              },
            ]}
          >
            <Ionicons
              name={story.is_upvoted === 1 ? 'arrow-up-circle' : 'arrow-up-circle-outline'}
              size={15}
              color={story.is_upvoted === 1 ? theme.accent : theme.textPrimary}
            />
            <Text
              style={{
                color: story.is_upvoted === 1 ? theme.accent : theme.textPrimary,
                fontSize: type.sizes.caption,
                fontWeight: '600',
                marginLeft: 4,
              }}
            >
              {story.is_upvoted === 1 ? 'Upvoted' : 'Upvote'}
            </Text>
          </Pressable>

          <Pressable
            onPress={handleOpenReplyToStory}
            style={[
              styles.actionChip,
              { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
            ]}
          >
            <Ionicons name="chatbubble-outline" size={14} color={theme.textPrimary} />
            <Text style={{ color: theme.textPrimary, fontSize: type.sizes.caption, fontWeight: '600', marginLeft: 4 }}>
              Reply
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              void handleToggleBookmark();
            }}
            style={[
              styles.actionChip,
              {
                backgroundColor: story.is_bookmarked === 1 ? theme.accentSoft : theme.surfaceSecondary,
                borderColor: story.is_bookmarked === 1 ? theme.accent : theme.border,
              },
            ]}
          >
            <Ionicons
              name={story.is_bookmarked === 1 ? 'bookmark' : 'bookmark-outline'}
              size={14}
              color={story.is_bookmarked === 1 ? theme.accent : theme.textPrimary}
            />
            <Text
              style={{
                color: story.is_bookmarked === 1 ? theme.accent : theme.textPrimary,
                fontSize: type.sizes.caption,
                fontWeight: '600',
                marginLeft: 4,
              }}
            >
              {story.is_bookmarked === 1 ? 'Saved' : 'Save'}
            </Text>
          </Pressable>

          {story.url && (
            <Pressable
              onPress={() => {
                if (story.article_status === 'cached') {
                  setActiveDetailTab('article');
                } else {
                  void handleDownloadArticle(story.id);
                }
              }}
              disabled={downloadingArticle}
              style={[
                styles.actionChip,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
            >
              <Ionicons
                name={story.article_status === 'cached' ? 'book-outline' : 'cloud-download-outline'}
                size={14}
                color={story.article_status === 'cached' ? theme.statusOnline : theme.textPrimary}
              />
              <Text
                style={{
                  color: story.article_status === 'cached' ? theme.statusOnline : theme.textPrimary,
                  fontSize: type.sizes.caption,
                  fontWeight: '600',
                  marginLeft: 4,
                }}
              >
                {downloadingArticle
                  ? 'Caching...'
                  : story.article_status === 'cached'
                    ? 'Cached'
                    : 'Cache'}
              </Text>
            </Pressable>
          )}

          {story.url && isEffectivelyOnline && (
            <Pressable
              onPress={() => {
                void handleOpenInBrowser();
              }}
              style={[
                styles.actionChip,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
            >
              <Ionicons name="open-outline" size={14} color={theme.textPrimary} />
              <Text style={{ color: theme.textPrimary, fontSize: type.sizes.caption, fontWeight: '600', marginLeft: 4 }}>
                Web
              </Text>
            </Pressable>
          )}

          <Pressable
            onPress={handleHideStory}
            style={[
              styles.actionChip,
              { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
            ]}
          >
            <Ionicons name="eye-off-outline" size={14} color={theme.textMuted} />
          </Pressable>
        </View>
      </View>
    );
  }, [
    story,
    theme,
    type,
    openUser,
    openCachedStory,
    openCachedArticle,
    handleUpvoteStory,
    handleOpenReplyToStory,
    handleToggleBookmark,
    setActiveDetailTab,
    handleDownloadArticle,
    downloadingArticle,
    isEffectivelyOnline,
    handleOpenInBrowser,
    handleHideStory,
  ]);

  const emptySplitCommentsElement = useMemo(
    () => (
      <View style={styles.emptyComments}>
        <Text style={{ color: theme.textMuted, fontSize: type.sizes.meta }}>
          {refreshingThread ? 'Loading comments...' : 'No comments cached yet.'}
        </Text>
      </View>
    ),
    [theme.textMuted, type.sizes.meta, refreshingThread]
  );

  const emptyCommentsElement = useMemo(
    () => (
      <View style={styles.emptyComments}>
        <Text style={{ color: theme.textMuted, fontSize: type.sizes.meta }}>
          {refreshingThread ? 'Loading comments...' : 'No comments yet.'}
        </Text>
      </View>
    ),
    [theme.textMuted, type.sizes.meta, refreshingThread]
  );

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: theme.canvas }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* Top Bar */}
      <View
        style={[
          styles.topBar,
          {
            backgroundColor: theme.surface,
            borderBottomColor: theme.border,
            paddingTop: insets.top + 8,
            paddingHorizontal: isNarrowHeader ? 8 : 12,
            gap: isNarrowHeader ? 6 : 8,
          },
        ]}
      >
        <View style={[styles.topLeft, isNarrowHeader ? { gap: 4 } : null]}>
          {!embedded ? (
            <Pressable
              onPress={() => router.back()}
              hitSlop={10}
              style={[styles.iconBtn, { flexShrink: 0 }]}
              accessibilityRole="button"
              accessibilityLabel="Back"
            >
              <Ionicons name="arrow-back" size={22} color={theme.textPrimary} />
            </Pressable>
          ) : onToggleMasterCollapsed ? (
            <Pressable
              onPress={onToggleMasterCollapsed}
              hitSlop={8}
              style={[
                styles.paneToggleBtn,
                {
                  backgroundColor: masterCollapsed ? theme.accentSoft : theme.surfaceSecondary,
                  borderColor: masterCollapsed ? theme.accent : theme.border,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={
                masterCollapsed ? 'Show story list' : 'Hide story list for full width'
              }
            >
              <Ionicons
                name={masterCollapsed ? 'list-outline' : 'expand-outline'}
                size={15}
                color={masterCollapsed ? theme.accent : theme.textPrimary}
              />
              <Text
                style={{
                  color: masterCollapsed ? theme.accent : theme.textPrimary,
                  fontSize: 12,
                  fontWeight: '700',
                  marginLeft: 4,
                }}
              >
                {masterCollapsed ? 'Stories' : 'Full'}
              </Text>
            </Pressable>
          ) : null}

          {availableTabs.length > 1 ? (
            <View
              style={[
                styles.tabGroup,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
            >
              {availableTabs.map((t) => {
                const active = resolvedTab === t.id;
                return (
                  <Pressable
                    key={t.id}
                    onPress={() => setActiveDetailTab(t.id)}
                    style={[
                      styles.tabPill,
                      isNarrowHeader ? { paddingHorizontal: 7 } : null,
                      active ? { backgroundColor: theme.accent } : null,
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="tail"
                      style={{
                        color: active ? theme.accentText : theme.textSecondary,
                        fontSize: 12,
                        fontWeight: '700',
                      }}
                    >
                      {t.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{
                color: theme.textPrimary,
                fontSize: type.sizes.subhead,
                fontWeight: '700',
                flexShrink: 1,
              }}
            >
              Thread
            </Text>
          )}
        </View>

        <View style={[styles.topRight, isNarrowHeader ? { gap: 4 } : null]}>
          {isEffectivelyOnline && (
            <Pressable
              onPress={() => {
                void refreshThreadFromNetwork(true);
              }}
              disabled={refreshingThread}
              hitSlop={8}
              style={styles.iconBtn}
              accessibilityRole="button"
              accessibilityLabel="Refresh thread"
            >
              {refreshingThread ? (
                <ActivityIndicator size="small" color={theme.accent} />
              ) : (
                <Ionicons name="refresh" size={19} color={theme.textSecondary} />
              )}
            </Pressable>
          )}

          <Pressable
            onPress={() => setAaOpen(true)}
            style={[
              styles.aaButton,
              { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Typography settings"
          >
            <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700' }}>Aa</Text>
          </Pressable>

          {(!embedded || masterCollapsed) && <StatusDot size={isNarrowHeader ? 10 : 12} />}
        </View>
      </View>

      {/* Main Content */}
      {loading && !story ? (
        <View style={styles.centered}>
          <ActivityIndicator size="small" color={theme.accent} />
          <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, marginTop: 10 }}>
            Loading thread...
          </Text>
        </View>
      ) : !story ? (
        <View style={styles.centered}>
          <Ionicons name="cloud-offline-outline" size={34} color={theme.textMuted} />
          <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700', marginTop: 10 }}>
            Story Not Cached
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, marginTop: 4, textAlign: 'center' }}>
            {isEffectivelyOnline
              ? 'Pulling story details from Hacker News...'
              : 'Connect to the internet to fetch this thread.'}
          </Text>
        </View>
      ) : resolvedTab === 'article' ? (
        <ReaderView
          storyId={story.id}
          storyUrl={story.url}
          downloading={downloadingArticle}
          onSwitchToComments={() => setActiveDetailTab('comments')}
          onOpenCachedStory={openCachedStory}
          onOpenCachedArticle={openCachedArticle}
          onDownloadArticle={(id) => {
            void handleDownloadArticle(id);
          }}
        />
      ) : resolvedTab === 'split' && canSplitInPane ? (
        <View style={styles.splitContainer}>
          <View style={[styles.splitHalf, { borderRightColor: theme.border, borderRightWidth: StyleSheet.hairlineWidth }]}>
            <CommentTree
              storyId={story.id}
              storyAuthor={story.author}
              comments={comments}
              listHeaderComponent={opHeaderElement}
              listEmptyComponent={emptySplitCommentsElement}
              onUpvoteComment={handleUpvoteComment}
              onReplyComment={handleReplyComment}
              onEditPendingComment={handleEditPendingComment}
              onDeletePendingComment={handleDeletePendingComment}
              onOpenUser={openUser}
              onOpenCachedStory={openCachedStory}
              onOpenCachedArticle={openCachedArticle}
            />
          </View>
          <View style={styles.splitHalf}>
            <ReaderView
              storyId={story.id}
              storyUrl={story.url}
              downloading={downloadingArticle}
              onOpenCachedStory={openCachedStory}
              onOpenCachedArticle={openCachedArticle}
              onDownloadArticle={(id) => {
                void handleDownloadArticle(id);
              }}
            />
          </View>
        </View>
      ) : (
        <CommentTree
          storyId={story.id}
          storyAuthor={story.author}
          comments={comments}
          listHeaderComponent={opHeaderElement}
          listEmptyComponent={emptyCommentsElement}
          onUpvoteComment={handleUpvoteComment}
          onReplyComment={handleReplyComment}
          onEditPendingComment={handleEditPendingComment}
          onDeletePendingComment={handleDeletePendingComment}
          onOpenUser={openUser}
          onOpenCachedStory={openCachedStory}
          onOpenCachedArticle={openCachedArticle}
        />
      )}

      {/* Reply Composer (bound to navigationStore.draftComments[parentId]) */}
      {replyTarget && (
        <View
          style={[
            styles.composerBox,
            {
              backgroundColor: theme.surface,
              borderTopColor: theme.border,
              paddingBottom: Math.max(insets.bottom, 10),
            },
          ]}
        >
          <View style={styles.composerHeader}>
            <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, fontWeight: '600' }}>
              Replying to {replyTarget.isStory ? 'story by ' : ''}
              <Text style={{ color: theme.accent }}>{replyTarget.author}</Text>
              {!isEffectivelyOnline ? ' • Queues offline' : ''}
            </Text>
            <Pressable
              onPress={() => setReplyTarget(null)}
              hitSlop={8}
              accessibilityLabel="Close reply composer"
            >
              <Ionicons name="close" size={18} color={theme.textSecondary} />
            </Pressable>
          </View>

          <TextInput
            value={currentDraft}
            onChangeText={(text) => setDraftComment(replyTarget.id, text)}
            placeholder="Write your reply (saved automatically as draft)..."
            placeholderTextColor={theme.textMuted}
            multiline
            style={[
              styles.composerInput,
              {
                backgroundColor: theme.surfaceSecondary,
                borderColor: theme.border,
                color: theme.textPrimary,
                fontSize: type.sizes.body,
              },
            ]}
          />

          <View style={styles.composerFooter}>
            <Pressable
              onPress={() => {
                clearDraftComment(replyTarget.id);
                setReplyTarget(null);
              }}
              style={[styles.composerCancelBtn, { borderColor: theme.border }]}
            >
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, fontWeight: '600' }}>
                Discard
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                void handleSubmitReply();
              }}
              disabled={submittingReply || currentDraft.trim().length === 0}
              style={[
                styles.composerSendBtn,
                {
                  backgroundColor:
                    currentDraft.trim().length === 0 ? theme.surfaceSecondary : theme.accent,
                },
              ]}
            >
              <Text
                style={{
                  color: currentDraft.trim().length === 0 ? theme.textMuted : theme.accentText,
                  fontSize: type.sizes.meta,
                  fontWeight: '700',
                }}
              >
                {submittingReply
                  ? 'Sending...'
                  : isEffectivelyOnline
                    ? 'Post Reply'
                    : 'Queue Reply'}
              </Text>
            </Pressable>
          </View>
        </View>
      )}

      {/* Edit Pending Comment Modal */}
      <Modal
        visible={Boolean(editingComment)}
        transparent
        animationType="fade"
        onRequestClose={() => setEditingComment(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700', marginBottom: 10 }}>
              Edit Queued Reply
            </Text>
            <ScrollView style={{ maxHeight: 200 }}>
              <TextInput
                value={editingText}
                onChangeText={setEditingText}
                multiline
                style={[
                  styles.editInput,
                  {
                    backgroundColor: theme.surfaceSecondary,
                    borderColor: theme.border,
                    color: theme.textPrimary,
                    fontSize: type.sizes.body,
                  },
                ]}
              />
            </ScrollView>
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setEditingComment(null)}
                style={[styles.composerCancelBtn, { borderColor: theme.border }]}
              >
                <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, fontWeight: '600' }}>
                  Cancel
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  void handleSaveEditedComment();
                }}
                style={[styles.composerSendBtn, { backgroundColor: theme.accent }]}
              >
                <Text style={{ color: theme.accentText, fontSize: type.sizes.meta, fontWeight: '700' }}>
                  Save Changes
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <TypographyPopover visible={aaOpen} onClose={() => setAaOpen(false)} />
    </KeyboardAvoidingView>
  );
}

export default function ItemDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const storyId = Number.parseInt(String(id ?? ''), 10);
  const layout = useFoldableLayout();
  const setSelectedStoryId = useNavigationStore((s) => s.setSelectedStoryId);
  const theme = useTheme();

  // Keep selectedStoryId synced across fold/unfold transitions
  useEffect(() => {
    if (Number.isFinite(storyId) && storyId > 0) {
      setSelectedStoryId(storyId);
    }
  }, [storyId, layout.isDualPane, setSelectedStoryId]);

  if (!Number.isFinite(storyId) || storyId <= 0) {
    return (
      <View style={[styles.centered, { backgroundColor: theme.canvas }]}>
        <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700' }}>
          Invalid story ID
        </Text>
      </View>
    );
  }

  return <StoryDetailPane storyId={storyId} />;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  topLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  topRight: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: 8,
  },
  iconBtn: {
    padding: 4,
  },
  paneToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    flexShrink: 0,
  },
  aaButton: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  tabGroup: {
    flexDirection: 'row',
    flexShrink: 1,
    minWidth: 0,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    padding: 2,
  },
  tabPill: {
    flexShrink: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 6,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  opCard: {
    padding: 14,
    borderBottomWidth: 1,
  },
  opMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    marginTop: 8,
    gap: 4,
  },
  domainPill: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginRight: 4,
  },
  selfTextCard: {
    marginTop: 12,
    padding: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  opActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
  },
  actionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  splitContainer: {
    flex: 1,
    flexDirection: 'row',
  },
  splitHalf: {
    flex: 1,
    height: '100%',
  },
  emptyComments: {
    padding: 24,
    alignItems: 'center',
  },
  composerBox: {
    borderTopWidth: 1,
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  composerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  composerInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 72,
    maxHeight: 150,
    textAlignVertical: 'top',
  },
  composerFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 8,
  },
  composerCancelBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  composerSendBtn: {
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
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
  editInput: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    minHeight: 110,
    textAlignVertical: 'top',
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 12,
  },
});
