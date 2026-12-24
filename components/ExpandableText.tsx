import React, { useState, useCallback, useEffect, useRef } from 'react';
import { Ionicons } from '@expo/vector-icons';
import {
  Text,
  View,
  TouchableOpacity,
  StyleSheet,
  type NativeSyntheticEvent,
  type TextLayoutEventData,
  type TextStyle,
} from 'react-native';
import { Colors } from '@/constants/Colors';
import { useTheme } from '@/hooks/useTheme';

interface ExpandableTextProps {
  text: string;
  initialLines?: number;
  style?: TextStyle;
  expandedStyle?: TextStyle;
}

const ExpandableText: React.FC<ExpandableTextProps> = ({
  text,
  initialLines = 3,
  style,
  expandedStyle,
}) => {
  const { actualTheme } = useTheme();
  const colors = Colors[actualTheme];
  const [isExpanded, setIsExpanded] = useState(false);
  const [isTruncated, setIsTruncated] = useState(false);
  const textRef = useRef(text);

  useEffect(() => {
    if (textRef.current === text) {
      return;
    }
    textRef.current = text;
    setIsExpanded(false);
    setIsTruncated(false);
  }, [text]);

  const onFullTextLayout = useCallback(
    (e: NativeSyntheticEvent<TextLayoutEventData>) => {
      const lineCount = e.nativeEvent.lines.length;
      setIsTruncated((prev) => prev || lineCount > initialLines);
    },
    [initialLines]
  );

  const toggleExpand = useCallback(() => {
    if (!isTruncated) return;
    setIsExpanded((prev) => !prev);
  }, [isTruncated]);

  return (
    <TouchableOpacity
      onPress={toggleExpand}
      testID="expandable-text"
      activeOpacity={0.7}
      style={styles.container}
      disabled={!isTruncated}
      // Without it the hidden copy below is read out as well.
      accessibilityLabel={text}
      accessibilityRole={isTruncated ? 'button' : 'text'}
      accessibilityState={isTruncated ? { expanded: isExpanded } : undefined}
    >
      {/* Hidden text to measure full height without affecting layout */}
      <Text
        style={[styles.text, style, styles.hiddenText]}
        onTextLayout={onFullTextLayout}
        pointerEvents="none"
      >
        {text}
      </Text>

      {/* Visible text */}
      <Text
        numberOfLines={isExpanded ? undefined : initialLines}
        style={[styles.text, style, isExpanded && expandedStyle]}
      >
        {text}
      </Text>
      {isTruncated && (
        <View style={styles.toggle}>
          <Text style={[styles.toggleText, { color: colors.primary }]}>
            {isExpanded ? 'Show less' : 'Show more'}
          </Text>
          <Ionicons
            name={isExpanded ? 'chevron-up' : 'chevron-down'}
            size={16}
            color={colors.primary}
          />
        </View>
      )}
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  container: {
    overflow: 'hidden',
  },
  text: {
    fontSize: 16,
    lineHeight: 24,
  },
  hiddenText: {
    position: 'absolute',
    opacity: 0,
    left: 0,
    right: 0,
    top: 0,
    zIndex: -1,
  },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingTop: 8,
  },
  toggleText: {
    fontSize: 14,
    fontWeight: '600',
  },
});

export default React.memo(ExpandableText);
