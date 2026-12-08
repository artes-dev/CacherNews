import { Ionicons } from '@expo/vector-icons';
import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useSyncStore } from '@/store/syncStore';

export interface ToastBannerProps {
  durationMs?: number;
}

export function ToastBanner({ durationMs = 3500 }: ToastBannerProps) {
  const theme = useTheme();
  const type = useTypography();
  const toastMessage = useSyncStore((s) => s.toastMessage);
  const toastId = useSyncStore((s) => s.toastId);
  const dismissToast = useSyncStore((s) => s.dismissToast);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => {
      dismissToast();
    }, durationMs);
    return () => clearTimeout(timer);
  }, [toastMessage, toastId, durationMs, dismissToast]);

  if (!toastMessage) return null;

  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      <Pressable
        onPress={dismissToast}
        style={[
          styles.banner,
          {
            backgroundColor: theme.isDark ? theme.surfaceSecondary : theme.textPrimary,
            borderColor: theme.border,
          },
        ]}
        accessibilityRole="alert"
      >
        <Ionicons
          name="information-circle"
          size={18}
          color={theme.accent}
          style={{ marginRight: 8 }}
        />
        <Text
          style={{
            color: theme.isDark ? theme.textPrimary : theme.surface,
            fontSize: type.sizes.meta,
            flex: 1,
          }}
          numberOfLines={2}
        >
          {toastMessage}
        </Text>
        <Ionicons
          name="close"
          size={16}
          color={theme.isDark ? theme.textSecondary : theme.border}
          style={{ marginLeft: 8 }}
        />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 24,
    zIndex: 999,
    alignItems: 'center',
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 11,
    maxWidth: 520,
    width: '100%',
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
});
