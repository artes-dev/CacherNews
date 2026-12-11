import * as WebBrowser from 'expo-web-browser';
import React, { useMemo } from 'react';
import { Alert, Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { storiesRepo } from '@/db/repositories';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { useTheme } from '@/hooks/useTheme';
import { useTypography } from '@/hooks/useTypography';
import { parseCommentHtml, type InlineNode } from '@/utils/htmlParser';

export interface CommentHtmlProps {
  html: string | null | undefined;
  dimmed?: boolean;
  onOpenCachedStory?: (storyId: number) => void;
  onOpenCachedArticle?: (storyId: number) => void;
}

// Android Text `selectable` inside recycled FlashList cells triggers native focus/scroll jumps.
const ALLOW_NATIVE_SELECTABLE = Platform.OS === 'ios';

export const CommentHtml = React.memo(function CommentHtml({
  html,
  dimmed = false,
  onOpenCachedStory,
  onOpenCachedArticle,
}: CommentHtmlProps) {
  const theme = useTheme();
  const type = useTypography();
  const { isEffectivelyOnline } = useNetworkStatus();

  const blocks = useMemo(() => parseCommentHtml(html), [html]);

  const handleLinkPress = async (href: string) => {
    try {
      const matched = await storiesRepo.findStoryByUrl(href);
      if (matched) {
        if (matched.article_status === 'cached' && onOpenCachedArticle) {
          onOpenCachedArticle(matched.id);
          return;
        }
        if (onOpenCachedStory) {
          onOpenCachedStory(matched.id);
          return;
        }
      }
    } catch {
      // Fall through to online/offline check
    }

    if (isEffectivelyOnline) {
      try {
        await WebBrowser.openBrowserAsync(href);
      } catch {
        await Linking.openURL(href).catch(() => {
          Alert.alert('Unable to Open Link', href);
        });
      }
      return;
    }

    Alert.alert(
      'Offline Link',
      `This link is not cached for offline viewing:\n${href}`,
      [{ text: 'OK' }]
    );
  };

  const renderInlines = (nodes: InlineNode[], keyPrefix: string): React.ReactNode[] =>
    nodes.map((node, index) => {
      const key = `${keyPrefix}-${index}`;
      if (node.type === 'text') {
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
      }
      if (node.type === 'italic') {
        return (
          <Text key={key} style={styles.italic}>
            {renderInlines(node.children, key)}
          </Text>
        );
      }
      if (node.type === 'code') {
        return (
          <Text
            key={key}
            style={{
              fontFamily: type.nativeMonoFontFamily,
              fontSize: type.sizes.code,
              backgroundColor: theme.codeBackground,
              color: theme.textPrimary,
            }}
          >
            {` ${node.text} `}
          </Text>
        );
      }
      return (
        <Text
          key={key}
          onPress={() => {
            void handleLinkPress(node.href);
          }}
          style={{
            color: theme.accent,
            textDecorationLine: 'underline',
          }}
        >
          {node.label}
        </Text>
      );
    });

  if (blocks.length === 0) return null;

  const textColor = dimmed ? theme.textMuted : theme.textPrimary;

  return (
    <View style={styles.container}>
      {blocks.map((block, idx) => {
        if (block.type === 'paragraph') {
          return (
            <Text
              key={`p-${idx}`}
              selectable={ALLOW_NATIVE_SELECTABLE}
              style={{
                color: textColor,
                fontSize: type.sizes.body,
                lineHeight: type.lineHeights.body,
                marginBottom: idx < blocks.length - 1 ? 8 : 0,
              }}
            >
              {renderInlines(block.inlines, `p-${idx}`)}
            </Text>
          );
        }

        if (block.type === 'quote') {
          return (
            <View
              key={`q-${idx}`}
              style={[
                styles.quoteBlock,
                {
                  borderLeftColor: theme.quoteBorder,
                  backgroundColor: theme.surfaceSecondary,
                  marginBottom: idx < blocks.length - 1 ? 8 : 0,
                },
              ]}
            >
              <Text
                selectable={ALLOW_NATIVE_SELECTABLE}
                style={{
                  color: theme.textSecondary,
                  fontSize: type.sizes.body,
                  lineHeight: type.lineHeights.body,
                  fontStyle: 'italic',
                }}
              >
                {renderInlines(block.inlines, `q-${idx}`)}
              </Text>
            </View>
          );
        }

        return (
          <ScrollView
            key={`c-${idx}`}
            horizontal
            showsHorizontalScrollIndicator
            style={[
              styles.codeBlock,
              {
                backgroundColor: theme.codeBackground,
                borderColor: theme.border,
                marginBottom: idx < blocks.length - 1 ? 8 : 0,
              },
            ]}
          >
            <Text
              selectable={ALLOW_NATIVE_SELECTABLE}
              style={{
                color: theme.textPrimary,
                fontFamily: type.nativeMonoFontFamily,
                fontSize: type.sizes.code,
                lineHeight: type.lineHeights.code,
              }}
            >
              {block.code}
            </Text>
          </ScrollView>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  italic: {
    fontStyle: 'italic',
  },
  quoteBlock: {
    borderLeftWidth: 3,
    paddingLeft: 10,
    paddingRight: 8,
    paddingVertical: 5,
    borderRadius: 4,
  },
  codeBlock: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    padding: 10,
  },
});
