import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Stub native UI-only packages imported by CommentTree.tsx / ReaderView.tsx so
// their pure exported helpers can be tested directly in Vitest Node environment.
vi.mock('@expo/vector-icons', () => ({
  Ionicons: 'Ionicons',
}));
vi.mock('@shopify/flash-list', () => ({
  FlashList: 'FlashList',
}));
vi.mock('expo-haptics', () => ({
  selectionAsync: async () => {},
}));
vi.mock('expo-web-browser', () => ({
  openBrowserAsync: async () => ({ type: 'dismiss' }),
}));
vi.mock('react-native-webview', () => ({
  default: 'WebView',
}));
vi.mock('react-native-reanimated', () => ({
  default: { View: 'Animated.View' },
  Easing: { out: () => () => 0, cubic: () => 0 },
  useAnimatedStyle: () => ({}),
  useSharedValue: (v: number) => ({ value: v }),
  withTiming: (v: number) => v,
}));

import { computePieAngles } from '@/components/CacheProgressPie';
import {
  buildFlattenedCommentTree,
  computeCollapsedIdsForDepth,
  formatCollapseToggleLabel,
} from '@/components/CommentTree';
import {
  buildOfflineReaderHtml,
  READER_CSP_META,
  resolveArticleViewMode,
} from '@/components/ReaderView';
import { closeDb, initDbWithExecutor, metaRepo, setDbExecutor } from '@/db';
import { NodeSqliteAdapter } from '@/db/nodeSqliteAdapter';
import type { CommentRecord } from '@/db/types';
import { computeFoldableLayout } from '@/hooks/useFoldableLayout';
import {
  DEFAULT_SETTINGS,
  SETTINGS_META_KEY,
  useSettingsStore,
} from '@/store/settingsStore';
import { ONBOARDING_SEEN_META_KEY, useSyncStore } from '@/store/syncStore';
import {
  ACCENT_PALETTES,
  resolveThemeId,
  resolveThemeTokens,
} from '@/theme/tokens';
import {
  clampTypeScale,
  computeTypographyMetrics,
  getNearestTypePreset,
  getReaderMaxMeasureDp,
  READER_MAX_MEASURE_DP,
  stepTypeScale,
  TYPE_SCALE_MAX,
  TYPE_SCALE_MIN,
  TYPE_SIZE_PRESETS,
} from '@/theme/typography';

function makeComment(overrides: Partial<CommentRecord> & { id: number }): CommentRecord {
  return {
    story_id: 1,
    parent_id: 1,
    author: 'user',
    text: '<p>Comment</p>',
    plain_text: 'Comment',
    time: 1000,
    depth: 0,
    position: 0,
    is_dead: 0,
    is_deleted: 0,
    is_upvoted: 0,
    is_pending: 0,
    outbox_id: null,
    ...overrides,
  };
}

describe('Foldable & Responsive Layout (useFoldableLayout.ts)', () => {
  it('returns compact single-pane layout below 600dp', () => {
    const layout = computeFoldableLayout({
      width: 412,
      height: 915,
      dualPaneEnabled: true,
      splitRatio: '40/60',
      sideBySideEnabled: true,
      hinge: null,
    });

    expect(layout.mode).toBe('compact');
    expect(layout.isDualPane).toBe(false);
    expect(layout.canSideBySide).toBe(false);
    expect(layout.isSideBySide).toBe(false);
    expect(layout.hingeGutterDp).toBe(0);
    expect(layout.masterWidth).toBe(412);
    expect(layout.detailWidth).toBe(412);
    expect(layout.isLandscape).toBe(false);
  });

  it('uses configured splitRatio (35/65, 40/60, 45/55) with 16dp gutter on flat displays >= 600dp', () => {
    const r35 = computeFoldableLayout({
      width: 1000,
      height: 700,
      dualPaneEnabled: true,
      splitRatio: '35/65',
      sideBySideEnabled: false,
      hinge: null,
    });
    expect(r35.mode).toBe('expanded');
    expect(r35.isDualPane).toBe(true);
    expect(r35.hasActiveHinge).toBe(false);
    expect(r35.hingeGutterDp).toBe(16);
    expect(r35.masterWidth).toBe(350);
    expect(r35.detailWidth).toBe(1000 - 350 - 16);

    const r40 = computeFoldableLayout({
      width: 800,
      height: 900,
      dualPaneEnabled: true,
      splitRatio: '40/60',
      sideBySideEnabled: true,
      hinge: { status: 'unknown' },
    });
    expect(r40.hasActiveHinge).toBe(false);
    expect(r40.hingeGutterDp).toBe(16);
    expect(r40.masterWidth).toBe(320);
    expect(r40.detailWidth).toBe(800 - 320 - 16);
    expect(r40.canSideBySide).toBe(false);

    const r45 = computeFoldableLayout({
      width: 1000,
      height: 700,
      dualPaneEnabled: true,
      splitRatio: '45/55',
      sideBySideEnabled: true,
      hinge: null,
    });
    expect(r45.masterWidth).toBe(450);
    expect(r45.detailWidth).toBe(1000 - 450 - 16);

    // When dualPaneEnabled is false, even >= 600dp stays single-pane
    const disabled = computeFoldableLayout({
      width: 900,
      height: 700,
      dualPaneEnabled: false,
      splitRatio: '40/60',
      sideBySideEnabled: true,
      hinge: null,
    });
    expect(disabled.mode).toBe('expanded');
    expect(disabled.isDualPane).toBe(false);
    expect(disabled.hingeGutterDp).toBe(0);
    expect(disabled.masterWidth).toBe(900);
    expect(disabled.detailWidth).toBe(900);
  });

  it('enforces center-hinge safety (24dp gutter, masterWidth <= floor(width/2 - 12)) when physical hinge is active', () => {
    for (const ratio of ['35/65', '40/60', '45/55'] as const) {
      const width = 840;
      const layout = computeFoldableLayout({
        width,
        height: 920,
        dualPaneEnabled: true,
        splitRatio: ratio,
        sideBySideEnabled: true,
        hinge: { status: 'half_opened', angle: 135 },
      });

      expect(layout.mode).toBe('expanded');
      expect(layout.isDualPane).toBe(true);
      expect(layout.hasActiveHinge).toBe(true);
      expect(layout.hingeGutterDp).toBe(24);
      expect(layout.masterWidth).toBeLessThanOrEqual(Math.floor(width / 2 - 12));
      expect(layout.masterWidth).toBe(408);
      // Detail pane starts at masterWidth + hingeGutterDp (432), past the 420dp 50% crease
      expect(layout.masterWidth + layout.hingeGutterDp).toBeGreaterThanOrEqual(width / 2 + 12);
      expect(layout.masterWidth + layout.hingeGutterDp + layout.detailWidth).toBe(width);
    }
  });

  it('computes side-by-side eligibility at >= 840dp based on sideBySideEnabled', () => {
    const enabled = computeFoldableLayout({
      width: 840,
      height: 1000,
      dualPaneEnabled: true,
      splitRatio: '40/60',
      sideBySideEnabled: true,
      hinge: null,
    });
    expect(enabled.canSideBySide).toBe(true);
    expect(enabled.isSideBySide).toBe(true);

    const disabled = computeFoldableLayout({
      width: 1200,
      height: 800,
      dualPaneEnabled: true,
      splitRatio: '40/60',
      sideBySideEnabled: false,
      hinge: null,
    });
    expect(disabled.canSideBySide).toBe(false);
    expect(disabled.isSideBySide).toBe(false);

    const justUnder = computeFoldableLayout({
      width: 839,
      height: 1000,
      dualPaneEnabled: true,
      splitRatio: '40/60',
      sideBySideEnabled: true,
      hinge: null,
    });
    expect(justUnder.canSideBySide).toBe(false);
  });
});

describe('Themes & Accent Palettes (tokens.ts)', () => {
  it('defaults to Light mode with exact specification hex tokens', () => {
    const light = resolveThemeTokens();
    expect(light.id).toBe('light');
    expect(light.isDark).toBe(false);
    expect(light.statusBarStyle).toBe('dark');
    expect(light.canvas).toBe('#FAF9F7');
    expect(light.surface).toBe('#FFFFFF');
    expect(light.surfaceSecondary).toBe('#F1EFEA');
    expect(light.textPrimary).toBe('#18181B');
    expect(light.textSecondary).toBe('#52525B');
    expect(light.border).toBe('#E4E4E7');
    expect(light.accent).toBe('#FF6600');
    expect(light.statusOnline).toBe('#16A34A');
    expect(light.statusOffline).toBe('#DC2626');
  });

  it('resolves Sepia, Dark, OLED (#000000), and System themes with accent overrides', () => {
    const sepia = resolveThemeTokens('sepia', 'rust');
    expect(sepia.id).toBe('sepia');
    expect(sepia.isDark).toBe(false);
    expect(sepia.canvas).toBe('#F4ECD8');
    expect(sepia.accent).toBe(ACCENT_PALETTES.rust.accent);
    expect(sepia.accentSoft).toBe(ACCENT_PALETTES.rust.accentSoftLight);

    const dark = resolveThemeTokens('dark', 'indigo');
    expect(dark.id).toBe('dark');
    expect(dark.isDark).toBe(true);
    expect(dark.statusBarStyle).toBe('light');
    expect(dark.canvas).toBe('#121316');
    expect(dark.accent).toBe(ACCENT_PALETTES.indigo.accent);
    expect(dark.accentSoft).toBe(ACCENT_PALETTES.indigo.accentSoftDark);

    const oled = resolveThemeTokens('oled', 'emerald');
    expect(oled.id).toBe('oled');
    expect(oled.isDark).toBe(true);
    expect(oled.canvas).toBe('#000000');
    expect(oled.accent).toBe(ACCENT_PALETTES.emerald.accent);

    expect(resolveThemeId('system', 'light')).toBe('light');
    expect(resolveThemeId('system', 'dark')).toBe('dark');
    expect(resolveThemeId('system', null)).toBe('light');

    const sysDark = resolveThemeTokens('system', 'orange', 'dark');
    expect(sysDark.id).toBe('dark');
    expect(sysDark.requestedId).toBe('system');
  });
});

describe('Typography Scaling & Reading Measure (typography.ts)', () => {
  it('clamps and steps typeScale strictly within [0.80, 1.60]', () => {
    expect(TYPE_SCALE_MIN).toBe(0.8);
    expect(TYPE_SCALE_MAX).toBe(1.6);

    expect(clampTypeScale(0.4)).toBe(0.8);
    expect(clampTypeScale(2.5)).toBe(1.6);
    expect(clampTypeScale(Number.NaN)).toBe(1.0);
    expect(clampTypeScale(1.153)).toBe(1.15);

    expect(stepTypeScale(1.0, 1)).toBe(1.05);
    expect(stepTypeScale(1.0, -2)).toBe(0.9);
    expect(stepTypeScale(0.8, -1)).toBe(0.8);
    expect(stepTypeScale(1.6, 1)).toBe(1.6);

    expect(TYPE_SIZE_PRESETS.map((p) => p.label)).toEqual(['XS', 'S', 'M', 'L', 'XL', 'XXL']);
    expect(getNearestTypePreset(0.8)).toBe('XS');
    expect(getNearestTypePreset(1.0)).toBe('M');
    expect(getNearestTypePreset(1.6)).toBe('XXL');
    expect(getNearestTypePreset(1.25)).toBeNull();
  });

  it('computes scaled metrics for Sans/Serif/Mono, line heights, and ~68ch measure', () => {
    expect(READER_MAX_MEASURE_DP).toBe(Math.round(68 * 9.5));
    expect(getReaderMaxMeasureDp(1.0)).toBe(646);
    expect(getReaderMaxMeasureDp(1.5)).toBe(Math.round(68 * 9.5 * 1.5));

    const compactSans = computeTypographyMetrics(0.8, 'sans', 'compact');
    expect(compactSans.scale).toBe(0.8);
    expect(compactSans.scalePercent).toBe(80);
    expect(compactSans.lineHeightMultiplier).toBe(1.35);
    expect(compactSans.cssFontFamily).toContain('sans-serif');
    expect(compactSans.nativeReaderFontFamily).toBeUndefined();
    expect(compactSans.sizes.body).toBe(12); // 15 * 0.8

    const relaxedSerif = computeTypographyMetrics(1.0, 'serif', 'relaxed');
    expect(relaxedSerif.lineHeightMultiplier).toBe(1.75);
    expect(relaxedSerif.cssFontFamily).toContain('serif');
    expect(relaxedSerif.nativeReaderFontFamily).toBe('serif');

    const comfortableMono = computeTypographyMetrics(1.6, 'mono', 'comfortable');
    expect(comfortableMono.scalePercent).toBe(160);
    expect(comfortableMono.lineHeightMultiplier).toBe(1.55);
    expect(comfortableMono.cssFontFamily).toContain('monospace');
    expect(comfortableMono.nativeReaderFontFamily).toBe('monospace');
    expect(comfortableMono.sizes.body).toBe(24); // 15 * 1.6
  });
});

describe('CommentTree Pure Tree Builder & Offline Reader HTML Builder', () => {
  it('attaches nested is_pending=1 replies under parent_id sorted (time ASC, id DESC) without position collisions and counts collapsed subtrees', () => {
    const comments: CommentRecord[] = [
      makeComment({ id: 10, story_id: 1, parent_id: 1, depth: 0, position: 0, time: 100 }),
      makeComment({ id: 11, story_id: 1, parent_id: 10, depth: 1, position: 1, time: 110 }),
      makeComment({ id: 12, story_id: 1, parent_id: 11, depth: 2, position: 2, time: 120 }),
      makeComment({ id: 20, story_id: 1, parent_id: 1, depth: 0, position: 3, time: 130 }),
      // Optimistic pending replies all have position = 0
      makeComment({
        id: -501,
        story_id: 1,
        parent_id: 10,
        depth: 1,
        position: 0,
        time: 200,
        is_pending: 1,
        outbox_id: 1,
      }),
      makeComment({
        id: -502,
        story_id: 1,
        parent_id: 10,
        depth: 1,
        position: 0,
        time: 200,
        is_pending: 1,
        outbox_id: 2,
      }),
      makeComment({
        id: -503,
        story_id: 1,
        parent_id: 10,
        depth: 1,
        position: 0,
        time: 210,
        is_pending: 1,
        outbox_id: 3,
      }),
    ];

    const flat = buildFlattenedCommentTree(comments, { storyId: 1 });
    // Under parent 10: server child 11 first, then pending sorted (time ASC, id DESC): -501 (t=200), -502 (t=200), -503 (t=210)
    expect(flat.map((n) => n.comment.id)).toEqual([10, 11, 12, -501, -502, -503, 20]);
    expect(flat[0]?.isRoot).toBe(true);
    expect(flat[0]?.descendantCount).toBe(5);
    expect(flat[6]?.isRoot).toBe(true);

    // Collapsing parent 10 hides its 5 descendants while reporting descendantCount = 5
    const collapsed = buildFlattenedCommentTree(comments, {
      storyId: 1,
      collapsedIds: new Set([10]),
    });
    expect(collapsed.map((n) => n.comment.id)).toEqual([10, 20]);
    expect(collapsed[0]?.isCollapsed).toBe(true);
    expect(collapsed[0]?.descendantCount).toBe(5);

    // computeCollapsedIdsForDepth collapses nodes at depth >= 1 that have children
    const depthCollapsed = computeCollapsedIdsForDepth(comments, 1);
    expect(depthCollapsed.has(11)).toBe(true);
    expect(depthCollapsed.has(10)).toBe(false);
    expect(depthCollapsed.has(12)).toBe(false);

    // formatCollapseToggleLabel renders [-] when expanded and [+] + hidden reply count when collapsed
    expect(formatCollapseToggleLabel(false, 5, 'pg')).toEqual({
      symbol: '[-]',
      countText: null,
      accessibilityLabel: 'Collapse comment by pg and 5 replies',
    });
    expect(formatCollapseToggleLabel(true, 5, 'pg')).toEqual({
      symbol: '[+]',
      countText: '5 replies',
      accessibilityLabel: 'Expand comment by pg and 5 replies',
    });
    expect(formatCollapseToggleLabel(true, 1, 'alice')).toEqual({
      symbol: '[+]',
      countText: '1 reply',
      accessibilityLabel: 'Expand comment by alice and 1 reply',
    });
    expect(formatCollapseToggleLabel(true, 0, 'bob')).toEqual({
      symbol: '[+]',
      countText: null,
      accessibilityLabel: 'Expand comment by bob',
    });
  });

  it('buildOfflineReaderHtml injects strict CSP meta, active theme colors, typography CSS, and 68ch measure', () => {
    const theme = resolveThemeTokens('sepia', 'indigo');
    const typography = computeTypographyMetrics(1.25, 'serif', 'relaxed');

    const readerHtml = buildOfflineReaderHtml('<article><h1>Title</h1><p>Body</p></article>', {
      theme,
      typography,
      isRawMode: false,
    });
    expect(readerHtml).toContain(READER_CSP_META);
    expect(readerHtml).toContain(`background-color: ${theme.canvas}`);
    expect(readerHtml).toContain(`color: ${theme.textPrimary}`);
    expect(readerHtml).toContain(`color: ${theme.accent}`);
    expect(readerHtml).toContain(`font-size: ${typography.sizes.readerBody}px`);
    expect(readerHtml).toContain(`line-height: ${typography.lineHeightMultiplier}`);
    expect(readerHtml).toContain('max-width: 68ch');

    const rawHtml = buildOfflineReaderHtml(
      '<html><head><title>Raw</title></head><body><p>Raw content</p></body></html>',
      { theme, typography, isRawMode: true }
    );
    expect(rawHtml).toContain(READER_CSP_META);
    expect(rawHtml).toContain('max-width:68ch');
    expect(rawHtml).toContain('Raw content');
  });

  it('resolveArticleViewMode uses live WebView when online with an HTTP(S) URL and offline Reader/Raw HTML when offline', () => {
    expect(
      resolveArticleViewMode({ isEffectivelyOnline: true, storyUrl: 'https://example.com/post' })
    ).toBe('live');
    expect(
      resolveArticleViewMode({ isEffectivelyOnline: true, storyUrl: 'http://example.com/post' })
    ).toBe('live');
    expect(
      resolveArticleViewMode({ isEffectivelyOnline: false, storyUrl: 'https://example.com/post' })
    ).toBe('offline');
    expect(
      resolveArticleViewMode({ isEffectivelyOnline: true, storyUrl: null })
    ).toBe('offline');
    expect(
      resolveArticleViewMode({ isEffectivelyOnline: true, storyUrl: 'javascript:alert(1)' })
    ).toBe('offline');
  });
});

describe('SettingsStore Persistence & Sanitization (settingsStore.ts)', () => {
  let db: NodeSqliteAdapter;

  beforeEach(async () => {
    db = new NodeSqliteAdapter(':memory:');
    await initDbWithExecutor(db);
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, hydrated: false });
  });

  afterEach(async () => {
    await closeDb();
    setDbExecutor(null);
  });

  it('persists settings across hydrateSettings and sanitizes out-of-range stored values', async () => {
    await useSettingsStore.getState().updateSettings(
      {
        themeId: 'oled',
        typeScale: 1.4,
        flightSyncCount: 500,
        splitRatio: '35/65',
        manualOfflineMode: true,
      },
      db
    );

    // Reset in-memory store and re-hydrate from SQLite
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, hydrated: false });
    const hydrated = await useSettingsStore.getState().hydrateSettings(db);
    expect(hydrated.themeId).toBe('oled');
    expect(hydrated.typeScale).toBe(1.4);
    expect(hydrated.flightSyncCount).toBe(500);
    expect(hydrated.splitRatio).toBe('35/65');
    expect(hydrated.manualOfflineMode).toBe(true);

    // Corrupt stored settings values -> sanitizeSettings clamps/falls back safely
    await metaRepo.setJson(
      SETTINGS_META_KEY,
      { themeId: 'neon', typeScale: 9.9, rollingDepth: 999, autoIncludeFeeds: [] },
      db
    );
    const sanitized = await useSettingsStore.getState().hydrateSettings(db);
    expect(sanitized.themeId).toBe('light');
    expect(sanitized.typeScale).toBe(1.6);
    expect(sanitized.rollingDepth).toBe(100);
    expect(sanitized.autoIncludeFeeds).toEqual(['top']);
  });

  it('opens first-time onboarding modal on initial hydration and persists dismissal across restarts', async () => {
    useSyncStore.setState({ isOnboardingOpen: false });
    await useSyncStore.getState().hydrateSyncState(db);
    expect(useSyncStore.getState().isOnboardingOpen).toBe(true);

    await useSyncStore.getState().dismissOnboarding(db);
    expect(useSyncStore.getState().isOnboardingOpen).toBe(false);
    expect(await metaRepo.get(ONBOARDING_SEEN_META_KEY, db)).toBe('1');

    // Re-hydrate from SQLite to simulate app restart
    useSyncStore.setState({ isOnboardingOpen: false });
    await useSyncStore.getState().hydrateSyncState(db);
    expect(useSyncStore.getState().isOnboardingOpen).toBe(false);
  });

  it('tracks and clears per-story cache progress cleanly in syncStore', () => {
    useSyncStore.setState({ storyCacheProgress: {} });
    const store = useSyncStore.getState();

    store.setStoryCacheProgress(42, 0.01);
    expect(useSyncStore.getState().storyCacheProgress[42]).toBe(0.05);

    store.setStoryCacheProgress(42, 0.678);
    expect(useSyncStore.getState().storyCacheProgress[42]).toBe(0.68);

    store.setStoryCacheProgress(42, 1.5);
    expect(useSyncStore.getState().storyCacheProgress[42]).toBe(1);

    store.clearStoryCacheProgress(42);
    expect(useSyncStore.getState().storyCacheProgress[42]).toBeUndefined();
  });

  it('computes accurate pie chart wedge angles across [0, 1]', () => {
    expect(computePieAngles(0)).toEqual({ clamped: 0, rightDeg: 0, leftDeg: 0, showLeft: false });
    expect(computePieAngles(0.25)).toEqual({ clamped: 0.25, rightDeg: 90, leftDeg: 0, showLeft: false });
    expect(computePieAngles(0.5)).toEqual({ clamped: 0.5, rightDeg: 180, leftDeg: 0, showLeft: false });
    expect(computePieAngles(0.75)).toEqual({ clamped: 0.75, rightDeg: 180, leftDeg: 90, showLeft: true });
    expect(computePieAngles(1)).toEqual({ clamped: 1, rightDeg: 180, leftDeg: 180, showLeft: true });
    expect(computePieAngles(-0.5).clamped).toBe(0);
    expect(computePieAngles(2.5).clamped).toBe(1);
    expect(computePieAngles(Number.NaN).clamped).toBe(0);
  });
});
