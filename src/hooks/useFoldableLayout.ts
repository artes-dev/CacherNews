import { useHinge } from 'expo-hinge';
import { useWindowDimensions } from 'react-native';
import { useSettingsStore, type SplitRatio } from '@/store/settingsStore';

export type FoldableMode = 'compact' | 'expanded';

export interface FoldableHingeInfo {
  status: string;
  angle?: number;
}

export interface ComputeFoldableLayoutInput {
  width: number;
  height: number;
  dualPaneEnabled: boolean;
  splitRatio: SplitRatio;
  sideBySideEnabled: boolean;
  hinge?: FoldableHingeInfo | null;
}

export interface FoldableLayoutResult {
  mode: FoldableMode;
  width: number;
  height: number;
  isLandscape: boolean;
  isDualPane: boolean;
  canSideBySide: boolean;
  isSideBySide: boolean;
  hasActiveHinge: boolean;
  hingeGutterDp: number;
  masterWidth: number;
  detailWidth: number;
  ratioFraction: number;
}

export function splitRatioToFraction(splitRatio: SplitRatio): number {
  switch (splitRatio) {
    case '35/65':
      return 0.35;
    case '45/55':
      return 0.45;
    case '40/60':
    default:
      return 0.4;
  }
}

export function computeFoldableLayout(input: ComputeFoldableLayoutInput): FoldableLayoutResult {
  const width = Math.max(0, Math.round(input.width));
  const height = Math.max(0, Math.round(input.height));
  const isLandscape = width > height;
  const ratioFraction = splitRatioToFraction(input.splitRatio);
  const hasActiveHinge = Boolean(input.hinge && input.hinge.status !== 'unknown');

  if (width < 600) {
    return {
      mode: 'compact',
      width,
      height,
      isLandscape,
      isDualPane: false,
      canSideBySide: false,
      isSideBySide: false,
      hasActiveHinge,
      hingeGutterDp: 0,
      masterWidth: width,
      detailWidth: width,
      ratioFraction,
    };
  }

  const canSideBySide = width >= 840 && input.sideBySideEnabled;

  if (!input.dualPaneEnabled) {
    return {
      mode: 'expanded',
      width,
      height,
      isLandscape,
      isDualPane: false,
      canSideBySide,
      isSideBySide: canSideBySide,
      hasActiveHinge,
      hingeGutterDp: 0,
      masterWidth: width,
      detailWidth: width,
      ratioFraction,
    };
  }

  if (hasActiveHinge) {
    // Center-hinge safety: place a 24dp gutter centered on the 50% physical crease
    // so neither the master pane nor the detail pane ever crosses width / 2.
    const hingeGutterDp = 24;
    const halfBoundary = Math.floor(width / 2 - hingeGutterDp / 2);
    const masterWidth = Math.max(0, halfBoundary);
    const detailWidth = Math.max(0, width - masterWidth - hingeGutterDp);

    return {
      mode: 'expanded',
      width,
      height,
      isLandscape,
      isDualPane: true,
      canSideBySide,
      isSideBySide: canSideBySide,
      hasActiveHinge: true,
      hingeGutterDp,
      masterWidth,
      detailWidth,
      ratioFraction,
    };
  }

  const hingeGutterDp = 16;
  const masterWidth = Math.max(0, Math.round(width * ratioFraction));
  const detailWidth = Math.max(0, width - masterWidth - hingeGutterDp);

  return {
    mode: 'expanded',
    width,
    height,
    isLandscape,
    isDualPane: true,
    canSideBySide,
    isSideBySide: canSideBySide,
    hasActiveHinge: false,
    hingeGutterDp,
    masterWidth,
    detailWidth,
    ratioFraction,
  };
}

export function useFoldableLayout(): FoldableLayoutResult {
  const { width, height } = useWindowDimensions();
  const dualPaneEnabled = useSettingsStore((s) => s.settings.dualPaneEnabled);
  const splitRatio = useSettingsStore((s) => s.settings.splitRatio);
  const sideBySideEnabled = useSettingsStore((s) => s.settings.sideBySideEnabled);

  let hinge: FoldableHingeInfo | null = null;
  try {
    hinge = useHinge();
  } catch {
    hinge = null;
  }

  return computeFoldableLayout({
    width,
    height,
    dualPaneEnabled,
    splitRatio,
    sideBySideEnabled,
    hinge,
  });
}
