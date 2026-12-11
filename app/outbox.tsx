import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusDot } from '@/components/StatusDot';
import { outboxRepo, storiesRepo } from '@/db/repositories';
import type { OutboxItemRecord, OutboxStatus } from '@/db/types';
import { useDbSubscription } from '@/hooks/useDbSubscription';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useSessionStore } from '@/store/sessionStore';
import { buildSyncRuntimeDeps, useSyncStore } from '@/store/syncStore';
import { flushOutbox } from '@/sync/outboxFlusher';
import { formatRelativeTime } from '@/utils/timeFormat';

interface EnrichedOutboxItem {
  item: OutboxItemRecord;
  storyTitle: string | null;
  commentText: string | null;
}

function parsePayloadText(item: OutboxItemRecord): string | null {
  if (item.action_type !== 'COMMENT') return null;
  try {
    const parsed = JSON.parse(item.payload_json) as { text?: string };
    return parsed.text ?? '';
  } catch {
    return item.payload_json;
  }
}

export default function OutboxScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const type = useTypography();
  const { isEffectivelyOnline } = useNetworkStatus();

  const isAuthenticated = useSessionStore((s) => s.isAuthenticated);
  const sessionExpired = useSessionStore((s) => s.sessionExpired);
  const isOutboxFlushing = useSyncStore((s) => s.isOutboxFlushing);
  const showToast = useSyncStore((s) => s.showToast);

  const [items, setItems] = useState<EnrichedOutboxItem[]>([]);
  const [editingItem, setEditingItem] = useState<OutboxItemRecord | null>(null);
  const [editingText, setEditingText] = useState('');

  const loadOutbox = useCallback(async () => {
    try {
      const rawItems = await outboxRepo.listAll();
      const storyIds = [...new Set(rawItems.map((i) => i.story_id))];
      const storyMap = new Map<number, string>();
      await Promise.all(
        storyIds.map(async (sid) => {
          const s = await storiesRepo.getStoryById(sid);
          if (s) storyMap.set(sid, s.title);
        })
      );

      setItems(
        rawItems.map((item) => ({
          item,
          storyTitle: storyMap.get(item.story_id) ?? null,
          commentText: parsePayloadText(item),
        }))
      );
    } catch {
      // Ignore transient DB read failure
    }
  }, []);

  useEffect(() => {
    void loadOutbox();
  }, [loadOutbox]);

  useDbSubscription(
    ['outbox_queue', 'comments', 'stories'],
    useCallback(() => {
      void loadOutbox();
    }, [loadOutbox])
  );

  const pendingCount = items.filter(
    (e) => e.item.status === 'pending' || e.item.status === 'processing'
  ).length;
  const failedCount = items.filter((e) => e.item.status === 'failed').length;
  const syncedCount = items.filter((e) => e.item.status === 'synced').length;

  const handleRetryOne = async (item: OutboxItemRecord) => {
    if (!isAuthenticated || sessionExpired) {
      Alert.alert('Sign In Required', 'Sign in to Hacker News before retrying queued items.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Go to Settings', onPress: () => router.push('/settings') },
      ]);
      return;
    }
    await outboxRepo.resetForRetry(item.id);
    if (isEffectivelyOnline) {
      await flushOutbox(buildSyncRuntimeDeps());
    } else {
      showToast('Reset to pending — will flush when online');
    }
  };

  const handleRetryAll = async () => {
    if (!isAuthenticated || sessionExpired) {
      Alert.alert('Sign In Required', 'Sign in to Hacker News before retrying queued items.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Go to Settings', onPress: () => router.push('/settings') },
      ]);
      return;
    }
    const failedItems = items.filter((e) => e.item.status === 'failed').map((e) => e.item);
    for (const item of failedItems) {
      await outboxRepo.resetForRetry(item.id);
    }
    if (isEffectivelyOnline) {
      await flushOutbox(buildSyncRuntimeDeps());
    } else {
      showToast(`Reset ${failedItems.length} item(s) — will flush when online`);
    }
  };

  const handleClearSynced = async () => {
    const removed = await outboxRepo.clearSynced();
    if (removed > 0) {
      showToast(`Cleared ${removed} synced item(s)`);
    }
  };

  const handleDelete = (item: OutboxItemRecord) => {
    Alert.alert(
      'Discard Queued Action?',
      item.action_type === 'COMMENT'
        ? 'This will permanently remove your unsent comment.'
        : 'Remove this queued upvote from the outbox?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Discard',
          style: 'destructive',
          onPress: () => {
            void outboxRepo.deleteItem(item.id).then(() => {
              showToast('Outbox item discarded');
            });
          },
        },
      ]
    );
  };

  const handleOpenEdit = (item: OutboxItemRecord, currentText: string | null) => {
    setEditingItem(item);
    setEditingText(currentText ?? '');
  };

  const handleSaveEdit = async () => {
    if (!editingItem) return;
    const trimmed = editingText.trim();
    if (!trimmed) {
      Alert.alert('Empty Comment', 'Comment text cannot be empty.');
      return;
    }
    await outboxRepo.updateCommentText(editingItem.id, trimmed);
    setEditingItem(null);
    setEditingText('');
    showToast('Queued comment updated');
  };

  const statusBadgeColors = (status: OutboxStatus) => {
    switch (status) {
      case 'synced':
        return { bg: `${theme.statusOnline}1F`, fg: theme.statusOnline, label: 'Synced' };
      case 'failed':
        return { bg: theme.dangerSoft, fg: theme.danger, label: 'Failed' };
      case 'processing':
        return { bg: theme.accentSoft, fg: theme.accent, label: 'Sending...' };
      case 'pending':
      default:
        return { bg: theme.surfaceSecondary, fg: theme.statusWarning, label: 'Pending' };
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
            Outbox Queue
          </Text>
        </View>

        <View style={styles.headerRight}>
          {(failedCount > 0 || pendingCount > 0) && (
            <Pressable
              onPress={() => {
                void handleRetryAll();
              }}
              disabled={isOutboxFlushing}
              style={[
                styles.headerChip,
                { backgroundColor: theme.accentSoft, borderColor: theme.accent },
              ]}
            >
              <Text style={{ color: theme.accent, fontSize: type.sizes.caption, fontWeight: '700' }}>
                {isOutboxFlushing ? 'Syncing...' : 'Retry All'}
              </Text>
            </Pressable>
          )}
          {syncedCount > 0 && (
            <Pressable
              onPress={() => {
                void handleClearSynced();
              }}
              style={[
                styles.headerChip,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
            >
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, fontWeight: '600' }}>
                Clear Synced
              </Text>
            </Pressable>
          )}
          <StatusDot />
        </View>
      </View>

      {(!isAuthenticated || sessionExpired) && (
        <View
          style={[
            styles.authBanner,
            { backgroundColor: theme.dangerSoft, borderBottomColor: theme.danger },
          ]}
        >
          <Ionicons name="alert-circle" size={18} color={theme.danger} />
          <Text style={{ color: theme.danger, fontSize: type.sizes.caption, fontWeight: '600', flex: 1, marginLeft: 8 }}>
            {sessionExpired
              ? 'HN session expired — sign in again to send queued items.'
              : 'Sign in to Hacker News to sync queued votes and comments.'}
          </Text>
          <Pressable
            onPress={() => router.push('/settings')}
            style={[styles.signInBtn, { backgroundColor: theme.danger }]}
          >
            <Text style={{ color: '#FFFFFF', fontSize: type.sizes.caption, fontWeight: '700' }}>
              Sign In
            </Text>
          </Pressable>
        </View>
      )}

      <View
        style={[
          styles.summaryRow,
          { backgroundColor: theme.surface, borderBottomColor: theme.border },
        ]}
      >
        <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
          Pending: <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>{pendingCount}</Text>
        </Text>
        <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
          Failed: <Text style={{ color: failedCount > 0 ? theme.danger : theme.textPrimary, fontWeight: '700' }}>{failedCount}</Text>
        </Text>
        <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
          Synced: <Text style={{ color: theme.statusOnline, fontWeight: '700' }}>{syncedCount}</Text>
        </Text>
      </View>

      <FlashList
        data={items}
        keyExtractor={(entry) => String(entry.item.id)}
        maintainVisibleContentPosition={{ disabled: true }}
        drawDistance={600}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Ionicons name="checkmark-done-circle-outline" size={40} color={theme.textMuted} />
            <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700', marginTop: 12 }}>
              Outbox is Empty
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, marginTop: 6, textAlign: 'center', maxWidth: 300 }}>
              Votes and replies you submit while offline appear here with full edit, retry, and discard controls.
            </Text>
          </View>
        }
        renderItem={({ item: entry }) => {
          const { item, storyTitle, commentText } = entry;
          const badge = statusBadgeColors(item.status);
          const isComment = item.action_type === 'COMMENT';
          const canEdit = isComment && (item.status === 'pending' || item.status === 'failed');

          return (
            <View
              style={[
                styles.card,
                { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              <View style={styles.cardTop}>
                <View style={styles.badgeRow}>
                  <View style={[styles.typeBadge, { backgroundColor: theme.surfaceSecondary }]}>
                    <Text style={{ color: theme.textPrimary, fontSize: 11, fontWeight: '700' }}>
                      {isComment ? 'REPLY' : 'UPVOTE'}
                    </Text>
                  </View>
                  <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
                    <Text style={{ color: badge.fg, fontSize: 11, fontWeight: '700' }}>
                      {badge.label}
                    </Text>
                  </View>
                </View>

                <Text style={{ color: theme.textMuted, fontSize: type.sizes.xs }}>
                  {formatRelativeTime(Math.floor(item.created_at / 1000))}
                </Text>
              </View>

              <Pressable
                onPress={() =>
                  router.push({ pathname: '/item/[id]', params: { id: String(item.story_id) } })
                }
              >
                <Text
                  numberOfLines={2}
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.meta,
                    fontWeight: '600',
                    marginTop: 6,
                  }}
                >
                  {storyTitle ?? `Story #${item.story_id}`}
                </Text>
              </Pressable>

              {isComment && commentText !== null && (
                <View
                  style={[
                    styles.commentPreview,
                    { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
                  ]}
                >
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body }}>
                    {commentText}
                  </Text>
                </View>
              )}

              {item.last_error && (
                <View style={[styles.errorBox, { backgroundColor: theme.dangerSoft }]}>
                  <Ionicons name="warning" size={14} color={theme.danger} />
                  <Text style={{ color: theme.danger, fontSize: type.sizes.caption, marginLeft: 6, flex: 1 }}>
                    {item.last_error} (attempts: {item.attempts})
                  </Text>
                </View>
              )}

              {item.status !== 'synced' && (
                <View style={styles.actionsRow}>
                  {canEdit && (
                    <Pressable
                      onPress={() => handleOpenEdit(item, commentText)}
                      style={[
                        styles.actionBtn,
                        { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
                      ]}
                    >
                      <Ionicons name="create-outline" size={14} color={theme.textPrimary} />
                      <Text style={{ color: theme.textPrimary, fontSize: type.sizes.caption, fontWeight: '600', marginLeft: 4 }}>
                        Edit
                      </Text>
                    </Pressable>
                  )}

                  {item.status === 'failed' && (
                    <Pressable
                      onPress={() => {
                        void handleRetryOne(item);
                      }}
                      style={[
                        styles.actionBtn,
                        { backgroundColor: theme.accentSoft, borderColor: theme.accent },
                      ]}
                    >
                      <Ionicons name="refresh" size={14} color={theme.accent} />
                      <Text style={{ color: theme.accent, fontSize: type.sizes.caption, fontWeight: '700', marginLeft: 4 }}>
                        Retry Now
                      </Text>
                    </Pressable>
                  )}

                  <Pressable
                    onPress={() => handleDelete(item)}
                    style={[
                      styles.actionBtn,
                      { backgroundColor: theme.dangerSoft, borderColor: theme.danger },
                    ]}
                  >
                    <Ionicons name="trash-outline" size={14} color={theme.danger} />
                    <Text style={{ color: theme.danger, fontSize: type.sizes.caption, fontWeight: '600', marginLeft: 4 }}>
                      Discard
                    </Text>
                  </Pressable>
                </View>
              )}
            </View>
          );
        }}
        contentContainerStyle={styles.listContent}
      />

      <Modal
        visible={Boolean(editingItem)}
        transparent
        animationType="fade"
        onRequestClose={() => setEditingItem(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700', marginBottom: 10 }}>
              Edit Queued Comment
            </Text>
            <ScrollView style={{ maxHeight: 220 }}>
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
                onPress={() => setEditingItem(null)}
                style={[styles.modalBtn, { borderColor: theme.border }]}
              >
                <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, fontWeight: '600' }}>
                  Cancel
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  void handleSaveEdit();
                }}
                style={[styles.modalBtn, { backgroundColor: theme.accent, borderColor: theme.accent }]}
              >
                <Text style={{ color: theme.accentText, fontSize: type.sizes.meta, fontWeight: '700' }}>
                  Save
                </Text>
              </Pressable>
            </View>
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
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconBtn: {
    padding: 4,
  },
  headerChip: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  authBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  signInBtn: {
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginLeft: 8,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listContent: {
    padding: 12,
    paddingBottom: 32,
  },
  card: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  typeBadge: {
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  statusBadge: {
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  commentPreview: {
    marginTop: 8,
    padding: 10,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 8,
    padding: 8,
    borderRadius: 8,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 56,
    paddingHorizontal: 24,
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
  modalBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
});
