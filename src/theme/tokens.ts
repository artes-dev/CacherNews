export type ThemeId = 'light' | 'sepia' | 'dark' | 'oled' | 'system';
export type ResolvedThemeId = 'light' | 'sepia' | 'dark' | 'oled';
export type AccentId = 'orange' | 'rust' | 'indigo' | 'emerald';

export interface AccentPalette {
  id: AccentId;
  label: string;
  accent: string;
  accentText: string;
  accentSoftLight: string;
  accentSoftDark: string;
}

export const ACCENT_PALETTES: Record<AccentId, AccentPalette> = {
  orange: {
    id: 'orange',
    label: 'HN Vermilion',
    accent: '#FF6600',
    accentText: '#FFFFFF',
    accentSoftLight: '#FFF1E6',
    accentSoftDark: '#3B1E08',
  },
  rust: {
    id: 'rust',
    label: 'Terracotta',
    accent: '#C2410C',
    accentText: '#FFFFFF',
    accentSoftLight: '#FFEDD5',
    accentSoftDark: '#3A180B',
  },
  indigo: {
    id: 'indigo',
    label: 'Editorial Indigo',
    accent: '#4F46E5',
    accentText: '#FFFFFF',
    accentSoftLight: '#EEF2FF',
    accentSoftDark: '#1E1B4B',
  },
  emerald: {
    id: 'emerald',
    label: 'Forest Emerald',
    accent: '#059669',
    accentText: '#FFFFFF',
    accentSoftLight: '#ECFDF5',
    accentSoftDark: '#064E3B',
  },
};

export interface ThemeTokens {
  id: ResolvedThemeId;
  requestedId: ThemeId;
  accentId: AccentId;
  isDark: boolean;
  statusBarStyle: 'dark' | 'light';
  canvas: string;
  surface: string;
  surfaceSecondary: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  border: string;
  accent: string;
  accentText: string;
  accentSoft: string;
  statusOnline: string;
  statusOffline: string;
  statusWarning: string;
  statusInfo: string;
  codeBackground: string;
  quoteBorder: string;
  swipeBookmark: string;
  swipeRead: string;
  swipeDownload: string;
  danger: string;
  dangerSoft: string;
  depthBarColors: readonly string[];
}

interface BasePalette {
  id: ResolvedThemeId;
  isDark: boolean;
  statusBarStyle: 'dark' | 'light';
  canvas: string;
  surface: string;
  surfaceSecondary: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  border: string;
  codeBackground: string;
  quoteBorder: string;
  dangerSoft: string;
  depthBarColors: readonly string[];
}

const BASE_PALETTES: Record<ResolvedThemeId, BasePalette> = {
  light: {
    id: 'light',
    isDark: false,
    statusBarStyle: 'dark',
    canvas: '#FAF9F7',
    surface: '#FFFFFF',
    surfaceSecondary: '#F1EFEA',
    textPrimary: '#18181B',
    textSecondary: '#52525B',
    textMuted: '#71717A',
    border: '#E4E4E7',
    codeBackground: '#F4F4F5',
    quoteBorder: '#D4D4D8',
    dangerSoft: '#FEE2E2',
    depthBarColors: ['#FF6600', '#2563EB', '#059669', '#D97706', '#7C3AED', '#0D9488'],
  },
  sepia: {
    id: 'sepia',
    isDark: false,
    statusBarStyle: 'dark',
    canvas: '#F4ECD8',
    surface: '#FAF4E6',
    surfaceSecondary: '#EAE0C8',
    textPrimary: '#2C2218',
    textSecondary: '#6B5B47',
    textMuted: '#8B7963',
    border: '#DDD0B5',
    codeBackground: '#E8DEC6',
    quoteBorder: '#C7B694',
    dangerSoft: '#F9D8D4',
    depthBarColors: ['#C2410C', '#1D4ED8', '#047857', '#B45309', '#6D28D9', '#0F766E'],
  },
  dark: {
    id: 'dark',
    isDark: true,
    statusBarStyle: 'light',
    canvas: '#121316',
    surface: '#1C1E22',
    surfaceSecondary: '#262930',
    textPrimary: '#F4F4F5',
    textSecondary: '#A1A1AA',
    textMuted: '#71717A',
    border: '#2E3138',
    codeBackground: '#262930',
    quoteBorder: '#3F3F46',
    dangerSoft: '#451A1A',
    depthBarColors: ['#FB923C', '#60A5FA', '#34D399', '#FBBF24', '#A78BFA', '#2DD4BF'],
  },
  oled: {
    id: 'oled',
    isDark: true,
    statusBarStyle: 'light',
    canvas: '#000000',
    surface: '#0A0A0A',
    surfaceSecondary: '#141414',
    textPrimary: '#FAFAFA',
    textSecondary: '#A1A1AA',
    textMuted: '#71717A',
    border: '#222222',
    codeBackground: '#141414',
    quoteBorder: '#333333',
    dangerSoft: '#3D1414',
    depthBarColors: ['#FB923C', '#60A5FA', '#34D399', '#FBBF24', '#A78BFA', '#2DD4BF'],
  },
};

export const THEME_OPTIONS: Array<{ id: ThemeId; label: string; description: string }> = [
  { id: 'light', label: 'Light', description: 'Warm paper & crisp cards' },
  { id: 'sepia', label: 'Sepia', description: 'Warm book-ink contrast' },
  { id: 'dark', label: 'Dark', description: 'Low-glare slate surfaces' },
  { id: 'oled', label: 'OLED Black', description: 'True #000000 pure black' },
  { id: 'system', label: 'System', description: 'Follow Android system theme' },
];

export function resolveThemeId(
  themeId: ThemeId,
  systemScheme?: 'light' | 'dark' | null
): ResolvedThemeId {
  if (themeId === 'system') {
    return systemScheme === 'dark' ? 'dark' : 'light';
  }
  return themeId;
}

export function resolveThemeTokens(
  themeId: ThemeId = 'light',
  accentId: AccentId = 'orange',
  systemScheme?: 'light' | 'dark' | null
): ThemeTokens {
  const resolvedId = resolveThemeId(themeId, systemScheme);
  const base = BASE_PALETTES[resolvedId];
  const accent = ACCENT_PALETTES[accentId] ?? ACCENT_PALETTES.orange;

  return {
    id: resolvedId,
    requestedId: themeId,
    accentId: accent.id,
    isDark: base.isDark,
    statusBarStyle: base.statusBarStyle,
    canvas: base.canvas,
    surface: base.surface,
    surfaceSecondary: base.surfaceSecondary,
    textPrimary: base.textPrimary,
    textSecondary: base.textSecondary,
    textMuted: base.textMuted,
    border: base.border,
    accent: accent.accent,
    accentText: accent.accentText,
    accentSoft: base.isDark ? accent.accentSoftDark : accent.accentSoftLight,
    statusOnline: '#16A34A',
    statusOffline: '#DC2626',
    statusWarning: '#D97706',
    statusInfo: '#2563EB',
    codeBackground: base.codeBackground,
    quoteBorder: base.quoteBorder,
    swipeBookmark: '#D97706',
    swipeRead: '#2563EB',
    swipeDownload: '#16A34A',
    danger: '#DC2626',
    dangerSoft: base.dangerSoft,
    depthBarColors: base.depthBarColors,
  };
}
