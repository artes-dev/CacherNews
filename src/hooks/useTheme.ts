import { useMemo } from 'react';
import { useColorScheme } from 'react-native';
import { useSettingsStore } from '@/store/settingsStore';
import { resolveThemeTokens, type ThemeTokens } from '@/theme/tokens';

export function useTheme(): ThemeTokens {
  const themeId = useSettingsStore((s) => s.settings.themeId);
  const accentId = useSettingsStore((s) => s.settings.accentId);
  const systemScheme = useColorScheme();

  return useMemo(
    () => resolveThemeTokens(themeId, accentId, systemScheme),
    [themeId, accentId, systemScheme]
  );
}
