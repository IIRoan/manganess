import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import {
  View,
  TextInput,
  StyleSheet,
  Text,
  TouchableOpacity,
  Dimensions,
  Pressable,
  ActivityIndicator,
} from 'react-native';
import Reanimated, { FadeInDown } from 'react-native-reanimated';
import {
  Stack,
  useLocalSearchParams,
  useNavigation,
  useRouter,
  useFocusEffect,
} from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import StateMessage from '@/components/StateMessage';
import AlertComponent from '@/components/Alert';
import MangaCard from '@/components/MangaCard';
import SearchSkeleton from '@/components/SearchSkeleton';
import { Colors } from '@/constants/Colors';
import { useTheme } from '@/hooks/useTheme';
import { type MangaItem, searchManga } from '@/services/mangaFireService';
import { getLastReadChapters } from '@/services/readChapterService';
import {
  getSearchHistory,
  addSearchHistoryItem,
  removeSearchHistoryItem,
  clearSearchHistory,
  type SearchHistoryItem,
} from '@/services/searchHistoryService';
import { useDebounce } from '@/hooks/useDebounce';
import { logger } from '@/utils/logger';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useOffline } from '@/hooks/useOffline';
import { replaceBookmark } from '@/services/bookmarkService';
import { getDefaultLayout } from '@/services/settingsService';
import { hapticFeedback } from '@/utils/haptics';
import { useToast } from '@/hooks/useToast';
import { navigateToMangaDetails } from '@/utils/mangaOpenNavigation';

/* Type Definitions */
interface LastReadChapters {
  [key: string]: string | null;
}

// Get initial dimensions once to avoid keyboard-triggered re-renders
const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

export default function MangaSearchScreen() {
  // Theme and layout settings
  const { actualTheme } = useTheme();
  const colors = Colors[actualTheme];
  // Use stable dimensions to prevent re-renders on keyboard open/close
  const styles = useMemo(
    () => getStyles(colors, SCREEN_WIDTH, SCREEN_HEIGHT),
    [colors]
  );
  const insets = useSafeAreaInsets();
  const { isOffline } = useOffline();
  const {
    query: initialQueryParam,
    replacementSourceId,
    replacementSourceTitle,
  } = useLocalSearchParams<{
    query?: string;
    replacementSourceId?: string;
    replacementSourceTitle?: string;
  }>();

  // Router and Input Ref
  const router = useRouter();
  const navigation = useNavigation();
  const inputRef = useRef<TextInput>(null);
  const [isFocused, setIsFocused] = useState(false);

  // State variables
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebounce(searchQuery, 500);
  const [searchResults, setSearchResults] = useState<MangaItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const inFlightSeqRef = useRef(0);
  const [lastReadChapters, setLastReadChapters] = useState<LastReadChapters>(
    {}
  );
  const [searchFailed, setSearchFailed] = useState(false);
  const [lastCompletedQuery, setLastCompletedQuery] = useState<string | null>(
    null
  );

  // Layout State
  const [layoutMode, setLayoutMode] = useState<'grid' | 'list'>('list');

  // Search History State
  const [searchHistory, setSearchHistory] = useState<SearchHistoryItem[]>([]);
  const [showHistory, setShowHistory] = useState(true);
  const [isInitialLoad, setIsInitialLoad] = useState(true);
  const hasLoadedHistoryRef = useRef(false);
  const [replacementCandidate, setReplacementCandidate] =
    useState<MangaItem | null>(null);
  const [isReplacementAlertVisible, setIsReplacementAlertVisible] =
    useState(false);
  const { showToast } = useToast();
  const normalizedReplacementSourceId =
    typeof replacementSourceId === 'string' ? replacementSourceId : '';
  const normalizedReplacementSourceTitle =
    typeof replacementSourceTitle === 'string' ? replacementSourceTitle : '';
  const isReplacementMode = normalizedReplacementSourceId.length > 0;

  // The tab keeps its params, so without this every later search would still
  // offer to replace that bookmark.
  useFocusEffect(
    useCallback(() => {
      if (!isReplacementMode) {
        return;
      }
      return () => {
        if (navigation.isFocused()) {
          return;
        }
        navigation.setParams({
          query: undefined,
          replacementSourceId: undefined,
          replacementSourceTitle: undefined,
        } as never);
      };
    }, [isReplacementMode, navigation])
  );

  // Load layout setting and search history on mount (not on focus to avoid re-animations)
  useEffect(() => {
    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const loadInitialData = async () => {
      const [layout, history] = await Promise.all([
        getDefaultLayout(),
        getSearchHistory(),
      ]);
      if (cancelled) {
        return;
      }
      setLayoutMode(layout);
      setSearchHistory(history);
      hasLoadedHistoryRef.current = true;
      // Small delay to ensure smooth transition
      timeoutId = setTimeout(() => {
        if (!cancelled) {
          setIsInitialLoad(false);
        }
      }, 50);
    };
    loadInitialData();

    return () => {
      cancelled = true;
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
    };
  }, []);

  useEffect(() => {
    const initialQuery =
      typeof initialQueryParam === 'string' ? initialQueryParam.trim() : '';

    if (!initialQuery) {
      return;
    }

    setSearchQuery((current) =>
      current === initialQuery ? current : initialQuery
    );
    setShowHistory(false);
  }, [initialQueryParam]);

  // Refresh layout on focus (but not history to avoid re-animation)
  useFocusEffect(
    useCallback(() => {
      getDefaultLayout().then(setLayoutMode);
    }, [])
  );

  const loadSearchHistory = useCallback(async () => {
    const history = await getSearchHistory();
    setSearchHistory(history);
  }, []);

  // Focus input field on screen focus
  useFocusEffect(
    useCallback(() => {
      if (searchQuery === '') {
        inputRef.current?.focus();
      }
    }, [searchQuery])
  );

  const runSearch = useCallback(
    async (q: string) => {
      const seq = ++inFlightSeqRef.current;
      setIsLoading(true);
      setSearchFailed(false);
      setShowHistory(false);
      try {
        const items = await searchManga(q);
        if (inFlightSeqRef.current !== seq) return;
        setSearchResults(items);
        setLastCompletedQuery(q.toLowerCase());
        await addSearchHistoryItem(q);
        await loadSearchHistory();
      } catch (error) {
        if (inFlightSeqRef.current !== seq) return;
        setSearchResults([]);
        setSearchFailed(true);
        logger().error('Service', 'Failed to fetch manga', { error });
      } finally {
        if (inFlightSeqRef.current === seq) {
          setIsLoading(false);
        }
      }
    },
    [loadSearchHistory]
  );

  // Search when the debounced query changes
  useEffect(() => {
    const q = debouncedSearchQuery.trim();

    // Whatever is still in flight answers an older query.
    inFlightSeqRef.current++;
    setIsLoading(false);
    setSearchFailed(false);

    if (q.length === 0) {
      setSearchResults([]);
      setShowHistory(true);
      setLastCompletedQuery(null);
      return;
    }

    if (q.length <= 2) {
      return;
    }

    if (isOffline) {
      setSearchResults([]);
      setShowHistory(false);
      return;
    }

    void runSearch(q);
  }, [debouncedSearchQuery, isOffline, runSearch]);

  // Clear search
  const clearSearch = useCallback(() => {
    setSearchQuery('');
    setSearchResults([]);
    setShowHistory(true);
    setLastCompletedQuery(null);
    inFlightSeqRef.current++;
    inputRef.current?.focus();
  }, []);

  // Handle manga item press
  const handleMangaPress = useCallback(
    (item: MangaItem) => {
      if (isReplacementMode) {
        setReplacementCandidate(item);
        setIsReplacementAlertVisible(true);
        return;
      }

      navigateToMangaDetails(
        router,
        {
          id: item.id,
          title: item.title,
          imageUrl: item.imageUrl,
          banner: item.banner,
        },
        'search'
      );
    },
    [isReplacementMode, router]
  );

  const handleConfirmReplacement = useCallback(async () => {
    if (!replacementCandidate || !normalizedReplacementSourceId) {
      return;
    }

    try {
      await replaceBookmark(normalizedReplacementSourceId, {
        id: replacementCandidate.id,
        title: replacementCandidate.title,
        bannerImage: replacementCandidate.banner,
      });

      const shortSourceTitle =
        normalizedReplacementSourceTitle.length > 24
          ? normalizedReplacementSourceTitle.slice(0, 24) + '...'
          : normalizedReplacementSourceTitle;

      showToast({
        message: shortSourceTitle
          ? `${shortSourceTitle} replaced successfully`
          : 'Bookmark replaced successfully',
        icon: 'swap-horizontal',
        type: 'success',
      });

      navigateToMangaDetails(
        router,
        {
          id: replacementCandidate.id,
          title: replacementCandidate.title,
          banner: replacementCandidate.banner,
        },
        'search'
      );
    } catch (error) {
      logger().error('Storage', 'Failed to replace missing bookmark', {
        sourceId: normalizedReplacementSourceId,
        replacementId: replacementCandidate.id,
        error: error instanceof Error ? error.message : String(error),
      });
      showToast({
        message: 'Failed to replace bookmark',
        type: 'error',
      });
    } finally {
      setIsReplacementAlertVisible(false);
      setReplacementCandidate(null);
    }
  }, [
    normalizedReplacementSourceId,
    normalizedReplacementSourceTitle,
    replacementCandidate,
    router,
    showToast,
  ]);

  // Handle history item press
  const handleHistoryItemPress = useCallback((query: string) => {
    hapticFeedback.onSelection();
    setSearchQuery(query);
    setShowHistory(false);
  }, []);

  // Handle history item delete
  const handleHistoryItemDelete = useCallback(
    async (query: string) => {
      hapticFeedback.onPress();
      await removeSearchHistoryItem(query);
      await loadSearchHistory();
    },
    [loadSearchHistory]
  );

  // Handle clear all history
  const handleClearAllHistory = useCallback(async () => {
    hapticFeedback.onPress();
    await clearSearchHistory();
    setSearchHistory([]);
  }, []);

  // Fetch last read chapters without blocking the UI, again on every return
  // because the user may just have read one of the results
  useFocusEffect(
    useCallback(() => {
      if (searchResults.length === 0) {
        return;
      }
      let cancelled = false;
      getLastReadChapters(searchResults.map((it) => it.id))
        .then((chapters) => {
          if (!cancelled) setLastReadChapters(chapters);
        })
        .catch(() => {
          // UI can render without last-read badges
        });
      return () => {
        cancelled = true;
      };
    }, [searchResults])
  );

  // Render function for MangaCard component
  const renderMangaCard = useCallback(
    ({ item, index }: { item: MangaItem; index: number }) => {
      // Only the first screenful cascades in; later rows must not wait.
      const entering = FadeInDown.delay(Math.min(index, 10) * 20).springify();
      const lastRead = lastReadChapters[item.id];
      const hasStarted = !!lastRead && lastRead !== 'Not started';
      if (layoutMode === 'list') {
        return (
          <Reanimated.View entering={entering}>
            <TouchableOpacity
              style={styles.resultItem}
              onPress={() => handleMangaPress(item)}
              activeOpacity={0.7}
            >
              <View style={styles.cardWrapperList}>
                <MangaCard
                  key={item.id}
                  title={item.title}
                  imageUrl={item.banner}
                  onPress={() => handleMangaPress(item)}
                  lastReadChapter={hasStarted ? lastRead : null}
                  style={styles.card}
                  context="search"
                  mangaId={item.id}
                />
              </View>
              <View style={styles.itemInfo}>
                <Text style={styles.itemTitle} numberOfLines={2}>
                  {item.title}
                </Text>
                {/* "Not started" on every result would drown the ones that are. */}
                {hasStarted ? (
                  <View style={styles.lastReadBadge}>
                    <Ionicons name="book" size={12} color={colors.primary} />
                    <Text style={styles.lastReadText}>{lastRead}</Text>
                  </View>
                ) : null}
              </View>
              <Ionicons
                name="chevron-forward"
                size={20}
                color={colors.tabIconDefault}
                style={styles.itemChevron}
              />
            </TouchableOpacity>
          </Reanimated.View>
        );
      }

      // Grid view render
      return (
        <Reanimated.View entering={entering} style={styles.cardWrapperGrid}>
          <MangaCard
            key={item.id}
            title={item.title}
            imageUrl={item.banner}
            onPress={() => handleMangaPress(item)}
            lastReadChapter={hasStarted ? lastRead : null}
            style={styles.card}
            context="search"
            mangaId={item.id}
          />
        </Reanimated.View>
      );
    },
    [handleMangaPress, lastReadChapters, styles, colors, layoutMode]
  );

  // Key extractor for FlatList
  const keyExtractor = useCallback((item: MangaItem) => item.id, []);

  // Render search history item - memoized to prevent re-renders
  const renderHistoryItem = useCallback(
    (item: SearchHistoryItem) => (
      <Pressable
        key={item.query}
        style={({ pressed }) => [
          styles.historyItem,
          pressed && { opacity: 0.7 },
        ]}
        onPress={() => handleHistoryItemPress(item.query)}
      >
        <View style={styles.historyItemContent}>
          <Ionicons
            name="time-outline"
            size={18}
            color={colors.tabIconDefault}
          />
          <Text style={styles.historyItemText} numberOfLines={1}>
            {item.query}
          </Text>
        </View>
        <TouchableOpacity
          onPress={() => handleHistoryItemDelete(item.query)}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          style={styles.historyDeleteButton}
          accessibilityRole="button"
          accessibilityLabel={`Remove "${item.query}" from recent searches`}
        >
          <Ionicons name="close" size={18} color={colors.tabIconDefault} />
        </TouchableOpacity>
      </Pressable>
    ),
    [styles, colors, handleHistoryItemPress, handleHistoryItemDelete]
  );

  // Rendered as an element, not a component: a component that changes with the
  // query would remount the skeleton and history on every letter.
  const renderEmptyState = () => {
    // Show nothing during initial load to prevent flicker
    if (isInitialLoad) {
      return null;
    }

    // Show skeleton while loading search results
    if (isLoading) {
      return <SearchSkeleton layoutMode={layoutMode} count={6} />;
    }

    if (searchFailed) {
      return (
        <StateMessage
          icon="cloud-offline-outline"
          title="Connection Issue"
          message="We couldn't connect to the search service."
          action={{
            label: 'Try Again',
            onPress: () => void runSearch(debouncedSearchQuery.trim()),
          }}
          style={styles.emptyState}
        />
      );
    }

    if (isOffline) {
      return (
        <StateMessage
          icon="cloud-offline-outline"
          title="Offline Mode"
          message="You're currently offline. Check your bookmarks for downloaded content."
          action={{
            label: 'Go to Bookmarks',
            onPress: () => router.navigate('/bookmarks'),
          }}
          style={styles.emptyState}
        />
      );
    }

    // No results found after search (only show if search actually completed for this query)
    const currentQueryNormalized = searchQuery.trim().toLowerCase();
    const searchCompleted = lastCompletedQuery === currentQueryNormalized;

    if (
      searchCompleted &&
      searchResults.length === 0 &&
      currentQueryNormalized.length > 2
    ) {
      return (
        <StateMessage
          icon="search-outline"
          title="No Results Found"
          message={`We couldn't find any manga matching "${searchQuery.trim()}". Try a different title or check your spelling.`}
          action={{ label: 'Clear Search', onPress: clearSearch }}
          style={styles.emptyState}
        />
      );
    }

    // Show search history
    if (searchHistory.length > 0 && showHistory) {
      return (
        <View>
          <View style={styles.historyHeader}>
            <Text style={styles.historyTitle}>Recent Searches</Text>
            <TouchableOpacity
              onPress={handleClearAllHistory}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Text style={styles.clearAllText}>Clear All</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.historyList}>
            {searchHistory.map(renderHistoryItem)}
          </View>
        </View>
      );
    }

    // Default empty state
    return (
      <StateMessage
        icon="search-outline"
        title="Discover Manga"
        message="Find your next favorite series by searching above"
        style={styles.emptyState}
      />
    );
  };

  return (
    <View style={styles.container}>
      <Stack.Screen
        options={{
          title: 'Search',
          headerTintColor: colors.text,
          headerShown: false,
        }}
      />
      <View style={[styles.headerWrapper, { paddingTop: insets.top }]}>
        <View style={styles.searchContainer}>
          <View
            style={[
              styles.searchInputContainer,
              isFocused && {
                backgroundColor: colors.card,
                borderWidth: 1,
                borderColor: colors.primary,
              },
            ]}
          >
            <Ionicons
              name="search"
              size={20}
              color={isFocused ? colors.primary : colors.tabIconDefault}
              style={styles.searchIcon}
            />
            <TextInput
              ref={inputRef}
              style={styles.searchInput}
              placeholder="Search by title, author..."
              placeholderTextColor={colors.tabIconDefault}
              value={searchQuery}
              onChangeText={(query) => setSearchQuery(query)}
              returnKeyType="search"
              onFocus={() => setIsFocused(true)}
              onBlur={() => setIsFocused(false)}
              onSubmitEditing={() => {
                const q = searchQuery.trim();
                if (q.length > 2) {
                  setSearchQuery(q);
                }
              }}
            />
            {isLoading && (
              <ActivityIndicator
                size="small"
                color={colors.primary}
                style={styles.searchLoader}
              />
            )}
            {searchQuery.length > 0 && !isLoading && (
              <TouchableOpacity
                onPress={clearSearch}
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
            )}
          </View>
          {isReplacementMode ? (
            <View style={styles.replacementBanner}>
              <Ionicons
                name="refresh-circle-outline"
                size={18}
                color={colors.primary}
              />
              <Text style={styles.replacementBannerText}>
                Replacing &quot;{normalizedReplacementSourceTitle}&quot;. Select
                the correct result to move its bookmark progress over.
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      <View style={styles.contentContainer}>
        <Reanimated.FlatList
          data={searchResults}
          renderItem={renderMangaCard}
          keyExtractor={keyExtractor}
          key={layoutMode} // Forces remount when layout changes
          numColumns={layoutMode === 'grid' ? 2 : 1}
          contentContainerStyle={styles.gridContainer}
          columnWrapperStyle={
            layoutMode === 'grid' ? styles.columnWrapper : undefined
          }
          ListEmptyComponent={renderEmptyState()}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          bounces={false}
          overScrollMode="never"
        />
      </View>

      <AlertComponent
        visible={isReplacementAlertVisible}
        title="Replace missing bookmark"
        onClose={() => {
          setIsReplacementAlertVisible(false);
          setReplacementCandidate(null);
        }}
        {...(replacementCandidate
          ? {
              message: `Replace "${normalizedReplacementSourceTitle}" with "${replacementCandidate.title}" and move the saved bookmark progress over?`,
            }
          : {})}
        options={[
          {
            text: 'Cancel',
            onPress: () => {
              setIsReplacementAlertVisible(false);
              setReplacementCandidate(null);
            },
          },
          {
            text: 'Replace Bookmark',
            icon: 'swap-horizontal',
            onPress: () => {
              handleConfirmReplacement().catch(console.error);
            },
          },
        ]}
        type="confirm"
      />
    </View>
  );
}

// Styles with responsiveness adjustments
const getStyles = (
  colors: typeof Colors.light,
  width: number,
  height: number
) => {
  const columnGap = 16;
  const containerPadding = 16;
  // Calculate grid card width: (Total width - 2*padding - gap) / 2
  const gridCardWidth = (width - containerPadding * 2 - columnGap) / 2;

  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    headerWrapper: {
      zIndex: 10,
      backgroundColor: colors.background,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.08,
      shadowRadius: 8,
      elevation: 4,
    },
    contentContainer: {
      flex: 1,
    },
    searchContainer: {
      paddingHorizontal: 16,
      paddingTop: 8,
    },
    searchInputContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.card,
      borderRadius: 12,
      paddingHorizontal: 12,
      height: 44,
      borderWidth: 1,
      borderColor: colors.border,
    },
    searchIcon: {
      marginRight: 8,
    },
    searchInput: {
      flex: 1,
      fontSize: 17,
      color: colors.text,
      paddingVertical: 8,
      height: '100%',
    },
    clearButton: {
      padding: 4,
    },
    searchLoader: {
      marginRight: 4,
    },
    replacementBanner: {
      marginTop: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 12,
      backgroundColor: colors.primary + '12',
      borderWidth: 1,
      borderColor: colors.primary + '26',
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
    },
    replacementBannerText: {
      flex: 1,
      fontSize: 13,
      lineHeight: 18,
      color: colors.text,
      fontWeight: '500',
    },
    loadingContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    gridContainer: {
      paddingHorizontal: containerPadding,
      paddingTop: 16,
      paddingBottom: 100,
    },
    columnWrapper: {
      justifyContent: 'space-between',
      marginBottom: 16,
      gap: columnGap,
    },
    // List View Styling
    resultItem: {
      flexDirection: 'row',
      marginBottom: 12,
      height: 110,
      backgroundColor: colors.card,
      borderRadius: 12,
      overflow: 'hidden',
      shadowColor: colors.text,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.05,
      shadowRadius: 4,
      elevation: 2,
    },
    cardWrapperList: {
      width: 80,
      height: 110,
      overflow: 'hidden',
    },
    // Grid View Styling
    cardWrapperGrid: {
      width: gridCardWidth,
      marginBottom: 0,
    },
    card: {
      width: '100%',
    },
    itemInfo: {
      flex: 1,
      paddingLeft: 12,
      gap: 8,
      justifyContent: 'center',
    },
    itemChevron: {
      alignSelf: 'center',
      marginHorizontal: 12,
    },
    itemTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: colors.text,
      lineHeight: 22,
    },
    lastReadBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.primary + '15',
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 6,
      alignSelf: 'flex-start',
    },
    lastReadText: {
      fontSize: 12,
      color: colors.primary,
      fontWeight: '600',
      marginLeft: 4,
    },
    emptyState: {
      marginTop: height * 0.12,
    },
    // Search History Styles
    historyHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingTop: 8,
      paddingBottom: 12,
    },
    historyTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: colors.text,
    },
    clearAllText: {
      fontSize: 14,
      color: colors.primary,
      fontWeight: '500',
    },
    historyList: {
      paddingHorizontal: 16,
    },
    historyItem: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 14,
      paddingHorizontal: 12,
      backgroundColor: colors.card,
      borderRadius: 10,
      marginBottom: 8,
    },
    historyItemContent: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      gap: 12,
    },
    historyItemText: {
      fontSize: 15,
      color: colors.text,
      flex: 1,
    },
    historyDeleteButton: {
      padding: 4,
    },
  });
};
