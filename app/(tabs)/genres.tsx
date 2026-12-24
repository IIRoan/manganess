import { useCallback, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  FlatList,
  Dimensions,
} from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/constants/Colors';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MangaItem } from '@/services/mangaFireService';
import { fetchTitlesByGenre } from '@/services/mangaFireApi';
import { router, useFocusEffect } from 'expo-router';
import StateMessage from '@/components/StateMessage';
import MangaCard from '@/components/MangaCard';
import { logger } from '@/utils/logger';
import { navigateToMangaDetails } from '@/utils/mangaOpenNavigation';

interface Genre {
  name: string;
  slug: string;
  color: string;
}

const GENRES: Genre[] = [
  { name: 'Action', slug: 'action', color: '#FF6B35' },
  { name: 'Adventure', slug: 'adventure', color: '#4ECDC4' },
  { name: 'Avant Garde', slug: 'avant-garde', color: '#9B59B6' },
  { name: 'Boys Love', slug: 'boys-love', color: '#FF69B4' },
  { name: 'Comedy', slug: 'comedy', color: '#F39C12' },
  { name: 'Demons', slug: 'demons', color: '#8E44AD' },
  { name: 'Drama', slug: 'drama', color: '#E74C3C' },
  { name: 'Ecchi', slug: 'ecchi', color: '#EC7063' },
  { name: 'Fantasy', slug: 'fantasy', color: '#2ECC71' },
  { name: 'Girls Love', slug: 'girls-love', color: '#E91E63' },
  { name: 'Gourmet', slug: 'gourmet', color: '#FF8F00' },
  { name: 'Harem', slug: 'harem', color: '#E91E63' },
  { name: 'Horror', slug: 'horror', color: '#95A5A6' },
  { name: 'Isekai', slug: 'isekai', color: '#3498DB' },
  { name: 'Iyashikei', slug: 'iyashikei', color: '#58D68D' },
  { name: 'Josei', slug: 'josei', color: '#AF7AC5' },
  { name: 'Kids', slug: 'kids', color: '#F7DC6F' },
  { name: 'Magic', slug: 'magic', color: '#BB8FCE' },
  { name: 'Mahou Shoujo', slug: 'mahou-shoujo', color: '#F48FB1' },
  { name: 'Martial Arts', slug: 'martial-arts', color: '#FF5722' },
  { name: 'Mecha', slug: 'mecha', color: '#607D8B' },
  { name: 'Military', slug: 'military', color: '#795548' },
  { name: 'Music', slug: 'music', color: '#9C27B0' },
  { name: 'Mystery', slug: 'mystery', color: '#34495E' },
  { name: 'Parody', slug: 'parody', color: '#FFC107' },
  { name: 'Psychological', slug: 'psychological', color: '#5D4037' },
  { name: 'Reverse Harem', slug: 'reverse-harem', color: '#E91E63' },
  { name: 'Romance', slug: 'romance', color: '#F06292' },
  { name: 'School', slug: 'school', color: '#42A5F5' },
  { name: 'Sci-Fi', slug: 'sci-fi', color: '#26C6DA' },
  { name: 'Seinen', slug: 'seinen', color: '#546E7A' },
  { name: 'Shoujo', slug: 'shoujo', color: '#F8BBD9' },
  { name: 'Shounen', slug: 'shounen', color: '#FF7043' },
  { name: 'Slice of Life', slug: 'slice-of-life', color: '#81C784' },
  { name: 'Space', slug: 'space', color: '#7986CB' },
  { name: 'Sports', slug: 'sports', color: '#FFB74D' },
  { name: 'Super Power', slug: 'super-power', color: '#FF5252' },
  { name: 'Supernatural', slug: 'supernatural', color: '#AB47BC' },
  { name: 'Suspense', slug: 'suspense', color: '#78909C' },
  { name: 'Thriller', slug: 'thriller', color: '#424242' },
  { name: 'Vampire', slug: 'vampire', color: '#B71C1C' },
];

const { width: SCREEN_WIDTH } = Dimensions.get('window');

export default function GenresScreen() {
  const { actualTheme, accentColor } = useTheme();
  const colors = Colors[actualTheme];
  const themeColors = { ...colors, primary: accentColor || colors.primary };
  const styles = getStyles(themeColors);
  const insets = useSafeAreaInsets();

  const [selectedGenre, setSelectedGenre] = useState<Genre | null>(null);
  const [mangaList, setMangaList] = useState<MangaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const latestRequestRef = useRef(0);
  const [query, setQuery] = useState('');

  const filteredGenres = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = [...GENRES].sort((a, b) => a.name.localeCompare(b.name));
    if (!q) return base;
    return base.filter((g) => g.name.toLowerCase().includes(q));
  }, [query]);

  const fetchGenreManga = async (genre: Genre) => {
    // A slow answer must not end up under a genre picked later.
    const request = ++latestRequestRef.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      const mangaItems = await fetchTitlesByGenre(genre.slug);
      if (latestRequestRef.current !== request) return;
      setMangaList(mangaItems);
    } catch (error) {
      if (latestRequestRef.current !== request) return;
      logger().error('Service', 'Error fetching genre manga', { error });
      setLoadFailed(true);
    } finally {
      if (latestRequestRef.current === request) setLoading(false);
    }
  };

  const handleGenreSelect = (genre: Genre) => {
    setSelectedGenre(genre);
    setMangaList([]);
    fetchGenreManga(genre);
  };

  const closeGenre = useCallback(() => {
    setSelectedGenre(null);
    setMangaList([]);
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!selectedGenre) return;
      const backHandler = BackHandler.addEventListener(
        'hardwareBackPress',
        () => {
          closeGenre();
          return true;
        }
      );
      return () => backHandler.remove();
    }, [selectedGenre, closeGenre])
  );

  const handleMangaPress = (manga: MangaItem) => {
    navigateToMangaDetails(
      router,
      {
        id: manga.id,
        title: manga.title,
        imageUrl: manga.imageUrl || manga.banner || '',
      },
      'genres'
    );
  };

  const renderGenreItem = ({ item }: { item: Genre }) => (
    <TouchableOpacity
      style={[
        styles.genreCard,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
        },
      ]}
      onPress={() => handleGenreSelect(item)}
      activeOpacity={0.7}
      accessibilityRole="button"
    >
      <View style={[styles.genreColorDot, { backgroundColor: item.color }]} />
      <Text style={[styles.genreText, { color: colors.text }]}>
        {item.name}
      </Text>
    </TouchableOpacity>
  );

  const renderMangaItem = ({ item }: { item: MangaItem }) => (
    <MangaCard
      title={item.title}
      imageUrl={item.imageUrl || item.banner}
      onPress={() => handleMangaPress(item)}
      style={styles.mangaCard}
      context="search"
      lastReadChapter={null}
      mangaId={item.id}
    />
  );

  if (selectedGenre) {
    return (
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <FlatList
          data={mangaList}
          renderItem={renderMangaItem}
          keyExtractor={(item) => item.id}
          numColumns={2}
          columnWrapperStyle={styles.mangaRow}
          showsVerticalScrollIndicator={false}
          ListHeaderComponent={
            <View style={styles.selectedGenreHeader}>
              <TouchableOpacity
                style={styles.backButton}
                onPress={closeGenre}
                accessibilityRole="button"
                accessibilityLabel="Go back to genres"
              >
                <Ionicons name="arrow-back" size={24} color={colors.text} />
              </TouchableOpacity>
              <View
                style={[
                  styles.genreColorDot,
                  { backgroundColor: selectedGenre.color },
                ]}
              />
              <Text style={styles.title} numberOfLines={1}>
                {selectedGenre.name} Manga
              </Text>
            </View>
          }
          ListEmptyComponent={
            loading ? (
              <View style={styles.loadingContainer}>
                <ActivityIndicator size="large" color={themeColors.primary} />
                <Text style={styles.loadingText}>Loading manga...</Text>
              </View>
            ) : (
              <StateMessage
                icon={loadFailed ? 'cloud-offline-outline' : 'library-outline'}
                title={
                  loadFailed
                    ? 'Could not load this genre'
                    : 'No manga found for this genre'
                }
                {...(loadFailed
                  ? {
                      message: 'Check your connection and try again.',
                      action: {
                        label: 'Try Again',
                        onPress: () => fetchGenreManga(selectedGenre),
                      },
                    }
                  : {})}
                style={styles.emptyState}
              />
            )
          }
          contentContainerStyle={styles.contentContainer}
        />
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <FlatList
        data={filteredGenres}
        renderItem={renderGenreItem}
        keyExtractor={(item) => item.slug}
        numColumns={2}
        columnWrapperStyle={styles.genreRow}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.contentContainer}
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={styles.headerTop}>
              <TouchableOpacity
                style={styles.backButton}
                onPress={() => router.push('/')}
                accessibilityRole="button"
                accessibilityLabel="Go back to home"
              >
                <Ionicons name="arrow-back" size={24} color={colors.text} />
              </TouchableOpacity>
              <Text style={styles.title}>Genres</Text>
            </View>
            <View
              style={[
                styles.searchInputContainer,
                { borderColor: colors.border, backgroundColor: colors.card },
              ]}
            >
              <Ionicons
                name="search"
                size={18}
                color={colors.tabIconDefault}
                style={styles.searchIcon}
              />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Search genres"
                placeholderTextColor={colors.tabIconDefault}
                style={[styles.searchInput, { color: colors.text }]}
              />
              {query.length > 0 && (
                <TouchableOpacity
                  onPress={() => setQuery('')}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="Clear genre search"
                >
                  <Ionicons
                    name="close-circle-outline"
                    size={18}
                    color={colors.tabIconDefault}
                  />
                </TouchableOpacity>
              )}
            </View>
          </View>
        }
      />
    </View>
  );
}

const getStyles = (colors: typeof Colors.light) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    contentContainer: {
      paddingHorizontal: 16,
      paddingBottom: 100,
    },
    header: {
      marginBottom: 16,
      marginTop: 12,
    },
    headerTop: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 16,
    },
    title: {
      fontSize: 26,
      fontWeight: 'bold',
      color: colors.text,
      flex: 1,
    },
    searchInputContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: 10,
      paddingHorizontal: 12,
      height: 44,
      borderWidth: 1,
    },
    searchIcon: {
      marginRight: 8,
    },
    searchInput: {
      flex: 1,
      fontSize: 16,
      paddingVertical: 8,
    },
    genreRow: {
      justifyContent: 'space-between',
      marginBottom: 12,
    },
    genreCard: {
      width: (SCREEN_WIDTH - 48) / 2,
      paddingVertical: 14,
      paddingHorizontal: 12,
      borderRadius: 12,
      borderWidth: 1,
      flexDirection: 'row',
      alignItems: 'center',
    },
    genreColorDot: {
      width: 12,
      height: 12,
      borderRadius: 6,
      marginRight: 12,
    },
    genreText: {
      fontSize: 15,
      fontWeight: '600',
      flex: 1,
    },
    selectedGenreHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 16,
      marginTop: 12,
    },
    backButton: {
      padding: 8,
      marginRight: 12,
      borderRadius: 12,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    mangaRow: {
      justifyContent: 'space-between',
      marginBottom: 16,
    },
    mangaCard: {
      width: (SCREEN_WIDTH - 48) / 2,
      backgroundColor: colors.card,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
    },
    loadingContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingVertical: 60,
      minHeight: 200,
    },
    loadingText: {
      marginTop: 15,
      fontSize: 16,
      color: colors.text,
      opacity: 0.7,
    },
    emptyState: {
      paddingVertical: 80,
    },
  });
