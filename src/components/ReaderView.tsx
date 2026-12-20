import { Ionicons } from '@expo/vector-icons';
import * as WebBrowser from 'expo-web-browser';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import WebView from 'react-native-webview';
import { articlesRepo, storiesRepo } from '@/db/repositories';
import type { ArticleRecord } from '@/db/types';
import { useDbSubscription } from '@/hooks/useDbSubscription';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { getSharedFileStorage } from '@/store/syncStore';
import type { ThemeTokens } from '@/theme/tokens';
import type { TypographyMetrics } from '@/theme/typography';
import type { FileStorageAdapter } from '@/utils/fileStorage';
import { extractDomain } from '@/utils/urlNormalizer';
import { TypographyPopover } from './TypographyPopover';

type WebViewShouldStartLoadRequest = Parameters<
  NonNullable<React.ComponentProps<typeof WebView>['onShouldStartLoadWithRequest']>
>[0];

export const READER_CSP_META =
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file: data:; style-src 'unsafe-inline';">`;

export function buildOfflineReaderHtml(
  contentHtml: string,
  options: {
    theme: ThemeTokens;
    typography: TypographyMetrics;
    isRawMode?: boolean;
  }
): string {
  const { theme, typography, isRawMode = false } = options;

  const readerStyles = `
    <style>
      :root {
        color-scheme: ${theme.isDark ? 'dark' : 'light'};
      }
      * { box-sizing: border-box; }
      html, body {
        margin: 0;
        padding: 0;
        background-color: ${theme.canvas};
        color: ${theme.textPrimary};
        font-family: ${typography.cssFontFamily};
        font-size: ${typography.sizes.readerBody}px;
        line-height: ${typography.lineHeightMultiplier};
        -webkit-text-size-adjust: 100%;
        word-wrap: break-word;
      }
      main.cachernews-reader {
        max-width: 68ch;
        margin: 0 auto;
        padding: 18px 16px 56px 16px;
      }
      h1, h2, h3, h4 {
        color: ${theme.textPrimary};
        line-height: 1.25;
        margin-top: 1.3em;
        margin-bottom: 0.5em;
      }
      h1 { font-size: 1.55em; margin-top: 0.2em; }
      h2 { font-size: 1.3em; }
      h3 { font-size: 1.15em; }
      p, li {
        margin-top: 0.6em;
        margin-bottom: 0.85em;
      }
      p.byline {
        color: ${theme.textSecondary};
        font-size: 0.9em;
        margin-top: 0;
        margin-bottom: 1.2em;
      }
      a {
        color: ${theme.accent};
        text-decoration: underline;
      }
      img, figure {
        max-width: 100%;
        height: auto;
        margin: 14px 0;
        border-radius: 8px;
      }
      blockquote {
        margin: 14px 0;
        padding: 8px 14px;
        border-left: 3px solid ${theme.quoteBorder};
        background-color: ${theme.surfaceSecondary};
        color: ${theme.textSecondary};
        border-radius: 4px;
      }
      pre {
        background-color: ${theme.codeBackground};
        border: 1px solid ${theme.border};
        border-radius: 8px;
        padding: 12px;
        overflow-x: auto;
        font-size: ${typography.sizes.code}px;
        line-height: 1.45;
      }
      code {
        font-family: "JetBrains Mono", "Roboto Mono", ui-monospace, monospace;
        background-color: ${theme.codeBackground};
        padding: 1px 4px;
        border-radius: 4px;
        font-size: 0.9em;
      }
      pre code {
        background: transparent;
        padding: 0;
      }
      table {
        max-width: 100%;
        border-collapse: collapse;
        display: block;
        overflow-x: auto;
      }
      th, td {
        border: 1px solid ${theme.border};
        padding: 6px 8px;
      }
      hr {
        border: none;
        border-top: 1px solid ${theme.border};
        margin: 20px 0;
      }
    </style>
  `;

  if (isRawMode) {
    const rawSafetyStyle = `<style>body{max-width:68ch;margin:0 auto;padding:16px;background:${theme.canvas};color:${theme.textPrimary};font-family:${typography.cssFontFamily};font-size:${typography.sizes.readerBody}px;line-height:${typography.lineHeightMultiplier};}img{max-width:100%;height:auto;}a{color:${theme.accent};}</style>`;
    const headOpenRegex = /<head(?:\s[^>]*)?>/i;
    if (headOpenRegex.test(contentHtml)) {
      return contentHtml.replace(
        headOpenRegex,
        (match) =>
          `${match}<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">${READER_CSP_META}${rawSafetyStyle}`
      );
    }
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">${READER_CSP_META}${rawSafetyStyle}</head><body>${contentHtml}</body></html>`;
  }

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=3.0">
  ${READER_CSP_META}
  ${readerStyles}
</head>
<body>
  <main class="cachernews-reader">
    ${contentHtml}
  </main>
</body>
</html>`;
}

export type ArticleViewMode = 'live' | 'offline';

export function resolveArticleViewMode(input: {
  isEffectivelyOnline: boolean;
  storyUrl?: string | null;
}): ArticleViewMode {
  const url = input.storyUrl?.trim() ?? '';
  if (input.isEffectivelyOnline && (url.startsWith('http://') || url.startsWith('https://'))) {
    return 'live';
  }
  return 'offline';
}

export interface ReaderViewProps {
  storyId: number;
  storyUrl?: string | null;
  downloading?: boolean;
  fileStorage?: FileStorageAdapter;
  onSwitchToComments?: () => void;
  onOpenCachedStory?: (storyId: number) => void;
  onOpenCachedArticle?: (storyId: number) => void;
  onDownloadArticle?: (storyId: number) => void;
}

export function ReaderView({
  storyId,
  storyUrl,
  downloading = false,
  fileStorage = getSharedFileStorage(),
  onSwitchToComments,
  onOpenCachedStory,
  onOpenCachedArticle,
  onDownloadArticle,
}: ReaderViewProps) {
  const theme = useTheme();
  const type = useTypography();
  const { isEffectivelyOnline } = useNetworkStatus();

  const liveWebViewRef = useRef<WebView<object> | null>(null);
  const [resolvedStoryUrl, setResolvedStoryUrl] = useState<string | null>(storyUrl ?? null);
  const [currentLiveUrl, setCurrentLiveUrl] = useState<string | null>(storyUrl ?? null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [liveProgress, setLiveProgress] = useState(0);
  const [liveLoadError, setLiveLoadError] = useState<string | null>(null);

  const [article, setArticle] = useState<ArticleRecord | null>(null);
  const [loadedStoryId, setLoadedStoryId] = useState<number | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [aaOpen, setAaOpen] = useState(false);
  const loadRequestIdRef = useRef(0);

  // Keep live URL synced with prop or local story record
  useEffect(() => {
    setCanGoBack(false);
    setCanGoForward(false);
    setLiveProgress(0);
    setLiveLoadError(null);

    if (storyUrl !== undefined) {
      setResolvedStoryUrl(storyUrl ?? null);
      setCurrentLiveUrl(storyUrl ?? null);
      return;
    }

    let cancelled = false;
    void storiesRepo.getStoryById(storyId).then((story) => {
      if (!cancelled) {
        const url = story?.url ?? null;
        setResolvedStoryUrl(url);
        setCurrentLiveUrl(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [storyId, storyUrl]);

  const liveUrl = resolvedStoryUrl ?? article?.final_url ?? article?.url ?? null;
  const viewMode = resolveArticleViewMode({
    isEffectivelyOnline,
    storyUrl: liveUrl,
  });

  const loadArticle = useCallback(async () => {
    const reqId = ++loadRequestIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const record = await articlesRepo.getArticleByStoryId(storyId);
      if (loadRequestIdRef.current !== reqId) return;
      setArticle(record);

      if (!record || record.status !== 'cached') {
        setHtmlContent(null);
        setLoadedStoryId(storyId);
        setLoading(false);
        return;
      }

      const targetPath =
        rawMode && record.raw_html_path
          ? record.raw_html_path
          : record.extracted_html_path ?? record.raw_html_path;

      if (!targetPath) {
        setHtmlContent(null);
        setLoadError('Cached article file path is missing');
        setLoadedStoryId(storyId);
        setLoading(false);
        return;
      }

      const text = await fileStorage.readText(targetPath);
      if (loadRequestIdRef.current !== reqId) return;
      setHtmlContent(text);
      setLoadedStoryId(storyId);
    } catch (err) {
      if (loadRequestIdRef.current !== reqId) return;
      setHtmlContent(null);
      setLoadError(err instanceof Error ? err.message : 'Failed to load offline article');
      setLoadedStoryId(storyId);
    } finally {
      if (loadRequestIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, [storyId, rawMode, fileStorage]);

  useEffect(() => {
    void loadArticle();
  }, [loadArticle]);

  useDbSubscription(
    ['articles'],
    useCallback(
      (evt) => {
        if (evt.storyId === undefined || evt.storyId === storyId) {
          void loadArticle();
        }
      },
      [storyId, loadArticle]
    )
  );

  const wrappedHtml = useMemo(() => {
    if (!htmlContent) return null;
    return buildOfflineReaderHtml(htmlContent, {
      theme,
      typography: type,
      isRawMode: rawMode && Boolean(article?.raw_html_path),
    });
  }, [htmlContent, theme, type, rawMode, article?.raw_html_path]);

  const handleExternalUrl = useCallback(
    async (url: string) => {
      try {
        const matched = await storiesRepo.findStoryByUrl(url);
        if (matched) {
          if (matched.article_status === 'cached' && onOpenCachedArticle) {
            onOpenCachedArticle(matched.id);
            return;
          }
          if (onOpenCachedStory) {
            onOpenCachedStory(matched.id);
            return;
          }
        }
      } catch {
        // Fall through
      }

      if (isEffectivelyOnline) {
        try {
          await WebBrowser.openBrowserAsync(url);
        } catch {
          await Linking.openURL(url).catch(() => {
            Alert.alert('Unable to Open Link', url);
          });
        }
        return;
      }

      Alert.alert(
        'Offline Link',
        `This link is not cached for offline reading:\n${url}`,
        [{ text: 'OK' }]
      );
    },
    [isEffectivelyOnline, onOpenCachedArticle, onOpenCachedStory]
  );

  const handleShouldStartLoadWithRequest = useCallback(
    (request: WebViewShouldStartLoadRequest): boolean => {
      const url = request.url ?? '';
      const rootUri = fileStorage.getRootUri();

      if (
        url === 'about:blank' ||
        url.startsWith('data:') ||
        url === rootUri ||
        url.startsWith(rootUri)
      ) {
        return true;
      }

      if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('mailto:')) {
        void handleExternalUrl(url);
        return false;
      }

      return false;
    },
    [fileStorage, handleExternalUrl]
  );

  const hasRawHtml = Boolean(article?.raw_html_path);
  const offlineSourceDomain = extractDomain(article?.final_url ?? article?.url ?? liveUrl);
  const isCachedOffline = article?.status === 'cached';

  const handleOpenInBrowser = useCallback(async () => {
    const target = currentLiveUrl ?? liveUrl;
    if (!target) return;
    try {
      await WebBrowser.openBrowserAsync(target);
    } catch {
      await Linking.openURL(target).catch(() => {
        Alert.alert('Unable to Open Link', target);
      });
    }
  }, [currentLiveUrl, liveUrl]);

  if (viewMode === 'live' && liveUrl) {
    return (
      <View style={[styles.container, { backgroundColor: theme.canvas }]}>
        <View
          style={[
            styles.toolbar,
            { backgroundColor: theme.surface, borderBottomColor: theme.border },
          ]}
        >
          <View style={styles.toolbarLeft}>
            <Pressable
              onPress={() => liveWebViewRef.current?.goBack()}
              disabled={!canGoBack}
              hitSlop={6}
              style={[
                styles.navIconBtn,
                {
                  backgroundColor: theme.surfaceSecondary,
                  borderColor: theme.border,
                  opacity: canGoBack ? 1 : 0.4,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Back"
            >
              <Ionicons name="chevron-back" size={16} color={theme.textPrimary} />
            </Pressable>

            <Pressable
              onPress={() => liveWebViewRef.current?.goForward()}
              disabled={!canGoForward}
              hitSlop={6}
              style={[
                styles.navIconBtn,
                {
                  backgroundColor: theme.surfaceSecondary,
                  borderColor: theme.border,
                  opacity: canGoForward ? 1 : 0.4,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Forward"
            >
              <Ionicons name="chevron-forward" size={16} color={theme.textPrimary} />
            </Pressable>

            <Pressable
              onPress={() => {
                setLiveLoadError(null);
                liveWebViewRef.current?.reload();
              }}
              hitSlop={6}
              style={[
                styles.navIconBtn,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Reload webpage"
            >
              <Ionicons name="refresh" size={15} color={theme.textPrimary} />
            </Pressable>

            <Pressable
              onPress={() => {
                void handleOpenInBrowser();
              }}
              hitSlop={6}
              style={[
                styles.navIconBtn,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Open in browser"
            >
              <Ionicons name="open-outline" size={15} color={theme.textPrimary} />
            </Pressable>
          </View>

          <View style={styles.toolbarRight}>
            {onDownloadArticle && (
              <Pressable
                onPress={() => onDownloadArticle(storyId)}
                disabled={downloading}
                style={[
                  styles.toolBtn,
                  {
                    backgroundColor: isCachedOffline ? theme.accentSoft : theme.surfaceSecondary,
                    borderColor: isCachedOffline ? theme.statusOnline : theme.border,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={isCachedOffline ? 'Article cached offline' : 'Cache article for offline reading'}
              >
                {downloading ? (
                  <ActivityIndicator size="small" color={theme.accent} />
                ) : (
                  <Ionicons
                    name={isCachedOffline ? 'checkmark-circle' : 'cloud-download-outline'}
                    size={14}
                    color={isCachedOffline ? theme.statusOnline : theme.textPrimary}
                  />
                )}
                <Text
                  style={{
                    color: isCachedOffline ? theme.statusOnline : theme.textPrimary,
                    fontSize: 12,
                    fontWeight: '600',
                    marginLeft: 5,
                  }}
                >
                  {downloading ? 'Caching...' : isCachedOffline ? 'Cached' : 'Cache'}
                </Text>
              </Pressable>
            )}

            {onSwitchToComments && (
              <Pressable
                onPress={onSwitchToComments}
                style={[
                  styles.toolBtn,
                  { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
                ]}
                accessibilityRole="button"
              >
                <Ionicons name="chatbubbles-outline" size={14} color={theme.accent} />
                <Text
                  style={{
                    color: theme.accent,
                    fontSize: 12,
                    fontWeight: '700',
                    marginLeft: 5,
                  }}
                >
                  Comments
                </Text>
              </Pressable>
            )}
          </View>
        </View>

        {liveProgress > 0 && liveProgress < 1 && (
          <View style={[styles.progressTrack, { backgroundColor: theme.border }]}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${Math.round(liveProgress * 100)}%`,
                  backgroundColor: theme.accent,
                },
              ]}
            />
          </View>
        )}

        {liveLoadError ? (
          <View style={styles.centered}>
            <Ionicons name="cloud-offline-outline" size={36} color={theme.danger} />
            <Text
              style={{
                color: theme.textPrimary,
                fontSize: type.sizes.subhead,
                fontWeight: '700',
                marginTop: 12,
                textAlign: 'center',
              }}
            >
              Failed to Load Webpage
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
              {liveLoadError}
            </Text>
            <Pressable
              onPress={() => {
                setLiveLoadError(null);
                liveWebViewRef.current?.reload();
              }}
              style={[styles.downloadBtn, { backgroundColor: theme.accent }]}
            >
              <Ionicons name="refresh" size={16} color={theme.accentText} />
              <Text
                style={{
                  color: theme.accentText,
                  fontSize: type.sizes.meta,
                  fontWeight: '700',
                  marginLeft: 6,
                }}
              >
                Retry
              </Text>
            </Pressable>
          </View>
        ) : (
          <WebView
            key={`live-${storyId}`}
            ref={liveWebViewRef}
            style={[styles.webview, { backgroundColor: '#FFFFFF' }]}
            source={{ uri: liveUrl }}
            javaScriptEnabled={true}
            domStorageEnabled={true}
            sharedCookiesEnabled={true}
            thirdPartyCookiesEnabled={true}
            allowsInlineMediaPlayback={true}
            allowsFullscreenVideo={true}
            setSupportMultipleWindows={false}
            pullToRefreshEnabled={true}
            startInLoadingState={true}
            onLoadProgress={({ nativeEvent }) => {
              setLiveProgress(nativeEvent.progress);
            }}
            onNavigationStateChange={(navState) => {
              setCanGoBack(navState.canGoBack);
              setCanGoForward(navState.canGoForward);
              if (navState.url) {
                setCurrentLiveUrl(navState.url);
              }
            }}
            onError={({ nativeEvent }) => {
              setLiveLoadError(nativeEvent.description || 'Could not load webpage');
            }}
          />
        )}
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.canvas }]}>
      <View
        style={[
          styles.toolbar,
          { backgroundColor: theme.surface, borderBottomColor: theme.border },
        ]}
      >
        <View style={styles.toolbarLeft}>
          <Pressable
            onPress={() => setAaOpen(true)}
            style={[
              styles.toolBtn,
              { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Typography settings"
          >
            <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700' }}>Aa</Text>
          </Pressable>

          {hasRawHtml && (
            <Pressable
              onPress={() => setRawMode((v) => !v)}
              style={[
                styles.toolBtn,
                {
                  backgroundColor: rawMode ? theme.accentSoft : theme.surfaceSecondary,
                  borderColor: rawMode ? theme.accent : theme.border,
                },
              ]}
              accessibilityRole="button"
            >
              <Text
                style={{
                  color: rawMode ? theme.accent : theme.textPrimary,
                  fontSize: 12,
                  fontWeight: '600',
                }}
              >
                {rawMode ? 'Raw HTML' : 'Reader'}
              </Text>
            </Pressable>
          )}
          {offlineSourceDomain && (
            <Text
              numberOfLines={1}
              style={{
                color: theme.textSecondary,
                fontSize: 11,
                fontWeight: '500',
                maxWidth: 160,
                marginLeft: 4,
              }}
            >
              {offlineSourceDomain}
            </Text>
          )}
        </View>

        {onSwitchToComments && (
          <Pressable
            onPress={onSwitchToComments}
            style={[
              styles.toolBtn,
              { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
            ]}
            accessibilityRole="button"
          >
            <Ionicons name="chatbubbles-outline" size={14} color={theme.accent} />
            <Text
              style={{
                color: theme.accent,
                fontSize: 12,
                fontWeight: '700',
                marginLeft: 5,
              }}
            >
              Comments
            </Text>
          </Pressable>
        )}
      </View>

      {loading || loadedStoryId !== storyId || (downloading && !wrappedHtml) ? (
        <View style={styles.centered}>
          <ActivityIndicator size="small" color={theme.accent} />
          <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, marginTop: 10, textAlign: 'center' }}>
            {downloading ? 'Fetching & caching article...' : 'Loading offline article...'}
          </Text>
        </View>
      ) : wrappedHtml ? (
        <WebView
          key={`offline-${storyId}-${rawMode ? 'raw' : 'reader'}`}
          style={[styles.webview, { backgroundColor: theme.canvas }]}
          originWhitelist={['about:*', 'data:*', 'file://*']}
          source={{ html: wrappedHtml, baseUrl: fileStorage.getRootUri() }}
          allowFileAccess={true}
          allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false}
          javaScriptEnabled={false}
          domStorageEnabled={false}
          onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
        />
      ) : (
        <View style={styles.centered}>
          <Ionicons
            name={article?.status === 'failed' ? 'warning-outline' : 'document-text-outline'}
            size={36}
            color={article?.status === 'failed' ? theme.danger : theme.textMuted}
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
            {article?.status === 'failed'
              ? 'Article Download Failed'
              : article?.status === 'unsupported'
                ? 'Article Exceeded Size Limit'
                : 'Article Not Cached Offline'}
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
            {loadError ??
              article?.error_message ??
              'Download this article while online or run Flight Sync to read it offline.'}
          </Text>

          {onDownloadArticle && (
            <Pressable
              onPress={() => onDownloadArticle(storyId)}
              style={[styles.downloadBtn, { backgroundColor: theme.accent }]}
            >
              <Ionicons name="cloud-download-outline" size={16} color={theme.accentText} />
              <Text
                style={{
                  color: theme.accentText,
                  fontSize: type.sizes.meta,
                  fontWeight: '700',
                  marginLeft: 6,
                }}
              >
                {article?.status === 'failed' ? 'Retry Article Download' : 'Download Article'}
              </Text>
            </Pressable>
          )}
        </View>
      )}

      <TypographyPopover visible={aaOpen} onClose={() => setAaOpen(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  toolbarLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  toolbarRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  navIconBtn: {
    width: 30,
    height: 30,
    borderWidth: 1,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressTrack: {
    height: 2,
    width: '100%',
  },
  progressFill: {
    height: '100%',
  },
  toolBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  webview: {
    flex: 1,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  downloadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginTop: 16,
  },
});
