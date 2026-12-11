import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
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

  const dotColor = isEffectivelyOnline ? STATUS_ONLINE_COLOR : STATUS_OFFLINE_COLOR;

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

  const wrapperSize = size + 10;

  return (
    <Pressable
      onPress={handlePress}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      style={styles.container}
    >
      <View style={[styles.wrapper, { width: wrapperSize, height: wrapperSize }]}>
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
  dot: {
    elevation: 1,
  },
});
