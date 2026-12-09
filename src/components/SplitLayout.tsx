import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useFoldableLayout, type FoldableLayoutResult } from '@/hooks/useFoldableLayout';
import { useTheme } from '@/hooks/useTheme';

export interface SplitLayoutProps {
  master: React.ReactNode;
  detail: React.ReactNode;
  secondaryDetail?: React.ReactNode;
  showDetailInCompact?: boolean;
  masterCollapsed?: boolean;
  onLayoutChange?: (layout: FoldableLayoutResult) => void;
}

export function SplitLayout({
  master,
  detail,
  secondaryDetail,
  showDetailInCompact = false,
  masterCollapsed = false,
}: SplitLayoutProps) {
  const theme = useTheme();
  const layout = useFoldableLayout();

  if (!layout.isDualPane) {
    return (
      <View style={[styles.singlePane, { backgroundColor: theme.canvas }]}>
        {showDetailInCompact ? detail : master}
      </View>
    );
  }

  return (
    <View style={[styles.dualPaneRow, { backgroundColor: theme.canvas }]}>
      <View
        pointerEvents={masterCollapsed ? 'none' : 'auto'}
        importantForAccessibility={masterCollapsed ? 'no-hide-descendants' : 'auto'}
        style={[
          styles.masterPane,
          {
            width: layout.masterWidth,
            backgroundColor: theme.surface,
          },
          masterCollapsed ? styles.collapsedMaster : null,
        ]}
      >
        {master}
      </View>

      {!masterCollapsed && (
        <View
          style={[
            styles.gutter,
            {
              width: layout.hingeGutterDp,
              backgroundColor: layout.hasActiveHinge ? theme.canvas : theme.border,
            },
          ]}
        >
          {layout.hasActiveHinge && (
            <View style={[styles.hingeCreaseLine, { backgroundColor: theme.border }]} />
          )}
        </View>
      )}

      <View
        style={[
          styles.detailPane,
          {
            width: masterCollapsed ? layout.width : layout.detailWidth,
            backgroundColor: theme.canvas,
          },
        ]}
      >
        {layout.isSideBySide && secondaryDetail ? (
          <View style={styles.sideBySideRow}>
            <View style={[styles.sideBySideCol, { borderRightColor: theme.border, borderRightWidth: StyleSheet.hairlineWidth }]}>
              {detail}
            </View>
            <View style={styles.sideBySideCol}>{secondaryDetail}</View>
          </View>
        ) : (
          detail
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  singlePane: {
    flex: 1,
  },
  dualPaneRow: {
    flex: 1,
    flexDirection: 'row',
  },
  masterPane: {
    height: '100%',
  },
  collapsedMaster: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    opacity: 0,
    zIndex: -1,
  },
  gutter: {
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hingeCreaseLine: {
    width: 1,
    height: '100%',
    opacity: 0.7,
  },
  detailPane: {
    flex: 1,
    height: '100%',
  },
  sideBySideRow: {
    flex: 1,
    flexDirection: 'row',
  },
  sideBySideCol: {
    flex: 1,
    height: '100%',
  },
});
