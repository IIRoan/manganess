import React from 'react';
import { Text, StyleSheet, Animated } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useOffline } from '@/hooks/useOffline';
import { useTheme } from '@/hooks/useTheme';
import { Colors } from '@/constants/Colors';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePathname } from 'expo-router';

export const OfflineIndicator: React.FC = () => {
  const { showOfflineIndicator, isOffline } = useOffline();
  const { actualTheme } = useTheme();
  const colors = Colors[actualTheme];
  const textColor = isOffline ? colors.background : colors.onPrimary;
  const insets = useSafeAreaInsets();
  const opacity = React.useRef(new Animated.Value(0)).current;
  const pathname = usePathname();
  const hideOnChapterRoute = React.useMemo(
    () => pathname?.includes('/chapter/'),
    [pathname]
  );

  React.useEffect(() => {
    if (hideOnChapterRoute) {
      opacity.setValue(0);
      return;
    }

    if (showOfflineIndicator) {
      Animated.timing(opacity, {
        toValue: 1,
        duration: 300,
        useNativeDriver: true,
      }).start();
    } else {
      Animated.timing(opacity, {
        toValue: 0,
        duration: 300,
        useNativeDriver: true,
      }).start();
    }
  }, [showOfflineIndicator, opacity, hideOnChapterRoute]);

  if (hideOnChapterRoute) {
    return null;
  }

  if (!showOfflineIndicator && !isOffline) {
    return null;
  }

  return (
    <Animated.View
      style={[
        styles.container,
        {
          backgroundColor: isOffline ? colors.text : colors.primary,
          // Above the tab bar, where it covers no title or button.
          bottom: insets.bottom + 90,
          opacity,
        },
      ]}
      pointerEvents="none"
    >
      <Ionicons
        name={isOffline ? 'cloud-offline-outline' : 'cloud-done-outline'}
        size={16}
        color={textColor}
        style={styles.icon}
      />
      <Text style={[styles.text, { color: textColor }]}>
        {isOffline ? 'Offline Mode' : 'Back Online'}
      </Text>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    zIndex: 1000,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
  },
  icon: {
    marginRight: 6,
  },
  text: {
    fontSize: 14,
    fontWeight: '600',
  },
});
