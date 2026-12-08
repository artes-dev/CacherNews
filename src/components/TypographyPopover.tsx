import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { useSettingsStore } from '@/store/settingsStore';
import {
  TYPE_SCALE_MAX,
  TYPE_SCALE_MIN,
  TYPE_SIZE_PRESETS,
  getNearestTypePreset,
  stepTypeScale,
  type ReaderFontFamily,
  type ReaderLineHeight,
} from '@/theme/typography';

export interface TypographyPopoverProps {
  visible: boolean;
  onClose: () => void;
}

const FONT_OPTIONS: ReadonlyArray<{ id: ReaderFontFamily; label: string }> = [
  { id: 'sans', label: 'Sans' },
  { id: 'serif', label: 'Serif' },
  { id: 'mono', label: 'Mono' },
];

const LINE_HEIGHT_OPTIONS: ReadonlyArray<{ id: ReaderLineHeight; label: string }> = [
  { id: 'compact', label: 'Compact' },
  { id: 'comfortable', label: 'Comfortable' },
  { id: 'relaxed', label: 'Relaxed' },
];

export function TypographyPopover({ visible, onClose }: TypographyPopoverProps) {
  const theme = useTheme();
  const type = useTypography();
  const typeScale = useSettingsStore((s) => s.settings.typeScale);
  const readerFontFamily = useSettingsStore((s) => s.settings.readerFontFamily);
  const readerLineHeight = useSettingsStore((s) => s.settings.readerLineHeight);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const activePreset = getNearestTypePreset(typeScale);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.surface,
              borderColor: theme.border,
            },
          ]}
        >
          <View style={styles.headerRow}>
            <Text style={{ color: theme.textPrimary, fontSize: type.sizes.subhead, fontWeight: '700' }}>
              Typography & Reading
            </Text>
            <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button">
              <Ionicons name="close" size={20} color={theme.textSecondary} />
            </Pressable>
          </View>

          {/* Scale +/- and percentage */}
          <View style={styles.section}>
            <View style={styles.labelRow}>
              <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, fontWeight: '600' }}>
                TEXT SIZE
              </Text>
              <Text style={{ color: theme.accent, fontSize: type.sizes.caption, fontWeight: '700' }}>
                {type.scalePercent}%
              </Text>
            </View>

            <View style={styles.stepperRow}>
              <Pressable
                onPress={() => {
                  void updateSettings({ typeScale: stepTypeScale(typeScale, -1) });
                }}
                disabled={typeScale <= TYPE_SCALE_MIN}
                style={[
                  styles.stepBtn,
                  {
                    backgroundColor: theme.surfaceSecondary,
                    borderColor: theme.border,
                    opacity: typeScale <= TYPE_SCALE_MIN ? 0.45 : 1,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Decrease text size"
              >
                <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700' }}>A-</Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  void updateSettings({ typeScale: 1.0 });
                }}
                style={[
                  styles.resetBtn,
                  { backgroundColor: theme.surfaceSecondary, borderColor: theme.border },
                ]}
              >
                <Text style={{ color: theme.textSecondary, fontSize: type.sizes.caption, fontWeight: '600' }}>
                  Reset 100%
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  void updateSettings({ typeScale: stepTypeScale(typeScale, 1) });
                }}
                disabled={typeScale >= TYPE_SCALE_MAX}
                style={[
                  styles.stepBtn,
                  {
                    backgroundColor: theme.surfaceSecondary,
                    borderColor: theme.border,
                    opacity: typeScale >= TYPE_SCALE_MAX ? 0.45 : 1,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Increase text size"
              >
                <Text style={{ color: theme.textPrimary, fontSize: 18, fontWeight: '700' }}>A+</Text>
              </Pressable>
            </View>

            <View style={styles.presetRow}>
              {TYPE_SIZE_PRESETS.map((preset) => {
                const selected = activePreset === preset.label;
                return (
                  <Pressable
                    key={preset.label}
                    onPress={() => {
                      void updateSettings({ typeScale: preset.scale });
                    }}
                    style={[
                      styles.presetChip,
                      {
                        backgroundColor: selected ? theme.accentSoft : theme.surfaceSecondary,
                        borderColor: selected ? theme.accent : theme.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: selected ? theme.accent : theme.textPrimary,
                        fontSize: 12,
                        fontWeight: selected ? '700' : '500',
                      }}
                    >
                      {preset.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Reader Font Family */}
          <View style={styles.section}>
            <Text
              style={{
                color: theme.textSecondary,
                fontSize: type.sizes.caption,
                fontWeight: '600',
                marginBottom: 8,
              }}
            >
              READER FONT
            </Text>
            <View style={styles.segmentedRow}>
              {FONT_OPTIONS.map((opt) => {
                const selected = readerFontFamily === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => {
                      void updateSettings({ readerFontFamily: opt.id });
                    }}
                    style={[
                      styles.segmentBtn,
                      {
                        backgroundColor: selected ? theme.accentSoft : theme.surfaceSecondary,
                        borderColor: selected ? theme.accent : theme.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: selected ? theme.accent : theme.textPrimary,
                        fontSize: type.sizes.caption,
                        fontWeight: selected ? '700' : '500',
                      }}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Reader Line Height */}
          <View style={styles.section}>
            <Text
              style={{
                color: theme.textSecondary,
                fontSize: type.sizes.caption,
                fontWeight: '600',
                marginBottom: 8,
              }}
            >
              LINE SPACING
            </Text>
            <View style={styles.segmentedRow}>
              {LINE_HEIGHT_OPTIONS.map((opt) => {
                const selected = readerLineHeight === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => {
                      void updateSettings({ readerLineHeight: opt.id });
                    }}
                    style={[
                      styles.segmentBtn,
                      {
                        backgroundColor: selected ? theme.accentSoft : theme.surfaceSecondary,
                        borderColor: selected ? theme.accent : theme.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: selected ? theme.accent : theme.textPrimary,
                        fontSize: type.sizes.caption,
                        fontWeight: selected ? '700' : '500',
                      }}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    elevation: 8,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  section: {
    marginBottom: 14,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  stepBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resetBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  presetRow: {
    flexDirection: 'row',
    gap: 6,
  },
  presetChip: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 6,
    paddingVertical: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentedRow: {
    flexDirection: 'row',
    gap: 8,
  },
  segmentBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
