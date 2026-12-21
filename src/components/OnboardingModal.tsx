import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useSyncStore } from '@/store/syncStore';

export function OnboardingModal() {
  const theme = useTheme();
  const type = useTypography();
  const visible = useSyncStore((s) => s.isOnboardingOpen);
  const dismissOnboarding = useSyncStore((s) => s.dismissOnboarding);

  const handleClose = () => {
    void dismissOnboarding();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={handleClose}
      statusBarTranslucent
    >
      <View style={styles.backdrop}>
        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.surface,
              borderColor: theme.border,
            },
          ]}
        >
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollContent}
          >
            {/* Header */}
            <View style={styles.headerRow}>
              <Image
                source={require('../../assets/brand-logo.png')}
                style={styles.brandBadge}
                resizeMode="cover"
                accessibilityIgnoresInvertColors
              />
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.title,
                    fontWeight: '800',
                  }}
                >
                  Welcome to CacherNews
                </Text>
                <Text
                  style={{
                    color: theme.textSecondary,
                    fontSize: type.sizes.caption,
                    marginTop: 2,
                  }}
                >
                  Offline-first Hacker News reader
                </Text>
              </View>
            </View>

            <Text
              style={{
                color: theme.textSecondary,
                fontSize: type.sizes.meta,
                lineHeight: type.lineHeights.meta,
                marginTop: 12,
              }}
            >
              While online, CacherNews automatically caches the latest 100 threads, comments, and
              linked articles in the background so you can read anywhere without signal. Use{' '}
              <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>✈ Go Offline</Text> to
              batch-download up to 500 before a flight.
            </Text>

            {/* Top Bar Connection Dot Legend */}
            <View
              style={[
                styles.sectionBox,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
            >
              <Text
                style={{
                  color: theme.textPrimary,
                  fontSize: type.sizes.caption,
                  fontWeight: '700',
                  textTransform: 'uppercase',
                  letterSpacing: 0.4,
                  marginBottom: 8,
                }}
              >
                Top Bar Connection Dot
              </Text>

              <View style={styles.legendRow}>
                <View style={[styles.dotLg, { backgroundColor: theme.statusOnline }]} />
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.caption,
                    lineHeight: type.lineHeights.caption,
                    flex: 1,
                  }}
                >
                  <Text style={{ fontWeight: '700' }}>Online</Text> — Live websites load in WebView
                  and caching runs automatically. Tap the dot anytime to toggle Manual Offline Mode.
                </Text>
              </View>

              <View style={[styles.legendRow, { marginTop: 8 }]}>
                <View style={[styles.dotLg, { backgroundColor: theme.statusOffline }]} />
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.caption,
                    lineHeight: type.lineHeights.caption,
                    flex: 1,
                  }}
                >
                  <Text style={{ fontWeight: '700' }}>Offline</Text> — Reads cached articles in
                  Reader / Raw HTML mode and queues upvotes &amp; replies to sync when back online.
                </Text>
              </View>
            </View>

            {/* Story Card Cache Dots Legend */}
            <View
              style={[
                styles.sectionBox,
                { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
              ]}
            >
              <Text
                style={{
                  color: theme.textPrimary,
                  fontSize: type.sizes.caption,
                  fontWeight: '700',
                  textTransform: 'uppercase',
                  letterSpacing: 0.4,
                  marginBottom: 8,
                }}
              >
                Story Card Cache Dots
              </Text>

              <View style={styles.legendRow}>
                <View style={[styles.dotSm, { backgroundColor: theme.statusOnline }]} />
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.caption,
                    lineHeight: type.lineHeights.caption,
                    flex: 1,
                  }}
                >
                  <Text style={{ fontWeight: '700' }}>Green</Text> — Comments &amp; linked article
                  cached offline.
                </Text>
              </View>

              <View style={[styles.legendRow, { marginTop: 7 }]}>
                <View style={[styles.dotSm, { backgroundColor: theme.statusWarning }]} />
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.caption,
                    lineHeight: type.lineHeights.caption,
                    flex: 1,
                  }}
                >
                  <Text style={{ fontWeight: '700' }}>Amber</Text> — Either the article or the comments are
                  still waiting to download.
                </Text>
              </View>

              <View style={[styles.legendRow, { marginTop: 7 }]}>
                <View style={[styles.dotSm, { backgroundColor: theme.danger }]} />
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.caption,
                    lineHeight: type.lineHeights.caption,
                    flex: 1,
                  }}
                >
                  <Text style={{ fontWeight: '700' }}>Red</Text> — Article download failed (tap the
                  dot to inspect or retry).
                </Text>
              </View>

              <View style={[styles.legendRow, { marginTop: 7 }]}>
                <View style={[styles.dotSm, { backgroundColor: `${theme.textMuted}66` }]} />
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.caption,
                    lineHeight: type.lineHeights.caption,
                    flex: 1,
                  }}
                >
                  <Text style={{ fontWeight: '700' }}>Gray</Text> — Not cached offline yet.
                </Text>
              </View>
            </View>

            {/* Quick Gestures / Foldable Tip */}
            <View style={styles.tipsWrap}>
              <View style={styles.tipRow}>
                <Ionicons name="swap-horizontal-outline" size={16} color={theme.accent} />
                <Text
                  style={{
                    color: theme.textSecondary,
                    fontSize: type.sizes.caption,
                    lineHeight: type.lineHeights.caption,
                    flex: 1,
                  }}
                >
                  Swipe right on a story to <Text style={{ fontWeight: '600', color: theme.textPrimary }}>Bookmark</Text>;
                  swipe left to <Text style={{ fontWeight: '600', color: theme.textPrimary }}>Mark Read</Text> or{' '}
                  <Text style={{ fontWeight: '600', color: theme.textPrimary }}>Cache</Text> uncached articles.
                </Text>
              </View>
              <View style={[styles.tipRow, { marginTop: 6 }]}>
                <Ionicons name="expand-outline" size={15} color={theme.accent} />
                <Text
                  style={{
                    color: theme.textSecondary,
                    fontSize: type.sizes.caption,
                    lineHeight: type.lineHeights.caption,
                    flex: 1,
                  }}
                >
                  When unfolded, tap <Text style={{ fontWeight: '600', color: theme.textPrimary }}>Full</Text> at the
                  top of the right pane to hide the story list and read full-width.
                </Text>
              </View>
            </View>
          </ScrollView>

          <Pressable
            onPress={handleClose}
            style={[styles.primaryBtn, { backgroundColor: theme.accent }]}
            accessibilityRole="button"
            accessibilityLabel="Get started"
          >
            <Text style={{ color: theme.accentText, fontSize: type.sizes.body, fontWeight: '700' }}>
              Got It
            </Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 460,
    maxHeight: '88%',
    borderRadius: 16,
    borderWidth: 1,
    padding: 18,
    elevation: 10,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
  },
  scrollContent: {
    paddingBottom: 6,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  brandBadge: {
    width: 34,
    height: 34,
    borderRadius: 9,
    overflow: 'hidden',
  },
  sectionBox: {
    marginTop: 14,
    padding: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  dotLg: {
    width: 11,
    height: 11,
    borderRadius: 6,
    marginTop: 4,
    flexShrink: 0,
  },
  dotSm: {
    width: 9,
    height: 9,
    borderRadius: 5,
    marginTop: 5,
    flexShrink: 0,
  },
  tipsWrap: {
    marginTop: 14,
    paddingHorizontal: 2,
  },
  tipRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  primaryBtn: {
    marginTop: 14,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
