import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetchFirebaseItem, fetchFirebaseUserWithSummaries } from '@/api/firebaseClient';
import { CommentHtml } from '@/components/CommentHtml';
import { StatusDot } from '@/components/StatusDot';
import { usersRepo } from '@/db/repositories';
import type { UserRecord, UserSubmissionSummary } from '@/db/types';
import { useDbSubscription } from '@/hooks/useDbSubscription';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useNavigationStore } from '@/store/navigationStore';
import { useSyncStore } from '@/store/syncStore';
import { formatAccountAge, formatRelativeTime } from '@/utils/timeFormat';

function parseSummaries(json: string): UserSubmissionSummary[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as UserSubmissionSummary[]) : [];
  } catch {
    return [];
  }
}

export default function UserProfileScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const username = decodeURIComponent(String(id ?? '')).trim();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const type = useTypography();
  const { isEffectivelyOnline } = useNetworkStatus();

  const setSelectedStoryId = useNavigationStore((s) => s.setSelectedStoryId);
  const setActiveDetailTab = useNavigationStore((s) => s.setActiveDetailTab);
  const showToast = useSyncStore((s) => s.showToast);

  const [user, setUser] = useState<UserRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadCachedUser = useCallback(async () => {
    if (!username) {
      setLoading(false);
      return;
    }
    try {
      const record = await usersRepo.getUserById(username);
      setUser(record);
    } finally {
      setLoading(false);
    }
  }, [username]);

  const hydrateFromNetwork = useCallback(async () => {
    if (!username || !isEffectivelyOnline) return;
    setRefreshing(true);
    try {
      const result = await fetchFirebaseUserWithSummaries(username, 15);
      if (result) {
        await usersRepo.upsertUser({
          id: result.user.id,
          karma: result.user.karma,
          created: result.user.created,
          about: result.user.about ?? null,
          submitted: result.summaries,
          fetched_at: Date.now(),
        });
      }
    } catch {
      // Keep cached profile if network fetch fails
    } finally {
      setRefreshing(false);
    }
  }, [username, isEffectivelyOnline]);

  useEffect(() => {
    void loadCachedUser();
  }, [loadCachedUser]);

  useEffect(() => {
    void hydrateFromNetwork();
  }, [hydrateFromNetwork]);

  useDbSubscription(
    ['users'],
    useCallback(() => {
      void loadCachedUser();
    }, [loadCachedUser])
  );

  const handleOpenSubmission = async (sub: UserSubmissionSummary) => {
    if (sub.type !== 'comment') {
      setSelectedStoryId(sub.id);
      setActiveDetailTab('comments');
      router.push({ pathname: '/item/[id]', params: { id: String(sub.id) } });
      return;
    }

    if (!isEffectivelyOnline) {
      showToast('Go online to resolve parent thread for this comment');
      return;
    }

    try {
      let current = await fetchFirebaseItem(sub.id);
      let hops = 0;
      while (current && current.type === 'comment' && current.parent && hops < 12) {
        current = await fetchFirebaseItem(current.parent);
        hops++;
      }
      if (current && current.id) {
        setSelectedStoryId(current.id);
        setActiveDetailTab('comments');
        router.push({ pathname: '/item/[id]', params: { id: String(current.id) } });
        return;
      }
    } catch {
      // Fall through
    }
    showToast('Could not open thread');
  };

  const submissions = user ? parseSummaries(user.submitted_json) : [];

  return (
    <View style={[styles.container, { backgroundColor: theme.canvas }]}>
      <View
        style={[
          styles.header,
          {
            backgroundColor: theme.surface,
            borderBottomColor: theme.border,
            paddingTop: Math.max(insets.top, 8),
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
            {username || 'User'}
          </Text>
        </View>

        <View style={styles.headerRight}>
          {refreshing && <ActivityIndicator size="small" color={theme.accent} />}
          <StatusDot />
        </View>
      </View>

      {loading && !user ? (
        <View style={styles.centered}>
          <ActivityIndicator size="small" color={theme.accent} />
          <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, marginTop: 10 }}>
            Loading profile...
          </Text>
        </View>
      ) : !user ? (
        <View style={styles.centered}>
          <Ionicons name="person-outline" size={38} color={theme.textMuted} />
          <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700', marginTop: 12 }}>
            User Not Cached
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, marginTop: 6, textAlign: 'center', maxWidth: 280 }}>
            {isEffectivelyOnline
              ? 'Could not load this Hacker News user profile.'
              : 'Connect to the internet to fetch this user profile.'}
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.scrollContent}>
          <View
            style={[
              styles.profileCard,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <View style={styles.profileTop}>
              <View style={[styles.avatar, { backgroundColor: theme.accentSoft }]}>
                <Text style={{ color: theme.accent, fontSize: 20, fontWeight: '800' }}>
                  {user.id.slice(0, 1).toUpperCase()}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.textPrimary, fontSize: type.sizes.headline, fontWeight: '800' }}>
                  {user.id}
                </Text>
                <Text style={{ color: theme.textSecondary, fontSize: type.sizes.meta, marginTop: 2 }}>
                  Account age: {formatAccountAge(user.created)}
                </Text>
              </View>
              <View style={[styles.karmaBadge, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}>
                <Text style={{ color: theme.accent, fontSize: type.sizes.subhead, fontWeight: '800' }}>
                  {user.karma}
                </Text>
                <Text style={{ color: theme.accent, fontSize: 10, fontWeight: '600' }}>karma</Text>
              </View>
            </View>

            {Boolean(user.about && user.about.trim()) && (
              <View
                style={[
                  styles.aboutBox,
                  { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
                ]}
              >
                <Text style={{ color: theme.textMuted, fontSize: type.sizes.xs, fontWeight: '700', marginBottom: 6 }}>
                  ABOUT
                </Text>
                <CommentHtml
                  html={user.about}
                  onOpenCachedStory={(sid) =>
                    router.push({ pathname: '/item/[id]', params: { id: String(sid) } })
                  }
                  onOpenCachedArticle={(sid) =>
                    router.push({ pathname: '/reader/[id]', params: { id: String(sid) } })
                  }
                />
              </View>
            )}
          </View>

          <Text
            style={{
              color: theme.textSecondary,
              fontSize: type.sizes.caption,
              fontWeight: '700',
              marginTop: 16,
              marginBottom: 8,
              textTransform: 'uppercase',
            }}
          >
            Recent Submissions ({submissions.length})
          </Text>

          {submissions.length === 0 ? (
            <View
              style={[
                styles.emptySubs,
                { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              <Text style={{ color: theme.textMuted, fontSize: type.sizes.meta }}>
                No submission summaries cached yet.
              </Text>
            </View>
          ) : (
            submissions.map((sub) => (
              <Pressable
                key={sub.id}
                onPress={() => {
                  void handleOpenSubmission(sub);
                }}
                style={[
                  styles.subCard,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                ]}
              >
                <View style={styles.subTop}>
                  <View style={[styles.typePill, { backgroundColor: theme.surfaceSecondary }]}>
                    <Text style={{ color: theme.textSecondary, fontSize: 10, fontWeight: '700' }}>
                      {sub.type.toUpperCase()}
                    </Text>
                  </View>
                  <Text style={{ color: theme.textMuted, fontSize: type.sizes.xs }}>
                    {sub.score > 0 ? `${sub.score} pts • ` : ''}
                    {formatRelativeTime(sub.time)}
                  </Text>
                </View>
                <Text
                  numberOfLines={3}
                  style={{
                    color: theme.textPrimary,
                    fontSize: type.sizes.body,
                    fontWeight: '500',
                    marginTop: 6,
                  }}
                >
                  {sub.title}
                </Text>
              </Pressable>
            ))
          )}
        </ScrollView>
      )}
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
    gap: 10,
  },
  iconBtn: {
    padding: 4,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  scrollContent: {
    padding: 14,
    paddingBottom: 40,
  },
  profileCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
  },
  profileTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  karmaBadge: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 6,
    alignItems: 'center',
  },
  aboutBox: {
    marginTop: 14,
    padding: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  emptySubs: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
  },
  subCard: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
  },
  subTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  typePill: {
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
});
