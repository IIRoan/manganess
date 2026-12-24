import type React from 'react';
import type { Colors } from '@/constants/Colors';
import { Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

interface LastReadChapterBarProps {
  lastReadChapter: string | null;
  onPress: () => void;
  colors: typeof Colors.light;
}

const LastReadChapterBar: React.FC<LastReadChapterBarProps> = ({
  lastReadChapter,
  onPress,
  colors,
}) => {
  const isStartReading = !lastReadChapter || lastReadChapter === 'Not started';

  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.container, { backgroundColor: colors.primary }]}
      activeOpacity={0.8}
      accessibilityRole="button"
      testID="last-read-chapter-bar"
    >
      <Ionicons name="play" size={18} color={colors.onPrimary} />
      <Text style={[styles.text, { color: colors.onPrimary }]}>
        {isStartReading ? 'Start reading' : `Continue from ${lastReadChapter}`}
      </Text>
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 48,
    marginTop: 16,
    paddingHorizontal: 16,
    borderRadius: 12,
  },
  text: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: '600',
  },
});

export default LastReadChapterBar;
