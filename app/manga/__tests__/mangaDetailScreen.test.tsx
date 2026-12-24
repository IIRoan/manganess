import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import {
  act,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react-native';
import MangaDetailScreen from '../[id]';
import { fetchMangaDetails } from '@/services/mangaFireService';
import { fetchMappedTitleChaptersPage } from '@/services/mangaFireApi';
import { offlineCacheService } from '@/services/offlineCacheService';
import { chapterStorageService } from '@/services/chapterStorageService';
import { downloadStatusService } from '@/services/downloadStatusService';
import type { Chapter, MangaData, MangaDetails } from '@/types';

// Rendering the whole screen is slow on a busy machine.
configure({ asyncUtilTimeout: 8000 });
jest.setTimeout(30000);

const mockRouter = {
  push: jest.fn(),
  back: jest.fn(),
  replace: jest.fn(),
  canGoBack: () => true,
};
const mockToast = jest.fn();
const mockHaptics = {
  onSelection: jest.fn(),
  onLongPress: jest.fn(),
  onBookmark: jest.fn(),
  onPress: jest.fn(),
};
const mockScrollToIndex = jest.fn();
let mockParams: Record<string, string> = {};
let mockIsOffline = false;
let mockListRenders = 0;
let mockFocusCallbacks: (() => void)[] = [];
const mockQueueListeners = new Set<() => void>();

jest.mock('expo-router', () => {
  const { useEffect } = require('react');
  return {
    useLocalSearchParams: () => mockParams,
    useRouter: () => mockRouter,
    usePathname: () => '/manga/m1',
    useFocusEffect: (callback: () => void | (() => void)) => {
      useEffect(() => {
        let cleanup = callback();
        const refocus = () => {
          cleanup?.();
          cleanup = callback();
        };
        mockFocusCallbacks.push(refocus);
        return () => {
          mockFocusCallbacks = mockFocusCallbacks.filter(
            (entry) => entry !== refocus
          );
          cleanup?.();
        };
      }, [callback]);
    },
  };
});
jest.mock('@shopify/flash-list', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    FlashList: function MockFlashList({ ref, ...props }: any) {
      mockListRenders += 1;
      React.useImperativeHandle(ref, () => ({
        scrollToIndex: mockScrollToIndex,
        scrollToOffset: jest.fn(),
        scrollToEnd: jest.fn(),
      }));
      return (
        <View testID="chapter-list" onScroll={props.onScroll}>
          {props.ListHeaderComponent}
          {props.data.length === 0
            ? props.ListEmptyComponent
            : props.data.map((item: any, index: number) => (
                <View key={props.keyExtractor(item)}>
                  {props.renderItem({ item, index })}
                </View>
              ))}
          {props.ListFooterComponent}
        </View>
      );
    },
  };
});
jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => {
  const { useImperativeHandle } = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: function MockSwipeable({
      ref,
      children,
      renderRightActions,
      onSwipeableOpen,
    }: any) {
      useImperativeHandle(ref, () => ({ close: jest.fn() }), []);
      return (
        <View testID="swipe-row" onTouchEnd={onSwipeableOpen}>
          {children}
          {renderRightActions({ value: 1 }, { value: 0 })}
        </View>
      );
    },
  };
});
jest.mock('expo-blur', () => ({ BlurView: 'BlurView' }));
jest.mock('expo-image', () => ({ Image: 'Image' }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: 'Gradient' }));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(),
  selectionAsync: jest.fn(),
  ImpactFeedbackStyle: { Light: 'light' },
}));
jest.mock('react-native-svg', () => ({
  __esModule: true,
  default: 'Svg',
  Circle: 'Circle',
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark', actualTheme: 'dark' }),
}));
jest.mock('@/hooks/useToast', () => ({
  useToast: () => ({ showToast: mockToast }),
}));
jest.mock('@/hooks/useOffline', () => ({
  useOffline: () => ({ isOffline: mockIsOffline }),
}));
jest.mock('@/hooks/useMarkInteractive', () => ({
  useMarkInteractive: jest.fn(),
}));
jest.mock('@/hooks/useDownloadStatus', () => ({
  useDownloadStatus: () => ({
    isDownloaded: false,
    isDownloading: false,
    refresh: jest.fn(async () => {}),
  }),
}));
jest.mock('@/utils/haptics', () => ({
  useHapticFeedback: () => mockHaptics,
}));
jest.mock('@/components/DownloadButton', () => 'DownloadButton');
jest.mock('@/components/NavigationHistoryPanel', () => 'HistoryPanel');
jest.mock('@/components/BatchDownloadBar', () => ({
  __esModule: true,
  default: ({ children }: any) =>
    children({ button: null, progressBanner: null }),
}));
jest.mock('@/services/CacheImages', () => ({
  useMangaImageCache: (_id: string, url: string) => url,
  imageCache: { getCachedImagePath: jest.fn(async (url: string) => url) },
}));
jest.mock('@/services/mangaFireService', () => ({
  fetchMangaDetails: jest.fn(),
}));
jest.mock('@/services/mangaFireApi', () => ({
  fetchMappedTitleChaptersPage: jest.fn(),
}));
jest.mock('@/services/mangaIdMigrationService', () => ({
  attemptLegacyMangaMigration: jest.fn(async () => ({ outcome: 'skipped' })),
  isLikelyLegacyMangaId: () => false,
  MIGRATION_MESSAGES: { manual: { title: '', message: '' } },
}));
jest.mock('@/services/downloadManager', () => ({
  downloadManagerService: { getActiveDownloads: jest.fn(async () => []) },
}));
jest.mock('@/services/downloadStatusService', () => ({
  downloadStatusService: {
    getDownloadedChapters: jest.fn(async () => ['3']),
    isDownloadingChapters: jest.fn(async () => false),
  },
}));
jest.mock('@/services/downloadQueue', () => ({
  downloadQueueService: {
    addStatusListener: (listener: () => void) => {
      mockQueueListeners.add(listener);
      return () => mockQueueListeners.delete(listener);
    },
  },
}));
jest.mock('@/utils/mangaOpenNavigation', () => ({
  loadMangaOpenHeader: jest.fn(async () => null),
}));
jest.mock('@/services/telemetryService', () => ({
  reportMetric: jest.fn(),
  reportWait: jest.fn(),
  reportErrorEvent: jest.fn(),
}));
jest.mock('@/services/offlineCacheService', () =>
  jest.requireActual('@/services/offlineCacheService')
);

const mockFetchDetails = fetchMangaDetails as jest.Mock;
const mockFetchPage = fetchMappedTitleChaptersPage as jest.Mock;

const chapter = (number: number | string): Chapter => ({
  number: String(number),
  title: `Chapter ${number}`,
  date: '',
  url: `/chapter/id-${number}`,
});

/** Newest-first inclusive range, like the MangaFire chapter list. */
const chapterRange = (newest: number, oldest: number): Chapter[] =>
  Array.from({ length: newest - oldest + 1 }, (_, i) => chapter(newest - i));

const details = (overrides: Partial<MangaDetails> = {}): MangaDetails => ({
  id: 'm1',
  title: 'Test Manga',
  alternativeTitle: '',
  status: 'releasing',
  description: 'A story.',
  author: ['Someone'],
  published: '2020',
  genres: ['Action'],
  rating: '8',
  reviewCount: '10',
  bannerImage: 'https://example.com/banner.jpg',
  chapters: [],
  ...overrides,
});

const storeProgress = (overrides: Partial<MangaData> = {}) =>
  AsyncStorage.setItem(
    'manga_m1',
    JSON.stringify({
      id: 'm1',
      title: 'Test Manga',
      bannerImage: 'https://example.com/banner.jpg',
      bookmarkStatus: 'Reading',
      readChapters: [],
      lastUpdated: 1,
      ...overrides,
    })
  );

const storedProgress = async (): Promise<MangaData> =>
  JSON.parse((await AsyncStorage.getItem('manga_m1')) ?? 'null');

const storeCachedDetails = async (
  cached: MangaDetails,
  cachedAt = Date.now()
) => {
  await AsyncStorage.setItem(
    'offline_manga_cache',
    JSON.stringify({ m1: { ...cached, cachedAt, isBookmarked: true } })
  );
  offlineCacheService.invalidateMemoryCache();
};

const row = (number: number | string) =>
  screen.getByLabelText(new RegExp(`^Chapter ${number}(:|$)`));

const settle = (ms = 0) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  offlineCacheService.invalidateMemoryCache();
  mockParams = { id: 'm1' };
  mockIsOffline = false;
  mockListRenders = 0;
  mockFocusCallbacks = [];
  (chapterStorageService.getDownloadedChapters as jest.Mock).mockResolvedValue(
    []
  );
  mockFetchDetails.mockImplementation(async () => details());
  mockFetchPage.mockImplementation(async (_id: string, page: number) => ({
    chapters: [],
    hasMore: false,
    page,
  }));
});

describe('manga detail screen', () => {
  it('renders cached chapters', async () => {
    await storeProgress({ readChapters: ['1'] });
    await storeCachedDetails(details({ chapters: chapterRange(5, 1) }));
    render(<MangaDetailScreen />);
    await waitFor(() => expect(row(5)).toBeTruthy());
  });

  it('keeps later reads when marking everything up to an older chapter', async () => {
    await storeProgress();
    await storeCachedDetails(details({ chapters: chapterRange(10, 1) }));
    render(<MangaDetailScreen />);
    await waitFor(() => expect(row(10)).toBeTruthy());

    // Chapter 8 is finished in the reader, then the screen regains focus.
    await storeProgress({ readChapters: ['8'], lastReadChapter: '8' });
    await act(async () => mockFocusCallbacks.forEach((focus) => focus()));
    await waitFor(() =>
      expect(row(8).props.accessibilityHint).toMatch(/^Read chapter/)
    );

    fireEvent(row(3), 'longPress');
    await act(async () => fireEvent.press(screen.getByText('Yes')));

    expect((await storedProgress()).readChapters.sort()).toEqual([
      '1',
      '2',
      '3',
      '8',
    ]);
  });

  it('marks single chapters as unread, also when tapped quickly', async () => {
    await storeProgress({
      readChapters: ['1', '2', '3'],
      lastReadChapter: '3',
    });
    await storeCachedDetails(details({ chapters: chapterRange(5, 1) }));
    render(<MangaDetailScreen />);
    await waitFor(() =>
      expect(row(3).props.accessibilityHint).toMatch(/^Read chapter/)
    );

    const unread = screen.getAllByLabelText('Mark as unread', {
      includeHiddenElements: true,
    });
    await act(async () => {
      fireEvent.press(unread[0]!);
      fireEvent.press(unread[1]!);
    });
    await settle(20);

    expect((await storedProgress()).readChapters).toEqual(['1']);
    expect(row(3).props.accessibilityHint).not.toMatch(/^Read chapter/);
    expect(row(1).props.accessibilityHint).toMatch(/^Read chapter/);
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Test Manga: Ch.3 marked unread' })
    );
  });

  it('marks chapters that were loaded after the pressed row rendered', async () => {
    await storeProgress();
    mockFetchDetails.mockImplementation(async (_id, options) => {
      const page = details({ chapters: chapterRange(70, 11) });
      options.onChapterPagination({ page: 1, hasMore: true, lastPage: 2 });
      options.onPartial(page);
      return page;
    });
    mockFetchPage.mockImplementation(async (_id, page) => ({
      chapters: chapterRange(10, 1),
      hasMore: false,
      page,
    }));
    render(<MangaDetailScreen />);
    await waitFor(() => expect(row(1)).toBeTruthy());

    fireEvent(row(70), 'longPress');
    await act(async () => fireEvent.press(screen.getByText('Yes')));

    expect((await storedProgress()).readChapters).toHaveLength(70);
  });

  it('waits for the rest of a long list before marking a range as read', async () => {
    await storeProgress();
    let releasePage: () => void = () => {};
    mockFetchDetails.mockImplementation(async (_id, options) => {
      const page = details({ chapters: chapterRange(70, 11) });
      options.onChapterPagination({ page: 1, hasMore: true, lastPage: 2 });
      options.onPartial(page);
      return page;
    });
    mockFetchPage.mockImplementation(async (_id, page) => {
      await new Promise<void>((resolve) => (releasePage = resolve));
      return { chapters: chapterRange(10, 1), hasMore: false, page };
    });
    render(<MangaDetailScreen />);
    await waitFor(() => expect(mockFetchPage).toHaveBeenCalled());

    fireEvent(row(70), 'longPress');
    fireEvent.press(screen.getByText('Yes'));
    await act(async () => releasePage());
    await waitFor(async () =>
      expect((await storedProgress()).readChapters).toHaveLength(70)
    );
  });

  it('reaches 100% when the site counts a chapter once per translation', async () => {
    await storeProgress({ readChapters: ['5', '4', '3', '2', '1'] });
    await storeCachedDetails(
      details({ chapters: chapterRange(5, 1), totalChapters: 8 })
    );
    render(<MangaDetailScreen />);

    expect(await screen.findByText(/5\/5 chapters read/)).toBeTruthy();
    expect(screen.getByText(/^100/)).toBeTruthy();
  });

  it('waits for the rest of a long list when status Read marks everything', async () => {
    const prompt = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await storeProgress();
    let releasePage: () => void = () => {};
    mockFetchDetails.mockImplementation(async (_id, options) => {
      const page = details({ chapters: chapterRange(70, 11) });
      options.onChapterPagination({ page: 1, hasMore: true, lastPage: 2 });
      options.onPartial(page);
      return page;
    });
    mockFetchPage.mockImplementation(async (_id, page) => {
      await new Promise<void>((resolve) => (releasePage = resolve));
      return { chapters: chapterRange(10, 1), hasMore: false, page };
    });
    render(<MangaDetailScreen />);
    await waitFor(() => expect(mockFetchPage).toHaveBeenCalled());

    fireEvent.press(screen.getByLabelText('Remove bookmark'));
    await act(async () => fireEvent.press(screen.getByText('Read')));
    await waitFor(() => expect(prompt).toHaveBeenCalled());
    const yes = prompt.mock.calls[0]![2]!.find(({ text }) => text === 'Yes')!;
    await act(async () => {
      void yes.onPress!();
      await Promise.resolve();
      releasePage();
    });
    await waitFor(async () =>
      expect((await storedProgress()).readChapters).toHaveLength(70)
    );
    prompt.mockRestore();
  });

  it.each(['Reading', 'Remove bookmark'])(
    'does not claim success when "%s" could not be saved',
    async (choice) => {
      const prompt = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      await storeProgress({ bookmarkStatus: 'To Read' });
      await storeCachedDetails(details({ chapters: chapterRange(5, 1) }));
      render(<MangaDetailScreen />);
      fireEvent.press(await screen.findByLabelText('Remove bookmark'));

      const realSet = (
        AsyncStorage.setItem as jest.Mock
      ).getMockImplementation()!;
      (AsyncStorage.setItem as jest.Mock).mockImplementation(
        async (key: string, value: string) => {
          if (key === 'manga_m1') throw new Error('disk full');
          return realSet(key, value);
        }
      );
      mockToast.mockClear();
      try {
        await act(async () => fireEvent.press(screen.getByText(choice)));
        await settle(20);
      } finally {
        (AsyncStorage.setItem as jest.Mock).mockImplementation(realSet);
        prompt.mockRestore();
      }
      const types = mockToast.mock.calls.map(([toast]) => toast.type);
      expect(types).not.toContain('success');
      expect(types).not.toContain('info');
      expect((await storedProgress()).bookmarkStatus).toBe('To Read');
    }
  );

  it('marks a range as read for a title that was never read or bookmarked', async () => {
    await storeCachedDetails(details({ chapters: chapterRange(5, 1) }));
    render(<MangaDetailScreen />);
    await waitFor(() => expect(row(5)).toBeTruthy());

    fireEvent(row(3), 'longPress');
    await act(async () => fireEvent.press(screen.getByText('Yes')));

    expect(await storedProgress()).toMatchObject({
      title: 'Test Manga',
      bannerImage: 'https://example.com/banner.jpg',
      readChapters: ['3', '2', '1'],
    });
  });

  it('continues from the next chapter right after marking a range as read', async () => {
    await storeProgress();
    await storeCachedDetails(details({ chapters: chapterRange(10, 1) }));
    render(<MangaDetailScreen />);
    await waitFor(() => expect(screen.getByText('Start reading')).toBeTruthy());

    fireEvent(row(3), 'longPress');
    await act(async () => fireEvent.press(screen.getByText('Yes')));

    fireEvent.press(screen.getByTestId('last-read-chapter-bar'));
    expect(mockRouter.push).toHaveBeenCalledWith('/manga/m1/chapter/4');
  });

  it('resumes a half-finished chapter crawl without skipping pages', async () => {
    const pageOne = details({ chapters: chapterRange(180, 121) });
    let deliverTitle: () => void = () => {};
    mockFetchDetails.mockImplementation(async (_id, options) => {
      options.onChapterPagination({ page: 1, hasMore: true, lastPage: 3 });
      options.onPartial(pageOne);
      // Title metadata is enriched separately and can land after page 2.
      deliverTitle = () => options.onPartial(pageOne);
      return pageOne;
    });
    mockFetchPage.mockImplementation((_id, page) =>
      page === 2
        ? Promise.resolve({
            chapters: chapterRange(120, 61),
            hasMore: true,
            page,
          })
        : new Promise(() => {})
    );
    const first = render(<MangaDetailScreen />);
    await waitFor(() => expect(row(61)).toBeTruthy());
    act(() => deliverTitle());
    await settle(500);
    first.unmount();
    await settle();

    // Reopened within the refresh window: the crawl resumes from the cache.
    mockFetchPage.mockImplementation(async (_id, page) => ({
      chapters: page === 2 ? chapterRange(120, 61) : chapterRange(60, 1),
      hasMore: page < 3,
      page,
    }));
    render(<MangaDetailScreen />);
    await waitFor(() => expect(row(1)).toBeTruthy());
    expect(row(100)).toBeTruthy();
  });

  it('keeps a just-released chapter while older pages are still loading', async () => {
    await storeProgress();
    await storeCachedDetails(
      details({
        chapters: chapterRange(130, 71),
        chapterPagination: { hasMore: true, nextPage: 2 },
      }),
      1
    );
    let releasePage: () => void = () => {};
    let releaseRefresh: () => void = () => {};
    mockFetchPage.mockImplementation(
      (_id, page) =>
        new Promise((resolve) => {
          releasePage = () =>
            resolve({ chapters: chapterRange(70, 1), hasMore: false, page });
        })
    );
    mockFetchDetails.mockImplementation(async (_id, options) => {
      await new Promise<void>((resolve) => (releaseRefresh = resolve));
      const page = details({ chapters: chapterRange(131, 72) });
      options.onChapterPagination({ page: 1, hasMore: true, lastPage: 3 });
      options.onPartial(page);
      return page;
    });
    render(<MangaDetailScreen />);
    // The background crawl starts before the page-1 refresh answers.
    await waitFor(() => expect(mockFetchPage).toHaveBeenCalled());
    await act(async () => releaseRefresh());
    await waitFor(() => expect(row(131)).toBeTruthy());
    await act(async () => releasePage());
    await waitFor(() => expect(row(1)).toBeTruthy());

    expect(row(131)).toBeTruthy();
    const cached = await offlineCacheService.getCachedMangaDetails('m1');
    expect(cached?.chapters).toHaveLength(131);
  });

  it('does not mark an old cache as fresh when the refresh fails', async () => {
    await storeProgress();
    await storeCachedDetails(details({ chapters: chapterRange(5, 1) }), 1000);
    mockFetchDetails.mockRejectedValue(new Error('Network Error'));
    const first = render(<MangaDetailScreen />);
    await waitFor(() => expect(mockFetchDetails).toHaveBeenCalledTimes(1));
    await settle(500);
    first.unmount();
    await settle();

    render(<MangaDetailScreen />);
    await waitFor(() => expect(mockFetchDetails).toHaveBeenCalledTimes(2));
    const cacheWrites = (AsyncStorage.setItem as jest.Mock).mock.calls.filter(
      ([key]) => key === 'offline_manga_cache'
    );
    expect(cacheWrites).toHaveLength(1);
  });

  it('does not rewrite the cache when nothing new was fetched', async () => {
    await storeProgress({ readChapters: ['1'] });
    await storeCachedDetails(details({ chapters: chapterRange(5, 1) }));
    (AsyncStorage.setItem as jest.Mock).mockClear();
    const view = render(<MangaDetailScreen />);
    await waitFor(() => expect(row(5)).toBeTruthy());
    await settle(500);
    view.unmount();
    await settle();

    const keys = (AsyncStorage.setItem as jest.Mock).mock.calls.map(
      ([key]) => key
    );
    expect(keys).not.toContain('offline_manga_cache');
  });

  it('keeps reading progress on screen after unbookmarking and reopening', async () => {
    await storeProgress({ readChapters: ['1', '2'], lastReadChapter: '2' });
    await storeCachedDetails(details({ chapters: chapterRange(4, 1) }));
    const expectUnbookmarkedWithProgress = async () => {
      await waitFor(() =>
        expect(screen.getByLabelText('Add bookmark')).toBeTruthy()
      );
      await waitFor(() => expect(screen.getByText('50%')).toBeTruthy());
      expect(screen.getByText('Continue from Chapter 3')).toBeTruthy();
      expect(row(2).props.accessibilityHint).toMatch(/^Read chapter/);
    };

    const view = render(<MangaDetailScreen />);
    fireEvent.press(await screen.findByLabelText('Remove bookmark'));
    await act(async () => fireEvent.press(screen.getByText('Remove bookmark')));
    await expectUnbookmarkedWithProgress();
    await settle(500);
    view.unmount();
    await settle();

    render(<MangaDetailScreen />);
    await waitFor(() => expect(row(4)).toBeTruthy());
    await expectUnbookmarkedWithProgress();
  });

  it('counts only visible chapters when extras are hidden', async () => {
    await storeProgress({
      readChapters: ['1', '1.5', '2', '2.5'],
      hideExtraChapters: true,
    } as Partial<MangaData>);
    await storeCachedDetails(
      details({ chapters: ['3', '2.5', '2', '1.5', '1'].map(chapter) })
    );
    render(<MangaDetailScreen />);
    await waitFor(() => expect(row(3)).toBeTruthy());

    expect(screen.queryByText('133%')).toBeNull();
    expect(screen.getByText('67%')).toBeTruthy();
  });

  it('jumps to the last read row when extras are hidden', async () => {
    await storeProgress({
      readChapters: ['1'],
      hideExtraChapters: true,
    } as Partial<MangaData>);
    await storeCachedDetails(
      details({ chapters: ['3', '2.5', '2', '1.5', '1'].map(chapter) })
    );
    render(<MangaDetailScreen />);
    await waitFor(() => expect(row(3)).toBeTruthy());

    act(() =>
      screen
        .UNSAFE_getByProps({
          accessibilityLabel: 'Scroll to latest read chapter',
        })
        .props.onPress()
    );
    expect(mockScrollToIndex).toHaveBeenCalledWith(
      expect.objectContaining({ index: 2 })
    );
  });

  it('replaces the loading rows when a title has no chapters', async () => {
    mockFetchDetails.mockImplementation(async (_id, options) => {
      options.onChapterPagination({ page: 1, hasMore: false });
      return details();
    });
    render(<MangaDetailScreen />);
    await waitFor(() =>
      expect(screen.getByText('No chapters to show')).toBeTruthy()
    );
  });

  it('offers retry and back when the first load fails', async () => {
    mockFetchDetails.mockRejectedValueOnce(new Error('Network Error'));
    render(<MangaDetailScreen />);
    await waitFor(() =>
      expect(screen.getByText(/Could not load this manga/)).toBeTruthy()
    );
    expect(screen.getByLabelText(/^Go back/)).toBeTruthy();

    mockFetchDetails.mockImplementation(async () =>
      details({ chapters: chapterRange(3, 1) })
    );
    fireEvent.press(screen.getByText('Try Again'));
    await waitFor(() => expect(row(3)).toBeTruthy());
  });

  it('offers retry when a title opened from a card fails to load', async () => {
    mockParams = {
      id: 'm1',
      previewId: 'm1',
      title: 'From a card',
      imageUrl: 'https://example.com/cover.jpg',
    };
    mockFetchDetails.mockRejectedValueOnce(new Error('Network Error'));
    render(<MangaDetailScreen />);
    await waitFor(() =>
      expect(screen.getByText(/Could not load this manga/)).toBeTruthy()
    );

    mockFetchDetails.mockImplementation(async () =>
      details({ chapters: chapterRange(3, 1) })
    );
    fireEvent.press(screen.getByText('Try Again'));
    await waitFor(() => expect(row(3)).toBeTruthy());
  });

  it('loads by itself once the connection is back', async () => {
    mockIsOffline = true;
    const view = render(<MangaDetailScreen />);
    await waitFor(() =>
      expect(screen.getByText(/Could not load this manga/)).toBeTruthy()
    );

    mockFetchDetails.mockImplementation(async () =>
      details({ chapters: chapterRange(3, 1) })
    );
    mockIsOffline = false;
    view.rerender(<MangaDetailScreen />);
    await waitFor(() => expect(row(3)).toBeTruthy());
  });

  it('lists downloaded chapters offline after the offline cache was cleared', async () => {
    await storeProgress();
    mockIsOffline = true;
    (
      chapterStorageService.getDownloadedChapters as jest.Mock
    ).mockResolvedValueOnce(['2', '10', '1']);
    render(<MangaDetailScreen />);
    await waitFor(() => expect(row(10)).toBeTruthy());
    expect(
      screen
        .getAllByLabelText(/^Chapter \d+/)
        .map((item) => item.props.accessibilityLabel.match(/\d+/)[0])
    ).toEqual(['10', '2', '1']);
    expect(screen.getByText('Test Manga')).toBeTruthy();
  });

  it('shows the whole list once back online after listing only downloads', async () => {
    (
      chapterStorageService.getDownloadedChapters as jest.Mock
    ).mockResolvedValue(['1', '2', '3']);
    mockFetchDetails.mockImplementation(async (_id, options) => {
      const page = details({ chapters: chapterRange(100, 41) });
      options.onChapterPagination({ page: 1, hasMore: true, lastPage: 2 });
      options.onPartial(page);
      return page;
    });
    mockFetchPage.mockImplementation(async (_id, page) => ({
      chapters: chapterRange(40, 1),
      hasMore: false,
      page,
    }));
    mockIsOffline = true;
    const view = render(<MangaDetailScreen />);
    await waitFor(() => expect(row(3)).toBeTruthy());

    mockIsOffline = false;
    view.rerender(<MangaDetailScreen />);

    await waitFor(() => expect(row(100)).toBeTruthy());
    await waitFor(() => expect(row(20)).toBeTruthy());
  });

  it.each([
    ['without saved details', false],
    ['with saved details', true],
  ])(
    'keeps the saved chapter list when a status is changed offline %s',
    async (_name, hasDetails) => {
      (
        chapterStorageService.getDownloadedChapters as jest.Mock
      ).mockResolvedValue(['1', '2', '3']);
      await storeProgress();
      if (hasDetails) {
        await storeCachedDetails(details({ chapters: chapterRange(100, 1) }));
      }
      mockIsOffline = true;
      render(<MangaDetailScreen />);
      await waitFor(() => expect(row(3)).toBeTruthy());

      fireEvent.press(screen.getByLabelText(/ookmark/));
      await act(async () => fireEvent.press(screen.getByText('On Hold')));
      await settle(50);

      expect((await storedProgress()).bookmarkStatus).toBe('On Hold');
      const saved = await offlineCacheService.getCachedMangaDetails('m1');
      expect(saved?.chapters?.length ?? 0).toBe(hasDetails ? 100 : 0);
    }
  );

  it('does not re-render the screen when a row is swiped open', async () => {
    await storeProgress({ readChapters: ['1'] });
    await storeCachedDetails(details({ chapters: chapterRange(5, 1) }));
    render(<MangaDetailScreen />);
    await waitFor(() => expect(row(5)).toBeTruthy());
    await settle(20);

    mockListRenders = 0;
    fireEvent(screen.getAllByTestId('swipe-row')[0]!, 'touchEnd');
    expect(mockListRenders).toBe(0);
  });

  it('picks up a finished or failed download without the row reporting it', async () => {
    const getDownloaded =
      downloadStatusService.getDownloadedChapters as jest.Mock;
    const isDownloading =
      downloadStatusService.isDownloadingChapters as jest.Mock;
    const downloadedRows = () =>
      screen.queryAllByLabelText('Delete', { includeHiddenElements: true });
    await storeProgress();
    await storeCachedDetails(details({ chapters: chapterRange(5, 1) }));
    render(<MangaDetailScreen />);
    await waitFor(() => expect(downloadedRows()).toHaveLength(1));

    try {
      getDownloaded.mockResolvedValue(['3', '4']);
      await act(async () => mockQueueListeners.forEach((notify) => notify()));
      expect(downloadedRows()).toHaveLength(2);
    } finally {
      getDownloaded.mockImplementation(async () => ['3']);
      isDownloading.mockImplementation(async () => false);
    }
    screen.unmount();
    expect(mockQueueListeners.size).toBe(0);
  });

  it('does not re-render while download state is unchanged', async () => {
    await storeProgress({ readChapters: ['1'] });
    await storeCachedDetails(details({ chapters: chapterRange(5, 1) }));
    jest.useFakeTimers();
    try {
      render(<MangaDetailScreen />);
      await act(async () => jest.advanceTimersByTimeAsync(3000));
      expect(row(5)).toBeTruthy();

      mockListRenders = 0;
      const getDownloaded =
        downloadStatusService.getDownloadedChapters as jest.Mock;
      getDownloaded.mockClear();
      for (let second = 0; second < 10; second += 1) {
        await act(async () => jest.advanceTimersByTimeAsync(1000));
      }
      expect(mockListRenders).toBe(0);
      expect(getDownloaded).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
