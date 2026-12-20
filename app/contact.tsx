import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import React from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusDot } from '@/components/StatusDot';
import { APP_CONTACT } from '@/constants/contact';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';

export default function ContactScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const type = useTypography();

  const appVersion = Constants.expoConfig?.version ?? '1.3.1';

  const handleEmailPress = () => {
    void Linking.openURL(APP_CONTACT.mailtoUrl).catch(() => {
      Alert.alert(
        'Contact Email',
        `Email ${APP_CONTACT.publisherName} at:\n\n${APP_CONTACT.email}`
      );
    });
  };

  const handleOpenExternal = (url: string) => {
    void WebBrowser.openBrowserAsync(url).catch(() => {
      void Linking.openURL(url).catch(() => {
        Alert.alert('Website URL', url);
      });
    });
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
            Contact Us
          </Text>
        </View>
        <StatusDot />
      </View>

      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 32 }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.contentColumn}>
          {/* Direct Developer Contact Information */}
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.cardHeader, { color: theme.textSecondary, fontSize: type.sizes.xs }]}>
              DEVELOPER CONTACT INFORMATION
            </Text>

            <Text
              style={{
                color: theme.textPrimary,
                fontSize: type.sizes.subhead,
                fontWeight: '700',
                marginBottom: 6,
              }}
            >
              {APP_CONTACT.publisherName}
            </Text>
            <Text
              style={{
                color: theme.textSecondary,
                fontSize: type.sizes.meta,
                lineHeight: type.lineHeights.meta,
                marginBottom: 14,
              }}
            >
              Reach the developer of {APP_CONTACT.appName} directly for app support, bug reports,
              publisher attribution questions, privacy requests, or feedback.
            </Text>

            <View style={[styles.infoRow, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
                Publisher
              </Text>
              <Text
                selectable
                style={{ color: theme.textPrimary, fontSize: type.sizes.meta, fontWeight: '600' }}
              >
                {APP_CONTACT.publisherName}
              </Text>
            </View>

            <View style={[styles.infoRow, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
                Contact Email
              </Text>
              <Pressable onPress={handleEmailPress} hitSlop={6}>
                <Text
                  selectable
                  style={{ color: theme.accent, fontSize: type.sizes.meta, fontWeight: '700' }}
                >
                  {APP_CONTACT.email}
                </Text>
              </Pressable>
            </View>

            <View style={[styles.infoRow, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
                Contact Website
              </Text>
              <Pressable onPress={() => handleOpenExternal(APP_CONTACT.contactUrl)} hitSlop={6}>
                <Text
                  selectable
                  style={{ color: theme.accent, fontSize: type.sizes.caption, fontWeight: '600' }}
                >
                  cachernews.app/contact
                </Text>
              </Pressable>
            </View>

            <View style={[styles.infoRow, { borderBottomColor: theme.border }]}>
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
                Official Website
              </Text>
              <Pressable onPress={() => handleOpenExternal(APP_CONTACT.websiteUrl)} hitSlop={6}>
                <Text
                  selectable
                  style={{ color: theme.accent, fontSize: type.sizes.caption, fontWeight: '600' }}
                >
                  cachernews.app
                </Text>
              </Pressable>
            </View>

            <View style={[styles.infoRow, { borderBottomWidth: 0, paddingBottom: 4 }]}>
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}>
                App &amp; Version
              </Text>
              <Text
                selectable
                style={{ color: theme.textSecondary, fontSize: type.sizes.caption }}
              >
                {APP_CONTACT.packageName} • v{appVersion}
              </Text>
            </View>

            <View style={styles.actionsStack}>
              <Pressable
                onPress={handleEmailPress}
                style={[styles.primaryBtn, { backgroundColor: theme.accent }]}
                accessibilityRole="button"
                accessibilityLabel={`Email ${APP_CONTACT.email}`}
              >
                <Ionicons name="mail-outline" size={17} color={theme.accentText} />
                <Text
                  style={{
                    color: theme.accentText,
                    fontSize: type.sizes.meta,
                    fontWeight: '700',
                    marginLeft: 8,
                  }}
                >
                  Email {APP_CONTACT.email}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => handleOpenExternal(APP_CONTACT.contactUrl)}
                style={[
                  styles.secondaryBtn,
                  { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Open contact page on website"
              >
                <Ionicons name="globe-outline" size={16} color={theme.textPrimary} />
                <Text
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.meta,
                    fontWeight: '600',
                    marginLeft: 8,
                  }}
                >
                  Open Contact Page (cachernews.app/contact)
                </Text>
              </Pressable>
            </View>
          </View>

          {/* News Aggregator & Original Publishing Sources Disclosure */}
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.cardHeader, { color: theme.textSecondary, fontSize: type.sizes.xs }]}>
              NEWS SOURCES &amp; ATTRIBUTION
            </Text>
            <Text
              style={{
                color: theme.textSecondary,
                fontSize: type.sizes.meta,
                lineHeight: type.lineHeights.meta,
              }}
            >
              {APP_CONTACT.appName} is an independent, unofficial news aggregator and offline reader
              for public Hacker News (news.ycombinator.com) discussions and linked articles,
              published by {APP_CONTACT.publisherName}. It is not affiliated with Y Combinator.
            </Text>
            <Text
              style={{
                color: theme.textSecondary,
                fontSize: type.sizes.meta,
                lineHeight: type.lineHeights.meta,
                marginTop: 10,
              }}
            >
              Stories update continuously from the public Hacker News Firebase API
              (hacker-news.firebaseio.com) and Algolia HN Search API (hn.algolia.com). Every story
              and article clearly credits its original source domain / publisher, submitter or
              author, publication time, and original URL.
            </Text>
            <Text
              style={{
                color: theme.textSecondary,
                fontSize: type.sizes.meta,
                lineHeight: type.lineHeights.meta,
                marginTop: 10,
              }}
            >
              Publishers or authors with attribution or content questions can contact us directly at{' '}
              <Text style={{ color: theme.accent, fontWeight: '600' }} onPress={handleEmailPress}>
                {APP_CONTACT.email}
              </Text>
              .
            </Text>
          </View>

          {/* Policies & Source Code */}
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.cardHeader, { color: theme.textSecondary, fontSize: type.sizes.xs }]}>
              POLICIES &amp; SUPPORT LINKS
            </Text>

            <Pressable
              onPress={() => handleOpenExternal(APP_CONTACT.privacyUrl)}
              style={[
                styles.linkRow,
                { borderBottomColor: theme.border, borderBottomWidth: StyleSheet.hairlineWidth },
              ]}
            >
              <Ionicons name="shield-checkmark-outline" size={18} color={theme.accent} />
              <Text
                style={{
                  color: theme.textPrimary,
                  fontSize: type.sizes.body,
                  fontWeight: '600',
                  flex: 1,
                  marginLeft: 10,
                }}
              >
                Privacy Policy
              </Text>
              <Ionicons name="open-outline" size={16} color={theme.textMuted} />
            </Pressable>

            <Pressable
              onPress={() => handleOpenExternal(APP_CONTACT.termsUrl)}
              style={[
                styles.linkRow,
                { borderBottomColor: theme.border, borderBottomWidth: StyleSheet.hairlineWidth },
              ]}
            >
              <Ionicons name="document-text-outline" size={18} color={theme.accent} />
              <Text
                style={{
                  color: theme.textPrimary,
                  fontSize: type.sizes.body,
                  fontWeight: '600',
                  flex: 1,
                  marginLeft: 10,
                }}
              >
                Terms of Service
              </Text>
              <Ionicons name="open-outline" size={16} color={theme.textMuted} />
            </Pressable>

            <Pressable
              onPress={() => handleOpenExternal(APP_CONTACT.issuesUrl)}
              style={[styles.linkRow, { paddingBottom: 2 }]}
            >
              <Ionicons name="logo-github" size={18} color={theme.accent} />
              <Text
                style={{
                  color: theme.textPrimary,
                  fontSize: type.sizes.body,
                  fontWeight: '600',
                  flex: 1,
                  marginLeft: 10,
                }}
              >
                Report an Issue on GitHub
              </Text>
              <Ionicons name="open-outline" size={16} color={theme.textMuted} />
            </Pressable>
          </View>
        </View>
      </ScrollView>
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
    paddingHorizontal: 14,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconBtn: {
    padding: 4,
  },
  scrollContent: {
    padding: 16,
  },
  contentColumn: {
    width: '100%',
    maxWidth: 680,
    alignSelf: 'center',
  },
  card: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    marginBottom: 14,
  },
  cardHeader: {
    fontWeight: '700',
    letterSpacing: 0.6,
    marginBottom: 10,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  actionsStack: {
    marginTop: 14,
    gap: 10,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 11,
    paddingHorizontal: 14,
  },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
  },
});
