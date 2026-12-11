import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ReaderView } from '@/components/ReaderView';
import { StatusDot } from '@/components/StatusDot';
import { storiesRepo } from '@/db/repositories';
import type { StoryWithStatus } from '@/db/types';
import { useDbSubscription } from '@/hooks/useDbSubscription';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useNavigationStore } from '@/store/navigationStore';
import { useSettingsStore } from '@/store/settingsStore';
import { getSharedFileStorage, useSyncStore } from '@/store/syncStore';
import { extractAndStoreArticle } from '@/sync/articleExtractor';

export default function ReaderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const storyId = Number.parseInt(String(id ?? ''), 10);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const type = useTypography();
  const { isEffectivelyOnline } = useNetworkStatus();

  const settings = useSettingsStore((s) => s.settings);
  const showToast = useSyncStore((s) => s.showToast);
  const setSelectedStoryId = useNavigationStore((s) => s.setSelectedStoryId);
  const setActiveDetailTab = useNavigationStore((s) => s.setActiveDetailTab);

  const [story, setStory] = useState<StoryWithStatus | null>(null);
  const [downloadingArticle, setDownloadingArticle] = useState(false);

  const loadStory = useCallback(async () => {
    if (!Number.isFinite(storyId) || storyId <= 0) return;
    const found = await storiesRepo.getStoryById(storyId);
    setStory(found);
  }, [storyId]);

  useEffect(() => {
    if (Number.isFinite(storyId) && storyId > 0) {
      setSelectedStoryId(storyId);
      void loadStory();
    }
  }, [storyId, setSelectedStoryId, loadStory]);

  useDbSubscription(
    ['stories', 'articles'],
    useCallback(
      (evt) => {
        if (evt.storyId === undefined || evt.storyId === storyId) {
          void loadStory();
        }
      },
      [storyId, loadStory]
    )
  );

  const handleDownloadArticle = useCallback(
    async (targetId: number) => {
      const target = story?.id === targetId ? story : await storiesRepo.getStoryById(targetId);
      if (!target?.url) {
        showToast('No article URL available');
        return;
      }
      if (!isEffectivelyOnline) {
        showToast('Go online to download article');
        return;
      }
      setDownloadingArticle(true);
      const baseProgress = target.comments_cached === 1 ? 0.45 : 0.12;
      useSyncStore.getState().setStoryCacheProgress(targetId, baseProgress);
      try {
        const res = await extractAndStoreArticle(
          targetId,
          target.url,
          {
            articleMode: settings.articleMode,
            imageCaching: settings.imageCaching,
            perArticleMaxBytes: settings.perArticleMaxMb * 1024 * 1024,
            timeoutMs: settings.requestTimeoutSec * 1000,
            onProgress: (p) =>
              useSyncStore
                .getState()
                .setStoryCacheProgress(targetId, baseProgress + p * (0.98 - baseProgress)),
          },
          getSharedFileStorage()
        );
        if (res.status === 'cached') {
          showToast('Article cached offline');
        } else {
          showToast(res.error_message ?? 'Article download failed');
        }
      } finally {
        useSyncStore.getState().clearStoryCacheProgress(targetId);
        setDownloadingArticle(false);
      }
    },
    [story, isEffectivelyOnline, settings, showToast]
  );

  if (!Number.isFinite(storyId) || storyId <= 0) {
    return (
      <View style={[styles.centered, { backgroundColor: theme.canvas }]}>
        <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700' }}>
          Invalid article ID
        </Text>
      </View>
    );
  }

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
          style={styles.backBtn}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Ionicons name="arrow-back" size={22} color={theme.textPrimary} />
        </Pressable>

        <View style={styles.titleCol}>
          <Text
            numberOfLines={1}
            style={{ color: theme.textPrimary, fontSize: type.sizes.meta, fontWeight: '700' }}
          >
            {story?.title ?? `Article #${storyId}`}
          </Text>
          {story?.domain && (
            <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: type.sizes.xs }}>
              {story.domain}
            </Text>
          )}
        </View>

        <StatusDot />
      </View>

      <ReaderView
        storyId={storyId}
        storyUrl={story?.url}
        downloading={downloadingArticle}
        onSwitchToComments={() => {
          setActiveDetailTab('comments');
          router.push({ pathname: '/item/[id]', params: { id: String(storyId) } });
        }}
        onOpenCachedStory={(targetId) => {
          setActiveDetailTab('comments');
          router.push({ pathname: '/item/[id]', params: { id: String(targetId) } });
        }}
        onOpenCachedArticle={(targetId) => {
          router.push({ pathname: '/reader/[id]', params: { id: String(targetId) } });
        }}
        onDownloadArticle={(targetId) => {
          void handleDownloadArticle(targetId);
        }}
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
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  backBtn: {
    padding: 4,
  },
  titleCol: {
    flex: 1,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
