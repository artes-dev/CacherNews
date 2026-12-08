import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { FeedType } from '@/db/types';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useSyncProgress } from '@/hooks/useSyncProgress';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useSettingsStore } from '@/store/settingsStore';
import { buildSyncRuntimeDeps, useSyncStore } from '@/store/syncStore';
import {
  cancelFlightSync,
  pauseFlightSync,
  resumeFlightSync,
  retryFailedFlightSync,
  startFlightSync,
} from '@/sync/flightSync';
import { formatBytes } from '@/utils/timeFormat';

export interface FlightSyncBarProps {
  feeds?: FeedType[];
}

const FLIGHT_COUNTS: ReadonlyArray<100 | 200 | 500> = [100, 200, 500];

function stageLabel(stage: string): string {
  switch (stage) {
    case 'stories':
      return 'Fetching story IDs';
    case 'comments':
      return 'Caching threads & comments';
    case 'websites':
      return 'Downloading articles';
    case 'done':
      return 'Done';
    default:
      return 'Preparing';
  }
}

export function FlightSyncBar({ feeds }: FlightSyncBarProps) {
  const theme = useTheme();
  const type = useTypography();
  const { isEffectivelyOnline } = useNetworkStatus();
  const { activeFlightJob, lastSummary, progressFraction } = useSyncProgress();

  const flightSyncCount = useSettingsStore((s) => s.settings.flightSyncCount);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const showToast = useSyncStore((s) => s.showToast);

  const [dropdownOpen, setDropdownOpen] = useState(false);

  const isRunning = activeFlightJob?.status === 'running';
  const isPaused = activeFlightJob?.status === 'paused';
  const isActive = isRunning || isPaused;

  const handleSelectCount = async (count: 100 | 200 | 500) => {
    setDropdownOpen(false);
    await updateSettings({ flightSyncCount: count });
  };

  const handleStart = () => {
    if (!isEffectivelyOnline) {
      showToast('Go online to start Flight Sync');
      return;
    }
    const deps = buildSyncRuntimeDeps();
    void startFlightSync(deps, flightSyncCount, feeds).catch((err) => {
      const msg = err instanceof Error ? err.message : 'Flight Sync failed';
      showToast(msg);
    });
  };

  const handlePause = () => {
    void pauseFlightSync();
  };

  const handleResume = () => {
    if (!isEffectivelyOnline) {
      showToast('Go online to resume Flight Sync');
      return;
    }
    const deps = buildSyncRuntimeDeps();
    void resumeFlightSync(deps, activeFlightJob?.id).catch(() => {});
  };

  const handleCancel = () => {
    void cancelFlightSync(activeFlightJob?.id);
  };

  const handleRetryFailed = () => {
    if (!isEffectivelyOnline) {
      showToast('Go online to retry failed downloads');
      return;
    }
    const deps = buildSyncRuntimeDeps();
    void retryFailedFlightSync(deps, activeFlightJob?.id).catch(() => {});
  };

  const completedCount =
    activeFlightJob?.stage === 'websites'
      ? (activeFlightJob.completed_articles ?? 0) +
        (activeFlightJob.failed_articles ?? 0) +
        (activeFlightJob.skipped_articles ?? 0)
      : activeFlightJob?.completed_stories ?? 0;

  const totalCount =
    activeFlightJob?.stage === 'websites'
      ? activeFlightJob.total_articles
      : activeFlightJob?.total_stories ?? 0;

  const failedCount = activeFlightJob?.failed_articles ?? lastSummary?.failed ?? 0;

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.surface,
          borderColor: theme.border,
        },
      ]}
    >
      <View style={styles.topRow}>
        <View style={styles.leftTitle}>
          <Ionicons name="airplane" size={16} color={theme.accent} />
          <Text
            style={{
              color: theme.textPrimary,
              fontSize: type.sizes.meta,
              fontWeight: '700',
              marginLeft: 6,
            }}
          >
            Flight Sync
          </Text>
        </View>

        <View style={styles.controls}>
          <Pressable
            onPress={() => setDropdownOpen((v) => !v)}
            disabled={isActive}
            style={[
              styles.dropdownTrigger,
              {
                backgroundColor: theme.surfaceSecondary,
                borderColor: theme.border,
                opacity: isActive ? 0.6 : 1,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel={`Flight Sync count ${flightSyncCount}`}
          >
            <Text style={{ color: theme.textPrimary, fontSize: type.sizes.caption, fontWeight: '600' }}>
              {flightSyncCount}
            </Text>
            <Ionicons name="chevron-down" size={14} color={theme.textSecondary} style={{ marginLeft: 4 }} />
          </Pressable>

          {!isActive && (
            <Pressable
              onPress={handleStart}
              style={[
                styles.goButton,
                {
                  backgroundColor: isEffectivelyOnline ? theme.accent : theme.surfaceSecondary,
                  borderColor: isEffectivelyOnline ? theme.accent : theme.border,
                },
              ]}
              accessibilityRole="button"
            >
              <Text
                style={{
                  color: isEffectivelyOnline ? theme.accentText : theme.textSecondary,
                  fontSize: type.sizes.caption,
                  fontWeight: '700',
                }}
              >
                ✈ Go Offline
              </Text>
            </Pressable>
          )}
        </View>
      </View>

      {dropdownOpen && !isActive && (
        <View
          style={[
            styles.dropdownMenu,
            { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
          ]}
        >
          {FLIGHT_COUNTS.map((count) => {
            const selected = count === flightSyncCount;
            return (
              <Pressable
                key={count}
                onPress={() => {
                  void handleSelectCount(count);
                }}
                style={[
                  styles.dropdownItem,
                  selected ? { backgroundColor: theme.accentSoft } : null,
                ]}
              >
                <Text
                  style={{
                    color: selected ? theme.accent : theme.textPrimary,
                    fontSize: type.sizes.caption,
                    fontWeight: selected ? '700' : '500',
                  }}
                >
                  {count} threads + articles
                </Text>
                {selected && <Ionicons name="checkmark" size={14} color={theme.accent} />}
              </Pressable>
            );
          })}
        </View>
      )}

      {isActive && activeFlightJob && (
        <View style={styles.progressSection}>
          <View style={styles.progressMetaRow}>
            <Text
              style={{
                color: theme.textPrimary,
                fontSize: type.sizes.caption,
                fontWeight: '600',
                flexShrink: 1,
              }}
            >
              {isPaused ? 'Paused • ' : ''}
              {stageLabel(activeFlightJob.stage)}
            </Text>
            <Text
              style={{
                color: theme.textSecondary,
                fontSize: type.sizes.caption,
                flexShrink: 1,
              }}
            >
              {completedCount} / {totalCount} • {formatBytes(activeFlightJob.bytes_downloaded)}
            </Text>
          </View>

          <View style={[styles.track, { backgroundColor: theme.surfaceSecondary }]}>
            <View
              style={[
                styles.fill,
                {
                  backgroundColor: isPaused ? theme.statusWarning : theme.accent,
                  width: `${Math.round(progressFraction * 100)}%`,
                },
              ]}
            />
          </View>

          <View style={styles.actionRow}>
            {isRunning ? (
              <Pressable
                onPress={handlePause}
                style={[styles.smallBtn, { borderColor: theme.border, backgroundColor: theme.surfaceSecondary }]}
              >
                <Ionicons name="pause" size={13} color={theme.textPrimary} />
                <Text style={{ color: theme.textPrimary, fontSize: type.sizes.caption, marginLeft: 4 }}>
                  Pause
                </Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={handleResume}
                style={[styles.smallBtn, { borderColor: theme.accent, backgroundColor: theme.accentSoft }]}
              >
                <Ionicons name="play" size={13} color={theme.accent} />
                <Text style={{ color: theme.accent, fontSize: type.sizes.caption, fontWeight: '600', marginLeft: 4 }}>
                  Resume
                </Text>
              </Pressable>
            )}

            <Pressable
              onPress={handleCancel}
              style={[styles.smallBtn, { borderColor: theme.border, backgroundColor: theme.surfaceSecondary }]}
            >
              <Ionicons name="close" size={13} color={theme.danger} />
              <Text style={{ color: theme.danger, fontSize: type.sizes.caption, marginLeft: 4 }}>
                Cancel
              </Text>
            </Pressable>
          </View>
        </View>
      )}

      {!isActive && activeFlightJob?.status === 'completed' && (
        <View style={styles.summaryRow}>
          <Text
            style={{
              color: theme.statusOnline,
              fontSize: type.sizes.caption,
              fontWeight: '600',
              flexGrow: 1,
              flexShrink: 1,
              minWidth: 140,
            }}
          >
            Ready for Offline • {activeFlightJob.completed_stories} threads •{' '}
            {activeFlightJob.completed_articles} articles • {activeFlightJob.skipped_articles} skipped •{' '}
            {formatBytes(activeFlightJob.bytes_downloaded)}
          </Text>
          {failedCount > 0 && (
            <Pressable
              onPress={handleRetryFailed}
              style={[styles.retryBtn, { backgroundColor: theme.dangerSoft, borderColor: theme.danger }]}
            >
              <Text style={{ color: theme.danger, fontSize: type.sizes.caption, fontWeight: '700' }}>
                Retry Failed ({failedCount})
              </Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginHorizontal: 12,
    marginVertical: 8,
  },
  topRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  leftTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
  },
  controls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    flexShrink: 1,
    gap: 8,
  },
  dropdownTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  goButton: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  dropdownMenu: {
    marginTop: 8,
    borderWidth: 1,
    borderRadius: 8,
    overflow: 'hidden',
  },
  dropdownItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  progressSection: {
    marginTop: 10,
  },
  progressMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 4,
    marginBottom: 6,
  },
  track: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: 3,
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  smallBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  summaryRow: {
    marginTop: 8,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  retryBtn: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
});
