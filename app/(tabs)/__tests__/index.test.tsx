import { render, fireEvent, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import HomeScreen from '../index';
import { getRecentlyReadManga } from '@/services/readChapterService';
import { fetchHomeMangaData } from '@/services/mangaFireService';
import type { HomeMangaData } from '@/services/mangaFireApi';

// Mock router
const mockRouterNavigate = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: mockRouterNavigate, push: mockRouterNavigate }),
  usePathname: () => '/',
  useFocusEffect: jest.fn((cb) => {
    cb();
  }),
}));

jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    actualTheme: 'light',
    accentColor: '#007AFF',
  }),
}));

jest.mock('@/services/readChapterService', () => ({
  getRecentlyReadManga: jest.fn(),
}));

jest.mock('@/services/mangaFireService', () => ({
  fetchHomeMangaData: jest.fn(),
}));

jest.mock('@/services/mangaFireApi', () => ({
  fetchTitleDetails: jest.fn().mockResolvedValue({}),
}));

const mockShowToast = jest.fn();
const mockHideToast = jest.fn();
jest.mock('@/hooks/useToast', () => ({
  useToast: () => ({ showToast: mockShowToast, hideToast: mockHideToast }),
}));

jest.mock('@/utils/mangaFireHealth', () => ({
  probeMangaFireOriginStatus: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/services/mangaFireVrfBridge', () => ({
  mangaFireVrfBridge: {
    beginOriginRecheck: jest.fn(),
    reportHostEvent: jest.fn(),
    subscribeHostUi: jest.fn(() => () => {}),
  },
}));

const mockFetchHomeMangaData = fetchHomeMangaData as jest.MockedFunction<
  typeof fetchHomeMangaData
>;

// Create stable mock functions for Cloudflare detection
const mockCheckForCloudflare = jest.fn(() => false);
const mockResetCloudflareDetection = jest.fn();

jest.mock('@/hooks/useCloudflareDetection', () => ({
  useCloudflareDetection: () => ({
    checkForCloudflare: mockCheckForCloudflare,
    resetCloudflareDetection: mockResetCloudflareDetection,
  }),
}));

// Mock offline hook
let mockIsOffline = false;
jest.mock('@/hooks/useOffline', () => ({
  useOffline: () => ({ isOffline: mockIsOffline }),
}));

// Mock useCachedData hook
const mockGetCachedHomeData = jest.fn();
const mockCacheHomeData = jest.fn();
let mockHomeCacheLoaded: Promise<void> = Promise.resolve();
jest.mock('@/hooks/useCachedData', () => ({
  useCachedData: () => ({
    homeCacheLoaded: mockHomeCacheLoaded,
    getCachedHomeData: mockGetCachedHomeData,
    cacheHomeData: mockCacheHomeData,
  }),
}));

const defaultHomeData: HomeMangaData = {
  mostViewed: [
    {
      id: '1',
      title: 'Test Manga',
      imageUrl: 'test.jpg',
      banner: 'test.jpg',
      link: 'https://mangafire.to/title/test.1',
      type: 'manga',
      rank: 1,
    },
  ],
  newReleases: [
    {
      id: '2',
      title: 'New Manga',
      imageUrl: 'new.jpg',
      banner: 'new.jpg',
      link: 'https://mangafire.to/title/new.2',
      type: 'manga',
    },
  ],
  featuredManga: {
    id: '1',
    title: 'Test Manga',
    imageUrl: 'test.jpg',
    banner: 'test.jpg',
    link: 'https://mangafire.to/title/test.1',
    type: 'manga',
    rank: 1,
  },
  partialFailure: false,
};

jest.mock('@expo/vector-icons', () => ({
  Ionicons: 'Ionicons',
  MaterialCommunityIcons: 'MaterialCommunityIcons',
}));

jest.mock('expo-image', () => ({
  Image: 'Image',
}));

jest.mock('expo-linear-gradient', () => ({
  LinearGradient: 'LinearGradient',
}));

jest.mock('@shopify/flash-list', () => ({
  FlashList: 'FlashList',
}));

jest.mock('@/components/MangaCard', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { TouchableOpacity, Text, View } = require('react-native');
  return function MockMangaCard({ title, onPress, mangaId }: any) {
    return (
      <View testID={`manga-card-${mangaId}`}>
        <TouchableOpacity
          testID={`manga-card-press-${mangaId}`}
          onPress={onPress}
        >
          <Text>{title}</Text>
        </TouchableOpacity>
      </View>
    );
  };
});

jest.mock('@/components/SkeletonLoading', () => ({
  RecentlyReadSkeleton: 'RecentlyReadSkeleton',
  TrendingSkeleton: 'TrendingSkeleton',
  NewReleasesSkeleton: 'NewReleasesSkeleton',
  FeaturedMangaSkeleton: 'FeaturedMangaSkeleton',
}));

jest.mock('@/components/PageTransition', () => ({
  PageTransition: ({ children }: any) => children,
}));

jest.mock('@/components/ParallaxLayout', () => ({
  useParallaxScroll: () => ({
    scrollY: { value: 0 },
    scrollHandler: jest.fn(),
  }),
  ParallaxImage: 'ParallaxImage',
}));

jest.mock('@/utils/logger', () => ({
  logger: () => ({
    info: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
  }),
}));

const initialMetrics = {
  frame: { x: 0, y: 0, width: 320, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

describe('HomeScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsOffline = false;
    mockHomeCacheLoaded = Promise.resolve();
    mockRouterNavigate.mockClear();
    mockCheckForCloudflare.mockClear();
    mockResetCloudflareDetection.mockClear();
    mockGetCachedHomeData.mockReturnValue(null);
    mockCacheHomeData.mockResolvedValue(undefined);
    (getRecentlyReadManga as jest.Mock).mockResolvedValue([]);
    mockFetchHomeMangaData.mockResolvedValue(defaultHomeData);
  });

  const renderScreen = () =>
    render(
      <SafeAreaProvider initialMetrics={initialMetrics}>
        <HomeScreen />
      </SafeAreaProvider>
    );

  it('shows loading skeleton initially', async () => {
    mockFetchHomeMangaData.mockImplementation(() => new Promise(() => {}));
    const { UNSAFE_queryByType } = renderScreen();

    // Should show skeleton loading components
    expect(UNSAFE_queryByType('FeaturedMangaSkeleton' as any)).toBeTruthy();
  });

  it('renders sections after loading', async () => {
    mockGetCachedHomeData.mockReturnValue({
      mostViewed: defaultHomeData.mostViewed,
      newReleases: defaultHomeData.newReleases,
      featuredManga: defaultHomeData.featuredManga,
      cachedAt: Date.now(),
    });

    const { getByText, queryByText } = renderScreen();

    await waitFor(() => {
      expect(queryByText('Continue Reading')).toBeTruthy();
    });

    expect(getByText('Trending Now')).toBeTruthy();
    expect(getByText('New Releases')).toBeTruthy();
  });

  it('shows offline mode UI when offline', async () => {
    mockIsOffline = true;

    const { getByText, queryByText } = renderScreen();

    await waitFor(() => {
      expect(queryByText("You're Offline")).toBeTruthy();
    });

    expect(
      getByText('Connect to internet or view your saved manga')
    ).toBeTruthy();
    expect(getByText('View Saved Manga')).toBeTruthy();
  });

  it('navigates to bookmarks when View Saved Manga is pressed in offline mode', async () => {
    mockIsOffline = true;

    const { getByText, queryByText } = renderScreen();

    await waitFor(() => {
      expect(queryByText('View Saved Manga')).toBeTruthy();
    });

    fireEvent.press(getByText('View Saved Manga'));

    expect(mockRouterNavigate).toHaveBeenCalledWith('/bookmarks');
  });

  it('shows error state on fetch failure', async () => {
    mockFetchHomeMangaData.mockRejectedValue(
      new Error('Failed to parse homepage')
    );
    mockGetCachedHomeData.mockReturnValue(null);

    const { queryByText } = renderScreen();

    await waitFor(
      () => {
        expect(
          queryByText(
            'An error occurred while fetching manga data. Please try again.'
          )
        ).toBeTruthy();
      },
      { timeout: 3000 }
    );

    await waitFor(() => {
      expect(queryByText('Try Again')).toBeTruthy();
    });
  });

  it('retries fetch when retry button is pressed', async () => {
    mockFetchHomeMangaData
      .mockRejectedValueOnce(new Error('Failed to parse homepage'))
      .mockResolvedValueOnce(defaultHomeData);
    mockGetCachedHomeData.mockReturnValue(null);

    const { queryByText } = renderScreen();

    await waitFor(
      () => {
        expect(queryByText('Try Again')).toBeTruthy();
      },
      { timeout: 3000 }
    );

    const retryButton = queryByText('Try Again');
    if (retryButton) {
      fireEvent.press(retryButton);

      await waitFor(() => {
        expect(mockFetchHomeMangaData).toHaveBeenCalledTimes(2);
      });
    }
  });

  it('shows unreachable banner when MangaFire is down and cache exists', async () => {
    mockFetchHomeMangaData.mockRejectedValue(new Error('Network error'));
    mockGetCachedHomeData.mockReturnValue({
      mostViewed: defaultHomeData.mostViewed,
      newReleases: defaultHomeData.newReleases,
      featuredManga: defaultHomeData.featuredManga,
    });

    const { queryByText } = renderScreen();

    await waitFor(
      () => {
        expect(queryByText(/MangaFire is currently unreachable/)).toBeTruthy();
      },
      { timeout: 3000 }
    );
  });

  it('shows empty state for recently read section', async () => {
    mockGetCachedHomeData.mockReturnValue({
      mostViewed: defaultHomeData.mostViewed,
      newReleases: [],
      featuredManga: defaultHomeData.featuredManga,
      cachedAt: Date.now(),
    });
    (getRecentlyReadManga as jest.Mock).mockResolvedValue([]);

    const { queryByText } = renderScreen();

    await waitFor(
      () => {
        expect(
          queryByText("Manga you're reading will appear here")
        ).toBeTruthy();
      },
      { timeout: 3000 }
    );

    await waitFor(() => {
      expect(queryByText('Browse Manga')).toBeTruthy();
    });
  });

  it('navigates to search when Browse Manga is pressed', async () => {
    mockGetCachedHomeData.mockReturnValue({
      mostViewed: defaultHomeData.mostViewed,
      newReleases: [],
      featuredManga: defaultHomeData.featuredManga,
      cachedAt: Date.now(),
    });
    (getRecentlyReadManga as jest.Mock).mockResolvedValue([]);

    const { queryByText } = renderScreen();

    await waitFor(
      () => {
        expect(queryByText('Browse Manga')).toBeTruthy();
      },
      { timeout: 3000 }
    );

    const browseButton = queryByText('Browse Manga');
    if (browseButton) {
      fireEvent.press(browseButton);
      expect(mockRouterNavigate).toHaveBeenCalledWith('/mangasearch');
    }
  });

  it('renders browse genres card', async () => {
    mockGetCachedHomeData.mockReturnValue({
      mostViewed: defaultHomeData.mostViewed,
      newReleases: [],
      featuredManga: defaultHomeData.featuredManga,
      cachedAt: Date.now(),
    });

    const { getByText, queryByText } = renderScreen();

    await waitFor(() => {
      expect(queryByText('Explore by Genre')).toBeTruthy();
    });

    expect(
      getByText('Discover manga by your favorite categories')
    ).toBeTruthy();
  });

  it('navigates to genres when browse genres card is pressed', async () => {
    mockGetCachedHomeData.mockReturnValue({
      mostViewed: defaultHomeData.mostViewed,
      newReleases: [],
      featuredManga: defaultHomeData.featuredManga,
      cachedAt: Date.now(),
    });

    const { getByText, queryByText } = renderScreen();

    await waitFor(() => {
      expect(queryByText('Explore by Genre')).toBeTruthy();
    });

    fireEvent.press(getByText('Explore by Genre'));

    expect(mockRouterNavigate).toHaveBeenCalledWith('/genres');
  });

  describe('cold start, while storage is still being read', () => {
    beforeEach(() => {
      mockFetchHomeMangaData.mockImplementation(() => new Promise(() => {}));
      mockHomeCacheLoaded = new Promise<void>((resolve) =>
        setTimeout(() => {
          mockGetCachedHomeData.mockReturnValue({
            ...defaultHomeData,
            cachedAt: Date.now(),
          });
          resolve();
        }, 50)
      );
    });

    it('shows the saved home page before the network answers', async () => {
      const { findByTestId } = renderScreen();
      expect(await findByTestId('manga-card-2')).toBeTruthy();
    });

    it('shows the saved home page when offline', async () => {
      mockIsOffline = true;
      const { findByTestId, queryByText } = renderScreen();
      expect(await findByTestId('manga-card-2')).toBeTruthy();
      expect(queryByText("You're Offline")).toBeNull();
    });
  });

  it('only hides its own "having trouble" message', async () => {
    mockGetCachedHomeData.mockReturnValue(defaultHomeData);
    const { findByTestId, unmount } = renderScreen();
    await findByTestId('manga-card-2');
    await waitFor(() => expect(mockCacheHomeData).toHaveBeenCalled());
    unmount();
    expect(mockHideToast).not.toHaveBeenCalled();
  });

  it('hides the "having trouble" message once the page is there', async () => {
    let answer!: (data: HomeMangaData) => void;
    mockFetchHomeMangaData.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    const { findByTestId } = renderScreen();
    await waitFor(() => expect(mockShowToast).toHaveBeenCalled(), {
      timeout: 3000,
    });
    expect(mockHideToast).not.toHaveBeenCalled();
    answer(defaultHomeData);
    await findByTestId('manga-card-2');
    expect(mockHideToast).toHaveBeenCalledTimes(1);
  });

  it('loads and displays cached data on mount', async () => {
    const cachedData = {
      mostViewed: [
        { id: '1', title: 'Cached Manga', imageUrl: 'cached.jpg', rank: 1 },
      ],
      newReleases: [{ id: '2', title: 'Cached New', imageUrl: 'new.jpg' }],
      featuredManga: { id: '1', title: 'Cached Manga', imageUrl: 'cached.jpg' },
      cachedAt: Date.now(),
    };

    mockGetCachedHomeData.mockReturnValue(cachedData);

    renderScreen();

    await waitFor(() => {
      expect(mockGetCachedHomeData).toHaveBeenCalled();
    });
  });

  it('renders recently read manga when available', async () => {
    mockGetCachedHomeData.mockReturnValue({
      mostViewed: defaultHomeData.mostViewed,
      newReleases: [],
      featuredManga: defaultHomeData.featuredManga,
      cachedAt: Date.now(),
    });

    (getRecentlyReadManga as jest.Mock).mockResolvedValue([
      {
        id: 'recent-1',
        title: 'Recent Manga',
        bannerImage: 'recent.jpg',
        lastReadChapter: 5,
      },
    ]);

    const { queryByText } = renderScreen();

    await waitFor(() => {
      expect(queryByText('Continue Reading')).toBeTruthy();
    });
  });

  it('shows offline error message when offline and no cache', async () => {
    mockIsOffline = true;
    mockGetCachedHomeData.mockReturnValue(null);

    const { queryByText } = renderScreen();

    await waitFor(() => {
      expect(queryByText("You're Offline")).toBeTruthy();
    });
  });

  it('handles getMangaData error gracefully', async () => {
    (getRecentlyReadManga as jest.Mock).mockRejectedValue(
      new Error('Fetch error')
    );

    const { queryByText } = renderScreen();

    // Should not crash - wait a bit for async operations
    await waitFor(
      () => {
        expect(queryByText('Loading...')).toBeNull();
      },
      { timeout: 2000 }
    );
  });

  it('renders section titles with icons', async () => {
    mockGetCachedHomeData.mockReturnValue({
      mostViewed: defaultHomeData.mostViewed,
      newReleases: [],
      featuredManga: defaultHomeData.featuredManga,
      cachedAt: Date.now(),
    });

    const { queryByText } = renderScreen();

    await waitFor(() => {
      expect(queryByText('Continue Reading')).toBeTruthy();
      expect(queryByText('Trending Now')).toBeTruthy();
      expect(queryByText('Browse Genres')).toBeTruthy();
      expect(queryByText('New Releases')).toBeTruthy();
    });
  });

  it('caches fresh data after successful fetch', async () => {
    renderScreen();

    await waitFor(() => {
      expect(mockCacheHomeData).toHaveBeenCalledWith(
        defaultHomeData.mostViewed,
        defaultHomeData.newReleases,
        defaultHomeData.featuredManga
      );
    });
  });
});
