import { useMemo } from 'react';
import { useSettingsStore } from '@/store/settingsStore';
import { computeTypographyMetrics, type TypographyMetrics } from '@/theme/typography';

export function useTypography(): TypographyMetrics {
  const typeScale = useSettingsStore((s) => s.settings.typeScale);
  const readerFontFamily = useSettingsStore((s) => s.settings.readerFontFamily);
  const readerLineHeight = useSettingsStore((s) => s.settings.readerLineHeight);

  return useMemo(
    () => computeTypographyMetrics(typeScale, readerFontFamily, readerLineHeight),
    [typeScale, readerFontFamily, readerLineHeight]
  );
}
