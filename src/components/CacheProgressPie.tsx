import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

export interface PieAngles {
  clamped: number;
  rightDeg: number;
  leftDeg: number;
  showLeft: boolean;
}

export function computePieAngles(progress: number): PieAngles {
  const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  const deg = clamped * 360;
  return {
    clamped,
    rightDeg: Math.min(deg, 180),
    leftDeg: Math.max(0, deg - 180),
    showLeft: deg > 180,
  };
}

export interface CacheProgressPieProps {
  /** Caching progress in [0, 1]. */
  progress: number;
  /** Outer diameter in dp (even integer recommended for crisp half-clipping). */
  size?: number;
  /** Filled wedge color. */
  color: string;
  /** Unfilled track background color. */
  trackColor?: string;
  /** Outer ring border color. */
  borderColor?: string;
}

export function CacheProgressPie({
  progress,
  size = 12,
  color,
  trackColor,
  borderColor,
}: CacheProgressPieProps) {
  const normalizedSize = Math.max(8, Math.round(size / 2) * 2);
  const inner = normalizedSize - 2;
  const half = inner / 2;

  const animatedProgress = useSharedValue(computePieAngles(progress).clamped);

  useEffect(() => {
    const target = computePieAngles(progress).clamped;
    animatedProgress.value = withTiming(target, {
      duration: 220,
      easing: Easing.out(Easing.cubic),
    });
  }, [progress, animatedProgress]);

  const rightRotorStyle = useAnimatedStyle(() => {
    const deg = Math.min(animatedProgress.value * 360, 180);
    return {
      transform: [{ rotate: `${deg}deg` }],
    };
  });

  const leftRotorStyle = useAnimatedStyle(() => {
    const deg = animatedProgress.value * 360;
    const leftDeg = Math.max(0, deg - 180);
    return {
      opacity: deg > 180 ? 1 : 0,
      transform: [{ rotate: `${leftDeg}deg` }],
    };
  });

  return (
    <View
      style={[
        styles.outer,
        {
          width: normalizedSize,
          height: normalizedSize,
          borderRadius: normalizedSize / 2,
          backgroundColor: trackColor ?? `${color}26`,
          borderColor: borderColor ?? `${color}99`,
        },
      ]}
    >
      <View
        style={[
          styles.inner,
          {
            width: inner,
            height: inner,
            borderRadius: half,
          },
        ]}
      >
        {/* Right semicircle clip: left-filled rotor sweeps clockwise 12 -> 6 o'clock (0%..50%) */}
        <View style={[styles.halfClip, { left: half, width: half, height: inner }]}>
          <Animated.View
            style={[
              styles.rotor,
              { left: -half, width: inner, height: inner },
              rightRotorStyle,
            ]}
          >
            <View
              style={[
                styles.wedgeHalf,
                { left: 0, width: half, height: inner, backgroundColor: color },
              ]}
            />
          </Animated.View>
        </View>

        {/* Left semicircle clip: right-filled rotor sweeps clockwise 6 -> 12 o'clock (50%..100%) */}
        <View style={[styles.halfClip, { left: 0, width: half, height: inner }]}>
          <Animated.View
            style={[
              styles.rotor,
              { left: 0, width: inner, height: inner },
              leftRotorStyle,
            ]}
          >
            <View
              style={[
                styles.wedgeHalf,
                { left: half, width: half, height: inner, backgroundColor: color },
              ]}
            />
          </Animated.View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  inner: {
    position: 'relative',
    overflow: 'hidden',
  },
  halfClip: {
    position: 'absolute',
    top: 0,
    overflow: 'hidden',
  },
  rotor: {
    position: 'absolute',
    top: 0,
  },
  wedgeHalf: {
    position: 'absolute',
    top: 0,
  },
});
