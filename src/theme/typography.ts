import { Platform } from 'react-native';

export type ReaderFontFamily = 'sans' | 'serif' | 'mono';
export type ReaderLineHeight = 'compact' | 'comfortable' | 'relaxed';
export type TypeSizePreset = 'XS' | 'S' | 'M' | 'L' | 'XL' | 'XXL';

export const TYPE_SCALE_MIN = 0.8;
export const TYPE_SCALE_MAX = 1.6;
export const TYPE_SCALE_STEP = 0.05;
export const DEFAULT_TYPE_SCALE = 1.0;

export const TYPE_SIZE_PRESETS: ReadonlyArray<{ label: TypeSizePreset; scale: number }> = [
  { label: 'XS', scale: 0.8 },
  { label: 'S', scale: 0.9 },
  { label: 'M', scale: 1.0 },
  { label: 'L', scale: 1.15 },
  { label: 'XL', scale: 1.35 },
  { label: 'XXL', scale: 1.6 },
];

export const LINE_HEIGHT_MULTIPLIERS: Record<ReaderLineHeight, number> = {
  compact: 1.35,
  comfortable: 1.55,
  relaxed: 1.75,
};

/**
 * Optimal ~68ch reading measure at scale = 1.0 in dp.
 * Used as default constant and scaled dynamically by computeTypographyMetrics.
 */
export const READER_MAX_MEASURE_DP = Math.round(68 * 9.5);

export function getReaderMaxMeasureDp(scale: number = DEFAULT_TYPE_SCALE): number {
  const clamped = clampTypeScale(scale);
  return Math.round(68 * 9.5 * clamped);
}

export function clampTypeScale(scale: number): number {
  if (!Number.isFinite(scale)) return DEFAULT_TYPE_SCALE;
  const clamped = Math.min(TYPE_SCALE_MAX, Math.max(TYPE_SCALE_MIN, scale));
  return Math.round(clamped * 100) / 100;
}

export function stepTypeScale(scale: number, deltaSteps: number): number {
  const next = clampTypeScale(scale) + deltaSteps * TYPE_SCALE_STEP;
  return clampTypeScale(next);
}

export function getNearestTypePreset(scale: number): TypeSizePreset | null {
  const clamped = clampTypeScale(scale);
  for (const preset of TYPE_SIZE_PRESETS) {
    if (Math.abs(preset.scale - clamped) < 0.025) {
      return preset.label;
    }
  }
  return null;
}

function resolveNativeFontFamily(fontFamily: ReaderFontFamily): string | undefined {
  if (fontFamily === 'serif') {
    return Platform.select({
      ios: 'Georgia',
      android: 'serif',
      default: 'serif',
    });
  }
  if (fontFamily === 'mono') {
    return Platform.select({
      ios: 'Menlo',
      android: 'monospace',
      default: 'monospace',
    });
  }
  return undefined;
}

function resolveCssFontFamily(fontFamily: ReaderFontFamily): string {
  switch (fontFamily) {
    case 'serif':
      return 'Georgia, "Noto Serif", "Times New Roman", serif';
    case 'mono':
      return '"JetBrains Mono", "Roboto Mono", ui-monospace, monospace';
    case 'sans':
    default:
      return '-apple-system, BlinkMacSystemFont, "Roboto", "Segoe UI", sans-serif';
  }
}

export interface TypographyMetrics {
  scale: number;
  scalePercent: number;
  fontFamily: ReaderFontFamily;
  lineHeightMode: ReaderLineHeight;
  lineHeightMultiplier: number;
  nativeReaderFontFamily: string | undefined;
  nativeMonoFontFamily: string | undefined;
  cssFontFamily: string;
  maxMeasureDp: number;
  sizes: {
    xs: number;
    caption: number;
    meta: number;
    body: number;
    readerBody: number;
    subhead: number;
    title: number;
    headline: number;
    code: number;
  };
  lineHeights: {
    caption: number;
    meta: number;
    body: number;
    readerBody: number;
    subhead: number;
    title: number;
    headline: number;
    code: number;
  };
}

function scaled(base: number, scale: number): number {
  return Math.round(base * scale * 10) / 10;
}

export function computeTypographyMetrics(
  scale: number = DEFAULT_TYPE_SCALE,
  fontFamily: ReaderFontFamily = 'serif',
  lineHeightMode: ReaderLineHeight = 'comfortable'
): TypographyMetrics {
  const clampedScale = clampTypeScale(scale);
  const multiplier = LINE_HEIGHT_MULTIPLIERS[lineHeightMode] ?? LINE_HEIGHT_MULTIPLIERS.comfortable;

  const xs = scaled(11, clampedScale);
  const caption = scaled(12, clampedScale);
  const meta = scaled(13, clampedScale);
  const body = scaled(15, clampedScale);
  const readerBody = scaled(16.5, clampedScale);
  const subhead = scaled(16, clampedScale);
  const title = scaled(18, clampedScale);
  const headline = scaled(22, clampedScale);
  const code = scaled(13.5, clampedScale);

  return {
    scale: clampedScale,
    scalePercent: Math.round(clampedScale * 100),
    fontFamily,
    lineHeightMode,
    lineHeightMultiplier: multiplier,
    nativeReaderFontFamily: resolveNativeFontFamily(fontFamily),
    nativeMonoFontFamily: resolveNativeFontFamily('mono'),
    cssFontFamily: resolveCssFontFamily(fontFamily),
    maxMeasureDp: getReaderMaxMeasureDp(clampedScale),
    sizes: {
      xs,
      caption,
      meta,
      body,
      readerBody,
      subhead,
      title,
      headline,
      code,
    },
    lineHeights: {
      caption: Math.round(caption * 1.35),
      meta: Math.round(meta * 1.35),
      body: Math.round(body * multiplier),
      readerBody: Math.round(readerBody * multiplier),
      subhead: Math.round(subhead * 1.35),
      title: Math.round(title * 1.3),
      headline: Math.round(headline * 1.25),
      code: Math.round(code * 1.45),
    },
  };
}
