import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { APP_CONTACT } from '@/constants/contact';
import { articlesRepo, metaRepo, outboxRepo } from '@/db/repositories';
import type { StorageStats } from '@/db/types';
import { useDbSubscription } from '@/hooks/useDbSubscription';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useSyncProgress } from '@/hooks/useSyncProgress';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useSettingsStore } from '@/store/settingsStore';
import { buildSyncRuntimeDeps, useSyncStore } from '@/store/syncStore';
import { flushOutbox } from '@/sync/outboxFlusher';
import { LAST_ROLLING_SYNC_META_KEY, runRollingArticleCache, runRollingSync } from '@/sync/rollingSync';
import { formatBytes, formatRelativeTime, formatTimestamp } from '@/utils/timeFormat';

export interface StatusSheetProps {
  visible?: boolean;
  onClose?: () => void;
  onOpenOutbox?: () => void;
  onOpenContact?: () => void;
}

interface SheetStats {
  storage: StorageStats;
  lastSyncAt: number;
  outbox: { votes: number; comments: number; failed: number };
}

const EMPTY_STATS: SheetStats = {
  storage: {
    storyCount: 0,
    commentCount: 0,
    cachedArticleCount: 0,
    failedArticleCount: 0,
    articleBytes: 0,
    imageBytes: 0,
    totalBytes: 0,
  },
  lastSyncAt: 0,
  outbox: { votes: 0, comments: 0, failed: 0 },
};

export function StatusSheet({ visible, onClose, onOpenOutbox, onOpenContact }: StatusSheetProps) {
  const theme = useTheme();
  const type = useTypography();
  const { isEffectivelyOnline, isConnected, networkType, manualOfflineMode } = useNetworkStatus();
  const { isRollingSyncing, isOutboxFlushing, activeFlightJob } = useSyncProgress();

  const storeOpen = useSyncStore((s) => s.isStatusSheetOpen);
  const setStatusSheetOpen = useSyncStore((s) => s.setStatusSheetOpen);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const isVisible = visible ?? storeOpen;
  const closeSheet = useCallback(() => {
    if (onClose) {
      onClose();
    } else {
      setStatusSheetOpen(false);
    }
  }, [onClose, setStatusSheetOpen]);

  const [stats, setStats] = useState<SheetStats>(EMPTY_STATS);

  const loadStats = useCallback(async () => {
    try {
      const [storage, lastSyncAt, outbox] = await Promise.all([
        articlesRepo.getStorageStats(),
        metaRepo.getNumber(LAST_ROLLING_SYNC_META_KEY, 0),
        outboxRepo.getPendingCounts(),
      ]);
      setStats({ storage, lastSyncAt, outbox });
    } catch {
      // Keep previous stats if DB is temporarily unavailable
    }
  }, []);

  useEffect(() => {
    if (isVisible) {
      void loadStats();
    }
  }, [isVisible, loadStats]);

  useDbSubscription(
    ['stories', 'comments', 'articles', 'outbox_queue', 'meta'],
    useCallback(() => {
      if (isVisible) {
        void loadStats();
      }
    }, [isVisible, loadStats])
  );

  const handleToggleOffline = async (value: boolean) => {
    await updateSettings({ manualOfflineMode: value });
    if (!value) {
      const deps = buildSyncRuntimeDeps();
      void flushOutbox(deps).catch(() => {});
    }
  };

  const handleSyncNow = () => {
    const deps = buildSyncRuntimeDeps();
    void runRollingSync(deps, { force: true })
      .then((res) => {
        if (!res.skipped) {
          void runRollingArticleCache(deps).catch(() => {});
        }
      })
      .catch(() => {});
    void flushOutbox(deps).catch(() => {});
  };

  const networkLabel = manualOfflineMode
    ? 'Manual Offline Mode'
    : !isConnected || !isEffectivelyOnline
      ? 'Offline'
      : networkType === 'wifi'
        ? 'Online via Wi-Fi'
        : networkType === 'cellular'
          ? 'Online via Cellular'
          : `Online (${networkType})`;

  const pendingTotal = stats.outbox.votes + stats.outbox.comments;
  const dotColor = isEffectivelyOnline ? theme.statusOnline : theme.statusOffline;

  return (
    <Modal
      visible={isVisible}
      transparent
      animationType="slide"
      onRequestClose={closeSheet}
    >
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={closeSheet} />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.surface,
              borderColor: theme.border,
            },
          ]}
        >
          <View style={[styles.handle, { backgroundColor: theme.border }]} />

          <View style={styles.headerRow}>
            <View style={styles.statusTitleRow}>
              <View style={[styles.statusBadgeDot, { backgroundColor: dotColor }]} />
              <View>
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.title,
                    fontWeight: '700',
                  }}
                >
                  {networkLabel}
                </Text>
                <Text
                  style={{
                    color: theme.textSecondary,
                    fontSize: type.sizes.caption,
                  }}
                >
                  {isRollingSyncing
                    ? 'Rolling cache syncing...'
                    : isOutboxFlushing
                      ? 'Flushing queued actions...'
                      : activeFlightJob?.status === 'running'
                        ? `Flight Sync (${activeFlightJob.stage})`
                        : isEffectivelyOnline
                          ? 'Ready to sync & post'
                          : 'Serving cached offline content'}
                </Text>
              </View>
            </View>

            <Pressable
              onPress={closeSheet}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Close connection sheet"
            >
              <Ionicons name="close" size={22} color={theme.textSecondary} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} style={styles.body}>
            <View
              style={[
                styles.card,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
            >
              <Text
                style={{
                  color: theme.textSecondary,
                  fontSize: type.sizes.caption,
                  fontWeight: '600',
                  marginBottom: 8,
                  textTransform: 'uppercase',
                }}
              >
                Offline Cache
              </Text>
              <View style={styles.statsGrid}>
                <View style={styles.statCell}>
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700' }}>
                    {stats.storage.storyCount}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
                    Threads
                  </Text>
                </View>
                <View style={styles.statCell}>
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700' }}>
                    {stats.storage.commentCount}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
                    Comments
                  </Text>
                </View>
                <View style={styles.statCell}>
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700' }}>
                    {stats.storage.cachedArticleCount}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
                    Articles
                  </Text>
                </View>
                <View style={styles.statCell}>
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700' }}>
                    {formatBytes(stats.storage.totalBytes)}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
                    Disk Size
                  </Text>
                </View>
              </View>
              <Text
                style={{
                  color: theme.textSecondary,
                  fontSize: type.sizes.caption,
                  marginTop: 8,
                }}
              >
                Last sync:{' '}
                {stats.lastSyncAt > 0
                  ? `${formatRelativeTime(Math.floor(stats.lastSyncAt / 1000))} (${formatTimestamp(stats.lastSyncAt)})`
                  : 'Never'}
              </Text>
            </View>

            <View
              style={[
                styles.card,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
            >
              <View style={styles.rowBetween}>
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                    Outbox Queue
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, marginTop: 2 }}>
                    {pendingTotal} pending ({stats.outbox.votes} votes, {stats.outbox.comments} comments)
                    {stats.outbox.failed > 0 ? ` • ${stats.outbox.failed} failed` : ''}
                  </Text>
                </View>
                <Pressable
                  onPress={() => {
                    closeSheet();
                    onOpenOutbox?.();
                  }}
                  style={[styles.pillButton, { backgroundColor: theme.accent }]}
                  accessibilityRole="button"
                >
                  <Text style={{ color: theme.accentText, fontSize: type.sizes.caption, fontWeight: '600' }}>
                    Open Outbox Manager
                  </Text>
                </Pressable>
              </View>
            </View>

            <View
              style={[
                styles.card,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
            >
              <View style={styles.rowBetween}>
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                    Manual Offline Mode
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, marginTop: 2 }}>
                    Block all network calls and queue votes/replies locally
                  </Text>
                </View>
                <Switch
                  value={manualOfflineMode}
                  onValueChange={(val) => {
                    void handleToggleOffline(val);
                  }}
                  trackColor={{ false: theme.border, true: theme.statusOffline }}
                  thumbColor={theme.surface}
                />
              </View>
            </View>

            {isEffectivelyOnline && (
              <Pressable
                onPress={handleSyncNow}
                disabled={isRollingSyncing}
                style={[
                  styles.syncButton,
                  {
                    backgroundColor: theme.accentSoft,
                    borderColor: theme.accent,
                    opacity: isRollingSyncing ? 0.6 : 1,
                  },
                ]}
              >
                <Ionicons name="refresh" size={16} color={theme.accent} />
                <Text
                  style={{
                    color: theme.accent,
                    fontSize: type.sizes.meta,
                    fontWeight: '600',
                    marginLeft: 6,
                  }}
                >
                  {isRollingSyncing ? 'Syncing Rolling Cache...' : 'Refresh Rolling Cache Now'}
                </Text>
              </Pressable>
            )}
            {onOpenContact && (
              <Pressable
                onPress={() => {
                  closeSheet();
                  onOpenContact();
                }}
                style={[
                  styles.card,
                  { backgroundColor: theme.surfaceSecondary, borderColor: theme.border, marginTop: 10, marginBottom: 0 },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Contact Us"
              >
                <View style={styles.rowBetween}>
                  <View style={{ flex: 1, paddingRight: 12 }}>
                    <Text style={{ color: theme.textPrimary, fontSize: type.sizes.body, fontWeight: '600' }}>
                      Contact Us
                    </Text>
                    <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, marginTop: 2 }}>
                      {APP_CONTACT.publisherName} • {APP_CONTACT.email}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
                </View>
              </Pressable>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
  },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 28,
    maxHeight: '82%',
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 14,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  statusTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  statusBadgeDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
  },
  body: {
    flexGrow: 0,
  },
  card: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    marginBottom: 10,
  },
  statsGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  statCell: {
    alignItems: 'flex-start',
    minWidth: 64,
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  pillButton: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  syncButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 11,
    marginTop: 4,
  },
});
