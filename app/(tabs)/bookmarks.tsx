import React, {
  useCallback,
  useState,
  useEffect,
  useRef,
  useMemo,
} from 'react';
import {
  BackHandler,
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
  TextInput,
  Platform,
  Dimensions,
  ListRenderItemInfo,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useRouter } from 'expo-router';
import { useTheme } from '@/hooks/useTheme';
import { Colors } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import MangaCard from '@/components/MangaCard';
import StateMessage from '@/components/StateMessage';
import AlertComponent from '@/components/Alert';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useOffline } from '@/hooks/useOffline';
import { resolveLastReadChapter } from '@/services/bookmarkService';
import { chapterStorageService } from '@/services/chapterStorageService';
import { useBookmarks } from '@/hooks/useBookmarks';
import { useLibraryRefresh } from '@/hooks/useLibraryRefresh';
import { BookmarkItem, BookmarkStatus } from '@/types';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  Easing,
  runOnJS,
  useAnimatedReaction,
  FadeInDown,
  interpolate,
  type SharedValue,
} from 'react-native-reanimated';
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
} from 'react-native-gesture-handler';
import { imageCache } from '@/services/CacheImages';
import { getDefaultLayout, setDefaultLayout } from '@/services/settingsService';
import { checkMangaAvailability } from '@/services/mangaFireService';
import { navigateToMangaDetails } from '@/utils/mangaOpenNavigation';

// Constants
const SECTIONS: BookmarkStatus[] = ['Reading', 'To Read', 'On Hold', 'Read'];
const SORT_OPTIONS = [
  { id: 'title-asc', label: 'Title (A‑Z)', icon: 'text' },
  { id: 'title-desc', label: 'Title (Z‑A)', icon: 'text' },
  { id: 'updated-desc', label: 'Last Read (Recent)', icon: 'time' },
  { id: 'updated-asc', label: 'Last Read (Oldest)', icon: 'time' },
];
const SORT_ROW_HEIGHT = 48;
const { width: SCREEN_WIDTH } = Dimensions.get('window');
// Removed VIEW_MODE_STORAGE_KEY as we use universal settings now

// Types
type ViewMode = 'grid' | 'list';

// Animated Components
const AnimatedView = Animated.createAnimatedComponent(View);

// Helper component for preloading images
const ImagePreloader = ({ urls }: { urls: string[] }) => {
  useEffect(() => {
    urls.forEach((url) => {
      if (url) imageCache.getCachedImagePath(url, 'bookmark');
    });
  }, [urls]);
  return null;
};

const AVAILABILITY_CHECK_TTL_MS = 60 * 60 * 1000; // 1 hour

/** Slides behind the tabs. Selected tab text is unreadable without it. */
function TabHighlight({
  tabs,
  translateX,
  style,
}: {
  tabs: { x: number; width: number }[];
  translateX: SharedValue<number>;
  style: StyleProp<ViewStyle>;
}) {
  // Built out here: React Compiler lifts callbacks out of the worklet, and the
  // UI thread cannot call them there.
  const indexes = tabs.map((_, i) => i);
  const xs = tabs.map((tab) => tab.x);
  const widths = tabs.map((tab) => tab.width);
  const animatedStyle = useAnimatedStyle(() => {
    const progress = -translateX.value / SCREEN_WIDTH;
    return {
      transform: [{ translateX: interpolate(progress, indexes, xs, 'clamp') }],
      width: interpolate(progress, indexes, widths, 'clamp'),
    };
  });
  return (
    <Animated.View testID="tab-highlight" style={[style, animatedStyle]} />
  );
}

export default function BookmarksScreen() {
  // Offline state from Zedux atom
  const { isOffline } = useOffline();

  // Bookmark state from Zedux atom
  const { bookmarks: atomBookmarks, refreshBookmarks } = useBookmarks();

  // When each bookmark was last validated, so we don't hammer the network on every focus
  const checkedAtRef = useRef(new Map<string, number>());

  // State
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [sectionData, setSectionData] = useState<
    Record<BookmarkStatus, BookmarkItem[]>
  >({
    Reading: [],
    'On Hold': [],
    'To Read': [],
    Read: [],
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isViewModeLoading, setIsViewModeLoading] = useState(true);
  const [activeSection, setActiveSection] = useState<BookmarkStatus>('Reading');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortOption, setSortOption] = useState(
    SORT_OPTIONS[0]?.id || 'title-asc'
  );
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [showSortOptions, setShowSortOptions] = useState(false);
  const [tabMeasurements, setTabMeasurements] = useState<
    { x: number; width: number }[]
  >([]);
  const [isSearchExpanded, setIsSearchExpanded] = useState(false);
  const [missingIds, setMissingIds] = useState<ReadonlySet<string>>(new Set());
  const [selectedMissingBookmark, setSelectedMissingBookmark] =
    useState<BookmarkItem | null>(null);
  const [isMissingBookmarkAlertVisible, setIsMissingBookmarkAlertVisible] =
    useState(false);

  // Animation values
  const translateX = useSharedValue(0);
  const sortOptionsHeight = useSharedValue(0);
  const isAnimating = useSharedValue(false);
  const startX = useSharedValue(0);
  const pageIndex = useSharedValue(0);
  const searchExpandProgress = useSharedValue(0);

  // Refs
  const router = useRouter();
  const listRefs = useRef<
    Record<BookmarkStatus, FlatList<BookmarkItem> | null>
  >({
    Reading: null,
    'On Hold': null,
    'To Read': null,
    Read: null,
  });
  const sectionScrollRef = useRef<ScrollView>(null);
  const searchInputRef = useRef<TextInput>(null);

  // Theme
  const { actualTheme } = useTheme();
  const colors = Colors[actualTheme];
  const styles = getStyles(colors);

  // Load view mode preference
  useFocusEffect(
    useCallback(() => {
      const loadViewMode = async () => {
        try {
          const saved = await getDefaultLayout();
          setViewMode(saved);
        } catch (e) {
          console.error('Failed to load view mode:', e);
        } finally {
          setIsViewModeLoading(false);
        }
      };

      loadViewMode();
    }, [])
  );

  // Process bookmarks: filter, sort and group by section
  const processBookmarks = useCallback(
    (items: BookmarkItem[], query: string, sort: string) => {
      const sections: Record<BookmarkStatus, BookmarkItem[]> = {
        Reading: [],
        'On Hold': [],
        'To Read': [],
        Read: [],
      };

      let filtered = items;
      if (query.trim()) {
        const q = query.toLowerCase();
        filtered = items.filter((it) => it.title.toLowerCase().includes(q));
      }

      const sortFn = (arr: BookmarkItem[]) => {
        const a = [...arr];
        switch (sort) {
          case 'title-asc':
            a.sort((x, y) => x.title.localeCompare(y.title));
            break;
          case 'title-desc':
            a.sort((x, y) => y.title.localeCompare(x.title));
            break;
          case 'updated-desc':
            a.sort((x, y) => (y.lastUpdated ?? 0) - (x.lastUpdated ?? 0));
            break;
          case 'updated-asc':
            a.sort((x, y) => (x.lastUpdated ?? 0) - (y.lastUpdated ?? 0));
            break;
        }
        return a;
      };

      filtered.forEach((it) => {
        const status = it.status as BookmarkStatus;
        if (status && sections[status]) {
          sections[status].push(it);
        }
      });

      for (const k in sections) {
        sections[k as BookmarkStatus] = sortFn(sections[k as BookmarkStatus]);
      }

      setSectionData(sections);
    },
    []
  );

  // Fetch bookmarks from atom state, filtering for offline if needed
  const fetchBookmarks = useCallback(async () => {
    try {
      // Refresh from storage to ensure we have latest data
      await refreshBookmarks();
    } catch (e) {
      console.error('Failed to fetch bookmarks:', e);
    } finally {
      setIsLoading(false);
    }
  }, [refreshBookmarks]);

  // Convert atom bookmarks to BookmarkItem format, filtering for offline
  useEffect(() => {
    let isStale = false;
    const convertBookmarks = async () => {
      let items = atomBookmarks;

      // If offline, filter to only manga with downloaded chapters
      if (isOffline) {
        const filtered = await Promise.all(
          items.map(async (d) => {
            try {
              const downloadedChapters =
                await chapterStorageService.getDownloadedChapters(d.id);
              if (downloadedChapters.length === 0) return null;
            } catch {
              return null;
            }
            return d;
          })
        );
        items = filtered.filter((x): x is (typeof items)[number] => x !== null);
      }

      const bookmarkItems: BookmarkItem[] = items.map((d) => {
        const lastRead = resolveLastReadChapter(
          d.lastReadChapter,
          undefined,
          d.readChapters
        );
        return {
          id: d.id,
          title: d.title,
          status: (d.bookmarkStatus as BookmarkStatus) || 'Reading',
          lastReadChapter: lastRead ? `Chapter ${lastRead}` : 'Not started',
          imageUrl: d.bannerImage || '',
          lastUpdated: d.lastUpdated ?? 0,
        };
      });

      if (!isStale) setBookmarks(bookmarkItems);
    };

    convertBookmarks();
    return () => {
      isStale = true;
    };
  }, [atomBookmarks, isOffline]);

  // All covers, not the filtered ones: each lookup scans the cover cache.
  const allImageUrls = useMemo(
    () => bookmarks.map((it) => it.imageUrl).filter(Boolean),
    [bookmarks]
  );

  // Refresh bookmarks when offline status changes
  React.useEffect(() => {
    fetchBookmarks();
  }, [isOffline, fetchBookmarks]);

  // Process bookmarks when data, search or sort changes
  useEffect(() => {
    processBookmarks(bookmarks, searchQuery, sortOption);
  }, [bookmarks, searchQuery, sortOption, processBookmarks]);

  // Refresh bookmarks when screen comes into focus and changes detected
  useFocusEffect(
    useCallback(() => {
      const checkForChanges = async () => {
        const changed = await AsyncStorage.getItem('bookmarkChanged');
        if (changed === 'true') {
          await refreshBookmarks();
          await AsyncStorage.setItem('bookmarkChanged', 'false');
        }
      };

      checkForChanges();
    }, [refreshBookmarks])
  );

  useLibraryRefresh(() => {
    void refreshBookmarks();
  });

  useFocusEffect(
    useCallback(() => {
      let isCancelled = false;

      const validateBookmarks = async () => {
        if (isOffline) {
          return;
        }

        for (const { id } of atomBookmarks) {
          if (isCancelled) {
            return;
          }

          const now = Date.now();
          if (
            now - (checkedAtRef.current.get(id) ?? 0) <
            AVAILABILITY_CHECK_TTL_MS
          ) {
            continue;
          }
          checkedAtRef.current.set(id, now);

          const status = await checkMangaAvailability(id);
          // The site is not answering: don't try the rest of the library too.
          if (status === 'unknown') {
            return;
          }

          setMissingIds((previous) => {
            const isMissing = status === 'missing';
            if (previous.has(id) === isMissing) {
              return previous;
            }
            const next = new Set(previous);
            if (isMissing) {
              next.add(id);
            } else {
              next.delete(id);
            }
            return next;
          });
        }
      };

      validateBookmarks();

      return () => {
        isCancelled = true;
      };
    }, [atomBookmarks, isOffline])
  );

  // Animated styles
  const contentAnim = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const sortOptsAnim = useAnimatedStyle(() => ({
    height: sortOptionsHeight.value,
    overflow: 'hidden',
  }));

  // Handler for measuring tab buttons
  const handleTabLayout = useCallback(
    (index: number, x: number, width: number) => {
      setTabMeasurements((prev) => {
        const newMeasurements = [...prev];
        newMeasurements[index] = { x, width };
        return newMeasurements;
      });
    },
    []
  );

  // Animated style for search expansion
  const searchContainerAnim = useAnimatedStyle(() => ({
    height: interpolate(searchExpandProgress.value, [0, 1], [0, 46]),
    opacity: searchExpandProgress.value,
    marginTop: interpolate(searchExpandProgress.value, [0, 1], [0, 4]),
    marginBottom: interpolate(searchExpandProgress.value, [0, 1], [0, 8]),
  }));

  // Focus search input (must be called from JS thread)
  const focusSearchInput = useCallback(() => {
    searchInputRef.current?.focus();
  }, []);

  // Toggle search expansion
  const toggleSearch = useCallback(() => {
    if (isSearchExpanded) {
      searchExpandProgress.value = withTiming(0, { duration: 250 }, () => {
        runOnJS(setIsSearchExpanded)(false);
      });
      setSearchQuery('');
    } else {
      setIsSearchExpanded(true);
      searchExpandProgress.value = withTiming(1, { duration: 250 }, () => {
        runOnJS(focusSearchInput)();
      });
    }
  }, [isSearchExpanded, searchExpandProgress, focusSearchInput]);

  // Event Handlers
  const handleMissingBookmarkPress = useCallback((item: BookmarkItem) => {
    setSelectedMissingBookmark(item);
    setIsMissingBookmarkAlertVisible(true);
  }, []);

  const handleBookmarkPress = useCallback(
    (item: BookmarkItem) => {
      if (missingIds.has(item.id)) {
        handleMissingBookmarkPress(item);
        return;
      }

      navigateToMangaDetails(
        router,
        {
          id: item.id,
          title: item.title,
          imageUrl: item.imageUrl,
        },
        'bookmarks'
      );
    },
    [missingIds, handleMissingBookmarkPress, router]
  );

  const handleMissingBookmarkSearch = useCallback(() => {
    if (!selectedMissingBookmark) {
      return;
    }

    const query = encodeURIComponent(selectedMissingBookmark.title);
    const replacementId = encodeURIComponent(selectedMissingBookmark.id);
    const replacementTitle = encodeURIComponent(selectedMissingBookmark.title);

    setIsMissingBookmarkAlertVisible(false);
    router.push(
      `/mangasearch?query=${query}&replacementSourceId=${replacementId}&replacementSourceTitle=${replacementTitle}`
    );
  }, [router, selectedMissingBookmark]);

  const handleClearSearch = useCallback(() => {
    setSearchQuery('');
  }, []);

  const toggleSortOptions = useCallback(() => {
    if (showSortOptions) {
      sortOptionsHeight.value = withTiming(0, { duration: 200 }, () =>
        runOnJS(setShowSortOptions)(false)
      );
    } else {
      setShowSortOptions(true);
      const height = SORT_OPTIONS.length * SORT_ROW_HEIGHT + 10;
      sortOptionsHeight.value = withTiming(height, { duration: 200 });
    }
  }, [showSortOptions, sortOptionsHeight]);

  const selectSort = useCallback(
    (opt: string) => {
      setSortOption(opt);
      sortOptionsHeight.value = withTiming(0, { duration: 200 }, () =>
        runOnJS(setShowSortOptions)(false)
      );
    },
    [sortOptionsHeight]
  );

  // Android Back closes the open menu or search before it leaves the tab.
  useFocusEffect(
    useCallback(() => {
      if (!showSortOptions && !isSearchExpanded) return;
      const backHandler = BackHandler.addEventListener(
        'hardwareBackPress',
        () => {
          if (showSortOptions) toggleSortOptions();
          else toggleSearch();
          return true;
        }
      );
      return () => backHandler.remove();
    }, [showSortOptions, isSearchExpanded, toggleSortOptions, toggleSearch])
  );

  const toggleView = useCallback(async () => {
    const newMode: ViewMode = viewMode === 'grid' ? 'list' : 'grid';
    setViewMode(newMode);
    try {
      await setDefaultLayout(newMode);
    } catch (e) {
      console.error('Failed to save view mode:', e);
    }
  }, [viewMode]);

  const updateAfterIndexChange = useCallback((index: number) => {
    const section = SECTIONS[index] as BookmarkStatus;
    setActiveSection(section);
    if (sectionScrollRef.current) {
      const visibleTabs = Math.min(SECTIONS.length, 4);
      const tabWidth = SCREEN_WIDTH / visibleTabs;
      const scrollX = Math.max(
        0,
        index * tabWidth - tabWidth * (visibleTabs / 2 - 0.5)
      );
      sectionScrollRef.current.scrollTo({ x: scrollX, animated: true });
    }
    const ref = listRefs.current[section];
    ref?.scrollToOffset({ offset: 0, animated: false });
  }, []);

  useAnimatedReaction(
    () =>
      Math.max(
        0,
        Math.min(
          SECTIONS.length - 1,
          Math.round(-translateX.value / SCREEN_WIDTH)
        )
      ),
    (idx, previousIdx) => {
      // Not on every frame of a pan: this scrolls the section to its top.
      if (idx !== previousIdx) {
        runOnJS(updateAfterIndexChange)(idx);
      }
    }
  );

  const goToIndex = useCallback(
    (index: number) => {
      if (index < 0 || index >= SECTIONS.length) return;
      if (isAnimating.value) return;
      isAnimating.value = true;
      translateX.value = withTiming(
        -index * SCREEN_WIDTH,
        { duration: 250, easing: Easing.out(Easing.cubic) },
        () => {
          pageIndex.value = index;
          isAnimating.value = false;
        }
      );
    },
    [isAnimating, pageIndex, translateX]
  );

  const changeSection = useCallback(
    (section: BookmarkStatus) => {
      const idx = SECTIONS.indexOf(section);
      if (idx === -1) return;
      goToIndex(idx);
    },
    [goToIndex]
  );

  // Pan gesture for swipe between sections
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-10, 10])
        .failOffsetY([-10, 10])
        .onBegin(() => {
          startX.value = translateX.value;
        })
        .onUpdate((e) => {
          if (isAnimating.value) return;
          const min = -(SECTIONS.length - 1) * SCREEN_WIDTH;
          const max = 0;
          const next = startX.value + e.translationX;
          translateX.value = Math.max(min, Math.min(max, next));
        })
        .onEnd((e) => {
          if (isAnimating.value) return;
          const progress = -translateX.value / SCREEN_WIDTH;
          let target = Math.round(progress);
          if (Math.abs(e.velocityX) > 600) {
            target =
              e.velocityX < 0 ? Math.ceil(progress) : Math.floor(progress);
          }
          target = Math.max(0, Math.min(SECTIONS.length - 1, target));
          isAnimating.value = true;
          translateX.value = withTiming(
            -target * SCREEN_WIDTH,
            { duration: 250, easing: Easing.out(Easing.cubic) },
            () => {
              pageIndex.value = target;
              isAnimating.value = false;
            }
          );
        }),
    [isAnimating, pageIndex, startX, translateX]
  );

  // Render bookmark item (grid or list view)
  const renderBookmarkItem = useCallback(
    (info: ListRenderItemInfo<BookmarkItem>) => {
      const item = info.item;
      const isMissing = missingIds.has(item.id);
      // Only the first screenful cascades in. A delay per index would leave
      // rows further down blank for seconds.
      const entering = FadeInDown.delay(
        Math.min(info.index, 10) * 30
      ).springify();

      if (viewMode === 'grid') {
        return (
          <Animated.View entering={entering} style={styles.bookmarkCardWrapper}>
            <View style={styles.bookmarkCardContent}>
              <MangaCard
                title={item.title}
                imageUrl={item.imageUrl}
                onPress={() => handleBookmarkPress(item)}
                lastReadChapter={item.lastReadChapter}
                context="bookmark"
                mangaId={item.id}
                onBookmarkChange={fetchBookmarks}
              />
              {isMissing ? (
                <View
                  pointerEvents="none"
                  style={styles.missingOverlay}
                  testID={`missing-bookmark-overlay-${item.id}`}
                >
                  <Ionicons name="warning-outline" size={22} color="#FFFFFF" />
                  <Text style={styles.missingOverlayTitle}>
                    Listing missing
                  </Text>
                  <Text style={styles.missingOverlaySubtitle}>
                    Tap to search and replace
                  </Text>
                </View>
              ) : null}
            </View>
          </Animated.View>
        );
      }

      return (
        <Animated.View entering={entering}>
          <TouchableOpacity
            style={styles.listItem}
            onPress={() => handleBookmarkPress(item)}
            activeOpacity={0.7}
          >
            <View style={styles.listItemImageContainer}>
              <MangaCard
                title={item.title}
                imageUrl={item.imageUrl}
                onPress={() => handleBookmarkPress(item)}
                lastReadChapter={null}
                style={styles.listItemImage}
                context="bookmark"
                mangaId={item.id}
                onBookmarkChange={fetchBookmarks}
              />
            </View>
            <View style={styles.listItemContent}>
              <Text style={styles.listItemTitle} numberOfLines={2}>
                {item.title}
              </Text>
              <Text style={styles.listItemChapter}>{item.lastReadChapter}</Text>
            </View>
            <Ionicons
              name="chevron-forward"
              size={24}
              color={colors.tabIconDefault}
            />
            {isMissing ? (
              <View
                pointerEvents="none"
                style={styles.missingOverlay}
                testID={`missing-bookmark-overlay-${item.id}`}
              >
                <Ionicons name="warning-outline" size={22} color="#FFFFFF" />
                <Text style={styles.missingOverlayTitle}>Listing missing</Text>
                <Text style={styles.missingOverlaySubtitle}>
                  Tap to search and replace
                </Text>
              </View>
            ) : null}
          </TouchableOpacity>
        </Animated.View>
      );
    },
    [
      missingIds,
      viewMode,
      handleBookmarkPress,
      styles,
      colors.tabIconDefault,
      fetchBookmarks,
    ]
  );

  // Render section button
  const renderSectionButton = useCallback(
    (title: BookmarkStatus, index: number) => {
      let icon: keyof typeof Ionicons.glyphMap = 'book';
      switch (title) {
        case 'To Read':
          icon = 'book-outline';
          break;
        case 'Reading':
          icon = 'book';
          break;
        case 'On Hold':
          icon = 'pause-circle-outline';
          break;
        case 'Read':
          icon = 'checkmark-circle-outline';
          break;
      }

      const count = sectionData[title]?.length ?? 0;
      const isActive = title === activeSection;

      return (
        <TouchableOpacity
          key={title}
          style={styles.sectionButton}
          onPress={() => changeSection(title)}
          activeOpacity={0.7}
          accessibilityRole="tab"
          accessibilityLabel={`${title}, ${count} manga`}
          accessibilityState={{ selected: isActive }}
          onLayout={(e) => {
            const { x, width } = e.nativeEvent.layout;
            handleTabLayout(index, x, width);
          }}
        >
          <Ionicons
            name={icon}
            size={18}
            color={isActive ? colors.onPrimary : colors.text}
            style={styles.sectionButtonIcon}
          />
          <Text
            style={[
              styles.sectionButtonText,
              isActive && styles.activeSectionButtonText,
            ]}
          >
            {title}
          </Text>
          <View
            style={[styles.sectionCount, isActive && styles.activeSectionCount]}
          >
            <Text
              style={[
                styles.sectionCountText,
                isActive && styles.activeSectionCountText,
              ]}
            >
              {count}
            </Text>
          </View>
        </TouchableOpacity>
      );
    },
    [activeSection, sectionData, changeSection, styles, colors, handleTabLayout]
  );

  const getEmptyState = (
    section: BookmarkStatus
  ): Omit<React.ComponentProps<typeof StateMessage>, 'style'> => {
    if (searchQuery) {
      return {
        icon: 'search-outline',
        title: `No saved manga found for "${searchQuery}"`,
        action: { label: 'Clear Search', onPress: handleClearSearch },
      };
    }
    if (isOffline) {
      return {
        icon: 'cloud-offline-outline',
        title: `Nothing downloaded in ${section}`,
        message:
          'Your other saved manga will be back when you are online again.',
      };
    }
    return {
      icon: 'bookmark-outline',
      title: `Nothing in ${section} yet`,
      message: 'Open a manga and tap its bookmark to add it to this list.',
      action: {
        label: 'Browse Manga',
        onPress: () => router.navigate('/mangasearch'),
      },
    };
  };

  // Loading state
  if (isLoading || isViewModeLoading) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={styles.loadingText}>Loading...</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaView style={styles.container}>
        <ImagePreloader urls={allImageUrls} />

        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerTitleContainer}>
            <Text style={styles.headerTitle}>Saved</Text>
            {isOffline && (
              <View style={styles.offlineIndicator}>
                <Ionicons
                  name="cloud-offline"
                  size={16}
                  color={colors.primary}
                />
                <Text style={[styles.offlineText, { color: colors.primary }]}>
                  Offline: downloaded manga only
                </Text>
              </View>
            )}
          </View>
          <View style={styles.headerButtons}>
            <TouchableOpacity
              testID="bookmarks-toggle-search"
              style={[
                styles.headerButton,
                isSearchExpanded && styles.headerButtonActive,
              ]}
              onPress={toggleSearch}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={
                isSearchExpanded ? 'Close search' : 'Search saved manga'
              }
            >
              <Ionicons
                name={isSearchExpanded ? 'close' : 'search'}
                size={22}
                color={isSearchExpanded ? colors.onPrimary : colors.text}
              />
            </TouchableOpacity>
            <TouchableOpacity
              testID="bookmarks-toggle-sort"
              style={styles.headerButton}
              onPress={toggleSortOptions}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel="Sort saved manga"
              accessibilityState={{ expanded: showSortOptions }}
            >
              <Ionicons name="options-outline" size={22} color={colors.text} />
            </TouchableOpacity>
            <TouchableOpacity
              testID="bookmarks-toggle-view"
              style={styles.headerButton}
              onPress={toggleView}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={
                viewMode === 'grid' ? 'Show as list' : 'Show as grid'
              }
            >
              <Ionicons
                name={viewMode === 'grid' ? 'list-outline' : 'grid-outline'}
                size={22}
                color={colors.text}
              />
            </TouchableOpacity>
          </View>
        </View>

        {/* Expandable Search */}
        <Animated.View style={[styles.searchContainer, searchContainerAnim]}>
          <View style={styles.searchInputContainer}>
            <Ionicons
              name="search"
              size={20}
              color={colors.tabIconDefault}
              style={styles.searchIcon}
            />
            <TextInput
              ref={searchInputRef}
              style={styles.searchInput}
              placeholder="Search saved manga"
              placeholderTextColor={colors.tabIconDefault}
              value={searchQuery}
              onChangeText={setSearchQuery}
            />
            {searchQuery ? (
              <TouchableOpacity
                onPress={handleClearSearch}
                style={styles.clearButton}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                accessibilityRole="button"
                accessibilityLabel="Clear search"
              >
                <Ionicons
                  name="close-circle"
                  size={20}
                  color={colors.tabIconDefault}
                />
              </TouchableOpacity>
            ) : null}
          </View>
        </Animated.View>

        {/* Sort Options */}
        <Animated.View
          style={[styles.sortOptionsContainerWrapper, sortOptsAnim]}
        >
          {showSortOptions && (
            <View style={styles.sortOptionsContainer}>
              {SORT_OPTIONS.map((opt) => (
                <TouchableOpacity
                  key={opt.id}
                  style={[
                    styles.sortOption,
                    sortOption === opt.id && styles.activeSortOption,
                  ]}
                  onPress={() => selectSort(opt.id)}
                  activeOpacity={0.7}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: sortOption === opt.id }}
                >
                  <Ionicons
                    name={opt.icon as keyof typeof Ionicons.glyphMap}
                    size={18}
                    color={sortOption === opt.id ? colors.primary : colors.text}
                    style={styles.sortOptionIcon}
                  />
                  <Text
                    style={[
                      styles.sortOptionText,
                      sortOption === opt.id && styles.activeSortOptionText,
                    ]}
                  >
                    {opt.label}
                  </Text>
                  {sortOption === opt.id && (
                    <Ionicons
                      name="checkmark"
                      size={18}
                      color={colors.primary}
                    />
                  )}
                </TouchableOpacity>
              ))}
            </View>
          )}
        </Animated.View>

        {/* Section Tabs */}
        <View style={styles.sectionButtonsContainer}>
          <ScrollView
            ref={sectionScrollRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.sectionButtonsScroll}
          >
            <View style={styles.tabsWrapper}>
              {/* The tabs report their sizes one by one, in any order */}
              {tabMeasurements.filter(Boolean).length === SECTIONS.length && (
                <TabHighlight
                  tabs={tabMeasurements}
                  translateX={translateX}
                  style={styles.slidingBubble}
                />
              )}
              {SECTIONS.map((section, index) =>
                renderSectionButton(section, index)
              )}
            </View>
          </ScrollView>
        </View>

        {/* Content Area with Gesture Detector */}
        <GestureDetector gesture={pan}>
          <View style={styles.contentWrapper}>
            <AnimatedView style={[styles.contentContainer, contentAnim]}>
              {SECTIONS.map((sec) => (
                <View key={sec} style={styles.page}>
                  {(sectionData[sec]?.length || 0) === 0 ? (
                    <StateMessage
                      {...getEmptyState(sec)}
                      style={styles.emptyStateContainer}
                    />
                  ) : (
                    <Animated.FlatList
                      ref={(r: any) => {
                        listRefs.current[sec] = r;
                      }}
                      data={sectionData[sec]}
                      renderItem={renderBookmarkItem}
                      keyExtractor={(item: BookmarkItem) => item.id}
                      numColumns={viewMode === 'grid' ? 2 : 1}
                      key={`${sec}-${viewMode}`}
                      extraData={[viewMode]}
                      columnWrapperStyle={
                        viewMode === 'grid' ? styles.columnWrapper : undefined
                      }
                      contentContainerStyle={styles.listContentContainer}
                      showsVerticalScrollIndicator={false}
                      removeClippedSubviews
                      initialNumToRender={10}
                      maxToRenderPerBatch={10}
                      windowSize={11}
                      keyboardShouldPersistTaps="always"
                      keyboardDismissMode="on-drag"
                    />
                  )}
                </View>
              ))}
            </AnimatedView>
          </View>
        </GestureDetector>

        <AlertComponent
          visible={isMissingBookmarkAlertVisible}
          title="Bookmark source missing"
          onClose={() => setIsMissingBookmarkAlertVisible(false)}
          {...(selectedMissingBookmark
            ? {
                message: `"${selectedMissingBookmark.title}" is no longer available at its saved source URL. This was not treated as a temporary loading issue, so you can search for the current listing and replace this bookmark while keeping its progress and status.`,
              }
            : {})}
          options={[
            {
              text: 'Cancel',
              onPress: () => setIsMissingBookmarkAlertVisible(false),
            },
            {
              text: 'Search & Replace',
              icon: 'search',
              onPress: handleMissingBookmarkSearch,
            },
          ]}
          type="confirm"
        />
      </SafeAreaView>
    </GestureHandlerRootView>
  );
}

const getStyles = (colors: typeof Colors.light) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: 16,
    },
    headerTitle: {
      fontSize: 26,
      fontWeight: 'bold',
      color: colors.text,
    },
    headerButtons: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    headerButton: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: colors.card,
      justifyContent: 'center',
      alignItems: 'center',
      marginLeft: 8,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.1,
      shadowRadius: 1.5,
      elevation: 2,
    },
    headerButtonActive: {
      backgroundColor: colors.primary,
    },
    searchContainer: {
      paddingHorizontal: 16,
      overflow: 'hidden',
    },
    searchInputContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.card,
      borderRadius: 12,
      paddingHorizontal: 12,
      height: 46,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.1,
      shadowRadius: 2,
      elevation: 2,
    },
    searchIcon: {
      marginRight: 8,
    },
    searchInput: {
      flex: 1,
      fontSize: 15,
      color: colors.text,
      paddingVertical: Platform.OS === 'ios' ? 5 : 3,
    },
    clearButton: {
      padding: 3,
      marginLeft: 3,
    },
    sortOptionsContainerWrapper: {
      marginHorizontal: 16,
      borderRadius: 12,
      marginBottom: 8,
      overflow: 'hidden',
      backgroundColor: colors.card,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.1,
      shadowRadius: 1.5,
      elevation: 2,
    },
    sortOptionsContainer: {
      borderRadius: 10,
      paddingVertical: 5,
    },
    sortOption: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 15,
      height: SORT_ROW_HEIGHT,
    },
    activeSortOption: {
      backgroundColor: colors.primary + '20',
    },
    sortOptionIcon: {
      marginRight: 12,
    },
    sortOptionText: {
      fontSize: 14,
      color: colors.text,
      flex: 1,
    },
    activeSortOptionText: {
      color: colors.primary,
      fontWeight: '600',
    },
    sectionButtonsContainer: {
      marginTop: 2,
      marginBottom: 12,
      alignItems: 'center',
    },
    sectionButtonsScroll: {
      flexGrow: 0,
    },
    tabsWrapper: {
      flexDirection: 'row',
      position: 'relative',
      backgroundColor: colors.card,
      borderRadius: 22,
      padding: 4,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.08,
      shadowRadius: 2,
      elevation: 2,
    },
    slidingBubble: {
      position: 'absolute',
      top: 4,
      bottom: 4,
      borderRadius: 18,
      backgroundColor: colors.primary,
      shadowColor: colors.primary,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.3,
      shadowRadius: 4,
      elevation: 4,
    },
    sectionButton: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 7,
      paddingHorizontal: 12,
      borderRadius: 18,
      backgroundColor: 'transparent',
      marginHorizontal: 2,
    },
    sectionButtonIcon: {
      marginRight: 5,
    },
    sectionButtonText: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.text,
    },
    activeSectionButtonText: {
      color: colors.onPrimary,
    },
    sectionCount: {
      backgroundColor: colors.border,
      minWidth: 18,
      height: 18,
      borderRadius: 9,
      justifyContent: 'center',
      alignItems: 'center',
      marginLeft: 5,
      paddingHorizontal: 4,
    },
    activeSectionCount: {
      backgroundColor: colors.card + 'E6',
    },
    sectionCountText: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.text,
    },
    activeSectionCountText: {
      color: colors.primary,
    },
    contentWrapper: {
      flex: 1,
      overflow: 'hidden',
    },
    contentContainer: {
      flex: 1,
      backgroundColor: colors.background,
      width: SCREEN_WIDTH * SECTIONS.length,
      flexDirection: 'row',
    },
    resultCount: {
      paddingHorizontal: 16,
      paddingBottom: 8,
      fontSize: 14,
      color: colors.tabIconDefault,
    },
    listContentContainer: {
      paddingHorizontal: 16,
      paddingBottom: 100,
    },
    columnWrapper: {
      justifyContent: 'space-between',
    },
    page: {
      width: SCREEN_WIDTH,
    },
    bookmarkCardWrapper: {
      width: '48%',
      marginBottom: 15,
    },
    bookmarkCardContent: {
      position: 'relative',
    },
    listItem: {
      position: 'relative',
      flexDirection: 'row',
      backgroundColor: colors.card,
      borderRadius: 10,
      marginBottom: 10,
      padding: 10,
      alignItems: 'center',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.1,
      shadowRadius: 1.5,
      elevation: 2,
    },
    listItemImageContainer: {
      width: 65,
      height: 90,
      borderRadius: 6,
      overflow: 'hidden',
      backgroundColor: colors.border,
    },
    listItemImage: {
      width: '100%',
      height: '100%',
      borderRadius: 0,
    },
    listItemContent: {
      flex: 1,
      marginLeft: 12,
      marginRight: 8,
      justifyContent: 'center',
    },
    listItemTitle: {
      fontSize: 15,
      fontWeight: 'bold',
      color: colors.text,
      marginBottom: 4,
    },
    listItemChapter: {
      fontSize: 13,
      color: colors.tabIconDefault,
    },
    missingOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0, 0, 0, 0.68)',
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 16,
    },
    missingOverlayTitle: {
      marginTop: 8,
      fontSize: 16,
      fontWeight: '700',
      color: '#FFFFFF',
      textAlign: 'center',
    },
    missingOverlaySubtitle: {
      marginTop: 4,
      fontSize: 13,
      fontWeight: '500',
      color: '#FFFFFF',
      textAlign: 'center',
    },
    loadingContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: colors.background,
    },
    loadingText: {
      marginTop: 16,
      fontSize: 16,
      color: colors.text,
    },
    emptyStateContainer: {
      flex: 1,
      paddingBottom: 124,
    },
    headerTitleContainer: {
      flex: 1,
    },
    offlineIndicator: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      marginTop: 4,
    },
    offlineText: {
      fontSize: 12,
      fontWeight: '600',
    },
  });
