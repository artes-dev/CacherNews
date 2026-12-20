import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import { Stack, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { OnboardingModal } from '@/components/OnboardingModal';
import { StatusSheet } from '@/components/StatusSheet';
import { ToastBanner } from '@/components/ToastBanner';
import { initDb } from '@/db/client';
import { emitDbChange } from '@/db/eventBus';
import { metaRepo } from '@/db/repositories';
import { useTheme } from '@/hooks/useTheme';
import { useNavigationStore } from '@/store/navigationStore';
import { useSessionStore } from '@/store/sessionStore';
import { useSettingsStore } from '@/store/settingsStore';
import { buildSyncRuntimeDeps, useSyncStore } from '@/store/syncStore';
import { registerBackgroundSyncTask, runIfRollingSyncDue } from '@/sync/backgroundTask';
import { isFlightSyncRunning, resumeFlightSync } from '@/sync/flightSync';
import { flushOutbox } from '@/sync/outboxFlusher';
import {
  LAST_ROLLING_SYNC_META_KEY,
  runRollingArticleCache,
  runRollingSync,
} from '@/sync/rollingSync';
import { isEffectivelyOnline } from '@/sync/types';

const FOREGROUND_SYNC_CHECK_INTERVAL_MS = 60_000;

export default function RootLayout() {
  const router = useRouter();
  const theme = useTheme();
  const bgRefreshInterval = useSettingsStore((s) => s.settings.bgRefreshInterval);

  const hydrateSettings = useSettingsStore((s) => s.hydrateSettings);
  const hydrateSession = useSessionStore((s) => s.hydrateSession);
  const hydrateNavigation = useNavigationStore((s) => s.hydrateNavigation);
  const hydrateSyncState = useSyncStore((s) => s.hydrateSyncState);

  const [isAppReady, setIsAppReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const wasOnlineRef = useRef<boolean | null>(null);
  const prevNetTypeRef = useRef<string | null>(null);

  // Keep Android system root background aligned with active theme
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(theme.canvas).catch(() => {});
  }, [theme.canvas]);

  // Strict sequential boot hydration gate BEFORE rendering or enabling network triggers
  useEffect(() => {
    let active = true;

    const boot = async () => {
      try {
        await initDb();
        await Promise.all([
          hydrateSettings(),
          hydrateSession(),
          hydrateNavigation(),
        ]);
        await hydrateSyncState();
        if (active) {
          setIsAppReady(true);
        }
      } catch (err) {
        if (active) {
          setBootError(err instanceof Error ? err.message : 'Failed to initialize database');
          setIsAppReady(true);
        }
      }
    };

    void boot();

    return () => {
      active = false;
    };
  }, [hydrateSettings, hydrateSession, hydrateNavigation, hydrateSyncState]);

  // Activate network listeners, background fetch, and initial rolling sync ONLY after boot hydration
  useEffect(() => {
    if (!isAppReady || bootError) return;

    const checkOnlineAndTriggerSync = async () => {
      const deps = buildSyncRuntimeDeps();
      const net = await deps.getNetworkState();
      const settings = deps.getSettings();
      const online = isEffectivelyOnline(net, settings);
      wasOnlineRef.current = online;
      prevNetTypeRef.current = net.type;
      if (online) {
        void flushOutbox(deps).catch(() => {});
        const activeJob = useSyncStore.getState().activeFlightJob;
        if (activeJob && activeJob.status === 'running' && !isFlightSyncRunning()) {
          void resumeFlightSync(deps, activeJob.id).catch(() => {});
        } else {
          void runRollingSync(deps)
            .then((res) => {
              if (!res.skipped) {
                void runRollingArticleCache(deps).catch(() => {});
              }
            })
            .catch(() => {});
        }
      }
    };

    // Defer startup background sync until after initial screen paint settles
    let startupCancelled = false;
    let startupTimer: ReturnType<typeof setTimeout> | null = null;
    const rafId = requestAnimationFrame(() => {
      if (startupCancelled) return;
      startupTimer = setTimeout(() => {
        if (!startupCancelled) {
          void checkOnlineAndTriggerSync();
        }
      }, 150);
    });

    const handleNetChange = (state: NetInfoState) => {
      const snapshot = {
        isConnected: Boolean(state.isConnected),
        isInternetReachable: state.isInternetReachable ?? null,
        type: state.type ?? 'unknown',
      };
      const settings = useSettingsStore.getState().settings;
      const online = isEffectivelyOnline(snapshot, settings);
      const prevOnline = wasOnlineRef.current;
      const prevType = prevNetTypeRef.current;
      wasOnlineRef.current = online;
      prevNetTypeRef.current = snapshot.type;

      const becameOnline = online && prevOnline !== true;
      const switchedToWifi =
        online &&
        settings.outboxWifiOnly &&
        snapshot.type === 'wifi' &&
        prevType !== 'wifi';

      if (becameOnline || switchedToWifi) {
        const deps = buildSyncRuntimeDeps();
        void flushOutbox(deps).catch(() => {});
        if (becameOnline) {
          void runIfRollingSyncDue(deps)
            .then((cycle) => {
              if (!cycle) {
                void runRollingArticleCache(deps).catch(() => {});
              }
            })
            .catch(() => {});
        }
      }
    };

    const netUnsub = NetInfo.addEventListener(handleNetChange);

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        emitDbChange(['stories', 'feed_items', 'articles', 'meta']);
        const deps = buildSyncRuntimeDeps();
        void flushOutbox(deps).catch(() => {});
        void metaRepo
          .getNumber(LAST_ROLLING_SYNC_META_KEY, 0)
          .then((ts) => {
            if (ts > 0) {
              useSyncStore.getState().setLastRollingSyncAt(ts);
            }
          })
          .catch(() => {});
        void runIfRollingSyncDue(deps).catch(() => {});
      }
    });

    return () => {
      startupCancelled = true;
      cancelAnimationFrame(rafId);
      if (startupTimer) clearTimeout(startupTimer);
      netUnsub();
      appStateSub.remove();
    };
  }, [isAppReady, bootError]);

  // Register / update OS background task and foreground periodic check whenever schedule changes
  useEffect(() => {
    if (!isAppReady || bootError) return;
    void registerBackgroundSyncTask(bgRefreshInterval).catch(() => {});

    if (bgRefreshInterval === 'manual') return;

    const timer = setInterval(() => {
      if (AppState.currentState !== 'active') return;
      const deps = buildSyncRuntimeDeps();
      void runIfRollingSyncDue(deps).catch(() => {});
    }, FOREGROUND_SYNC_CHECK_INTERVAL_MS);

    return () => {
      clearInterval(timer);
    };
  }, [isAppReady, bootError, bgRefreshInterval]);

  return (
    <GestureHandlerRootView style={[styles.root, { backgroundColor: theme.canvas }]}>
      <SafeAreaProvider>
        <StatusBar style={theme.statusBarStyle} />
        {!isAppReady ? (
          <View style={[styles.bootContainer, { backgroundColor: theme.canvas }]}>
            <ActivityIndicator size="large" color={theme.accent} />
            <Text style={[styles.bootTitle, { color: theme.textPrimary }]}>CacherNews</Text>
            <Text style={[styles.bootSubtitle, { color: theme.textSecondary }]}>
              Opening offline cache...
            </Text>
          </View>
        ) : bootError ? (
          <View style={[styles.bootContainer, { backgroundColor: theme.canvas }]}>
            <Text style={[styles.bootTitle, { color: theme.danger }]}>Initialization Error</Text>
            <Text style={[styles.bootSubtitle, { color: theme.textSecondary }]}>{bootError}</Text>
          </View>
        ) : (
          <View style={[styles.root, { backgroundColor: theme.canvas }]}>
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: theme.canvas },
                animation: 'slide_from_right',
              }}
            >
              <Stack.Screen name="index" options={{ animation: 'none' }} />
              <Stack.Screen name="feed" options={{ animation: 'none' }} />
              <Stack.Screen name="item/[id]" />
              <Stack.Screen name="reader/[id]" />
              <Stack.Screen name="outbox" />
              <Stack.Screen name="search" />
              <Stack.Screen name="user/[id]" />
              <Stack.Screen name="settings" />
              <Stack.Screen name="contact" />
            </Stack>

            <StatusSheet
              onOpenOutbox={() => {
                router.push('/outbox');
              }}
              onOpenContact={() => {
                router.push('/contact');
              }}
            />
            <OnboardingModal />
            <ToastBanner />
          </View>
        )}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  bootContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  bootTitle: {
    fontSize: 20,
    fontWeight: '700',
    marginTop: 14,
  },
  bootSubtitle: {
    fontSize: 13,
    marginTop: 6,
    textAlign: 'center',
  },
});
