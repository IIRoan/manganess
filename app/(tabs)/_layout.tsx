import { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  StyleSheet,
  Dimensions,
  useColorScheme,
  StatusBar,
  Platform,
} from 'react-native';
import { Tabs, usePathname, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useAtomInstance } from '@zedux/react';
import { settingsAtom } from '@/atoms/settingsAtom';
import { useTheme } from '@/hooks/useTheme';
import { Colors, ColorScheme } from '@/constants/Colors';
import OnboardingScreen from '../onboarding';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { imageCache } from '@/services/CacheImages';
import { isRootStackRoute } from '@/constants/navigation';

export default function TabLayout() {
  const { theme } = useTheme();
  const systemColorScheme = useColorScheme() as ColorScheme;
  const colorScheme =
    theme === 'system' ? systemColorScheme : (theme as ColorScheme);
  const colors = Colors[colorScheme];

  const insets = useSafeAreaInsets();

  const { width } = Dimensions.get('window');
  // Read once per mount: finishing onboarding remounts the tabs. The root
  // layout only renders this screen after the settings are loaded.
  const settings = useAtomInstance(settingsAtom);
  const [{ enableDebugTab, onboardingCompleted }] = useState(() =>
    settings.getState()
  );
  const TAB_BAR_WIDTH = width * 0.9;
  const visibleTabCount = enableDebugTab ? 5 : 4;
  const TAB_WIDTH = TAB_BAR_WIDTH / visibleTabCount;

  const pathname = usePathname();
  const lastTabPathRef = useRef(pathname);
  if (!isRootStackRoute(pathname)) {
    lastTabPathRef.current = pathname;
  }
  const tabPathname = isRootStackRoute(pathname)
    ? lastTabPathRef.current
    : pathname;

  useEffect(() => {
    imageCache.initializeCache();
  }, []);

  // Ensure status bar is always visible on non-chapter pages
  const isChapterPage = pathname.includes('/chapter/');

  useFocusEffect(
    useCallback(() => {
      if (!isChapterPage) {
        StatusBar.setHidden(false);
        if (Platform.OS === 'android') {
          StatusBar.setTranslucent(true);
          StatusBar.setBackgroundColor('transparent');
        }
      }
    }, [isChapterPage])
  );

  useEffect(() => {
    if (!isChapterPage) {
      StatusBar.setHidden(false);
      if (Platform.OS === 'android') {
        StatusBar.setTranslucent(true);
        StatusBar.setBackgroundColor('transparent');
      }
    }
  }, [isChapterPage]);

  const shouldShowTabBar = () => {
    const allowedPaths = [
      '/',
      '/mangasearch',
      '/settings',
      '/bookmarks',
      '/genres',
    ];
    if (enableDebugTab) {
      allowedPaths.push('/Debug');
    }
    return allowedPaths.includes(tabPathname);
  };

  if (!onboardingCompleted) {
    return <OnboardingScreen />;
  }

  const tabBarBottomPosition = insets.bottom + 15;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <Tabs
        screenOptions={({ route }) => ({
          tabBarIcon: ({ focused, color, size }) => {
            let iconName: keyof typeof Ionicons.glyphMap;

            switch (route.name) {
              case 'index':
                iconName = focused ? 'home' : 'home-outline';
                break;
              case 'mangasearch':
                iconName = focused ? 'search' : 'search-outline';
                break;
              case 'bookmarks':
                iconName = focused ? 'bookmark' : 'bookmark-outline';
                break;
              case 'settings':
                iconName = focused ? 'settings' : 'settings-outline';
                break;
              case 'Debug':
                iconName = focused ? 'bug' : 'bug-outline';
                break;
              default:
                iconName = 'help-outline';
            }

            return (
              <View style={styles.iconContainer}>
                <Ionicons name={iconName} size={size} color={color} />
                {focused && (
                  <View
                    style={[
                      styles.activeIndicator,
                      { backgroundColor: colors.primary },
                    ]}
                  />
                )}
              </View>
            );
          },
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.tabIconDefault,
          tabBarStyle: {
            position: 'absolute',
            bottom: tabBarBottomPosition,
            marginHorizontal: (width - TAB_BAR_WIDTH) / 2,
            backgroundColor: colors.card,
            borderRadius: 35,
            height: 60,
            width: TAB_BAR_WIDTH,
            paddingBottom: 5,
            paddingTop: 5,
            display: shouldShowTabBar() ? 'flex' : 'none',
            elevation: 4,
          },
          tabBarItemStyle: {
            height: 50,
            width: TAB_WIDTH,
          },
          // The bar has a fixed height that larger labels do not fit in.
          tabBarAllowFontScaling: false,
          tabBarLabelStyle: {
            fontWeight: '600',
            fontSize: 11,
            marginTop: 4,
          },
          headerStyle: {
            backgroundColor: colors.card,
          },
          headerTintColor: colors.text,
          headerShown: false,
        })}
        backBehavior="history"
      >
        <Tabs.Screen name="index" options={{ title: 'Home' }} />
        <Tabs.Screen name="mangasearch" options={{ title: 'Search' }} />
        <Tabs.Screen name="bookmarks" options={{ title: 'Saved' }} />
        <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
        <Tabs.Screen
          name="Debug"
          options={
            {
              title: 'Debug',
              href: enableDebugTab ? undefined : null,
            } as any
          }
        />
        <Tabs.Screen name="genres" options={{ href: null }} />
      </Tabs>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  iconContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    height: '100%',
  },
  activeIndicator: {
    position: 'absolute',
    bottom: -5,
    width: 4,
    height: 4,
    borderRadius: 2,
  },
});
