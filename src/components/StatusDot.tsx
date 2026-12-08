import React, { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useSyncProgress } from '@/hooks/useSyncProgress';
import { useSyncStore } from '@/store/syncStore';

export interface StatusDotProps {
  onPress?: () => void;
  size?: number;
  testID?: string;
}

export const STATUS_ONLINE_COLOR = '#16A34A';
export const STATUS_OFFLINE_COLOR = '#DC2626';

export function StatusDot({ onPress, size = 12, testID = 'status-dot' }: StatusDotProps) {
  const { isEffectivelyOnline, manualOfflineMode } = useNetworkStatus();
  const { isAnySyncActive } = useSyncProgress();
  const setStatusSheetOpen = useSyncStore((s) => s.setStatusSheetOpen);

  const pulseProgress = useSharedValue(0);

  useEffect(() => {
    if (isAnySyncActive) {
      pulseProgress.value = 0;
      pulseProgress.value = withRepeat(
        withTiming(1, { duration: 1200, easing: Easing.out(Easing.ease) }),
        -1,
        false
      );
    } else {
      cancelAnimation(pulseProgress);
      pulseProgress.value = 0;
    }
  }, [isAnySyncActive, pulseProgress]);

  const dotColor = isEffectivelyOnline ? STATUS_ONLINE_COLOR : STATUS_OFFLINE_COLOR;

  const ringStyle = useAnimatedStyle(() => {
    if (!isAnySyncActive) {
      return {
        opacity: 0,
        transform: [{ scale: 1 }],
      };
    }
    return {
      opacity: (1 - pulseProgress.value) * 0.75,
      transform: [{ scale: 1 + pulseProgress.value * 0.9 }],
    };
  }, [isAnySyncActive]);

  const handlePress = () => {
    if (onPress) {
      onPress();
    } else {
      setStatusSheetOpen(true);
    }
  };

  const accessibilityLabel = isAnySyncActive
    ? 'Syncing in progress. Tap for connection details.'
    : isEffectivelyOnline
      ? 'Online. Tap for connection details.'
      : manualOfflineMode
        ? 'Manual Offline Mode enabled. Tap for connection details.'
        : 'Offline. Tap for connection details.';

  const ringSize = size + 10;

  return (
    <Pressable
      onPress={handlePress}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      style={styles.container}
    >
      <View style={[styles.wrapper, { width: ringSize, height: ringSize }]}>
        <Animated.View
          pointerEvents="none"
          style={[
            styles.ring,
            {
              width: ringSize,
              height: ringSize,
              borderRadius: ringSize / 2,
              borderColor: dotColor,
            },
            ringStyle,
          ]}
        />
        <View
          style={[
            styles.dot,
            {
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: dotColor,
            },
          ]}
        />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 4,
  },
  wrapper: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    position: 'absolute',
    borderWidth: 2,
  },
  dot: {
    elevation: 1,
  },
});
