import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  act,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react-native';
import { FlatList, PanResponder, StatusBar } from 'react-native';
import ReadChapterScreen from '../[id]/chapter/[chapterNumber]';
import {
  fetchMangaDetails,
  loadOnlineChapterImages,
} from '@/services/mangaFireService';
import { getRecentlyReadManga } from '@/services/readChapterService';
import { chapterStorageService } from '@/services/chapterStorageService';
import type { MangaData, MangaDetails } from '@/types';

// Rendering the whole screen is slow on a busy machine.
configure({ asyncUtilTimeout: 8000 });
jest.setTimeout(30000);

const mockRouter = {
  push: jest.fn(),
  back: jest.fn(),
  replace: jest.fn(),
  setParams: jest.fn(),
  canGoBack: () => true,
};
let mockParams = { id: 'm1', chapterNumber: '1' };
let mockIsOffline = false;
let mockIsFocused = true;
let mockScreenRenders = 0;

jest.mock('expo-router', () => {
  const { useEffect } = require('react');
  return {
    useLocalSearchParams: () => mockParams,
    useRouter: () => mockRouter,
    usePathname: () => '/manga/m1/chapter/1',
    useFocusEffect: (callback: () => void | (() => void)) =>
      useEffect(
        () => (mockIsFocused ? callback() : undefined),
        [callback, mockIsFocused]
      ),
  };
});
jest.mock('expo-linking', () => ({ createURL: () => '' }));
jest.mock('@gorhom/bottom-sheet', () => ({
  __esModule: true,
  default: 'BottomSheet',
  BottomSheetScrollView: 'BottomSheetScrollView',
}));
jest.mock('react-native-svg', () => ({
  __esModule: true,
  default: 'Svg',
  Circle: 'Circle',
}));
jest.mock('expo-image', () => ({
  Image: { prefetch: jest.fn(async () => true) },
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => {
    mockScreenRenders += 1;
    return { top: 0, bottom: 0, left: 0, right: 0 };
  },
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark', accentColor: undefined }),
}));
jest.mock('@/hooks/useOffline', () => ({
  useOffline: () => ({ isOffline: mockIsOffline }),
}));
jest.mock('@/hooks/useMarkInteractive', () => ({
  useMarkInteractive: jest.fn(),
}));
jest.mock('@/components/ReaderSettingsSheet', () => 'ReaderSettingsSheet');
jest.mock('@/components/ChapterGuideOverlay', () => ({
  ChapterGuideOverlay: () => null,
  hasSeenChapterGuide: jest.fn(async () => true),
}));
jest.mock('@/components/ReaderRetryImage', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ source }: { source: { uri: string } }) => (
      <Text>{source.uri}</Text>
    ),
  };
});
jest.mock('@/services/mangaFireService', () => ({
  ...jest.requireActual('@/services/mangaFireService'),
  fetchMangaDetails: jest.fn(),
  loadOnlineChapterImages: jest.fn(),
}));

const mockFetchDetails = fetchMangaDetails as jest.Mock;
const mockLoadImages = loadOnlineChapterImages as jest.Mock;

const details: MangaDetails = {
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
  type: 'Manga',
  chapters: ['3', '2', '1'].map((number) => ({
    number,
    title: `Chapter ${number}`,
    date: '',
    url: `/chapter/${number}`,
  })),
};

const pages = (chapterNumber: string, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    pageNumber: index + 1,
    originalUrl: `https://img/${chapterNumber}/${index + 1}`,
    localPath: `https://img/${chapterNumber}/${index + 1}`,
    downloadStatus: 'completed',
  }));

const page = (chapterNumber: string, number: number) =>
  screen.getByText(`https://img/${chapterNumber}/${number}`);

const storeReaderProfile = (profile: Record<string, unknown>) =>
  AsyncStorage.setItem(
    'app_settings',
    JSON.stringify({ readerProfiles: { manga: profile, manhwa: profile } })
  );

const storedProgress = async (): Promise<MangaData | null> =>
  JSON.parse((await AsyncStorage.getItem('manga_m1')) ?? 'null');

const settle = (ms = 0) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockParams = { id: 'm1', chapterNumber: '1' };
  mockIsOffline = false;
  mockIsFocused = true;
  mockScreenRenders = 0;
  mockFetchDetails.mockImplementation(async () => details);
  mockLoadImages.mockImplementation(async (_id: string, number: string) =>
    pages(number, 3)
  );
});

// Let the 250 ms fades end before Jest removes its environment.
afterAll(() => new Promise((resolve) => setTimeout(resolve, 400)));

describe('chapter reader', () => {
  it('keeps the open chapter on screen when the connection drops', async () => {
    const view = render(<ReadChapterScreen />);
    await waitFor(() => expect(page('1', 1)).toBeTruthy());

    mockIsOffline = true;
    view.rerender(<ReadChapterScreen />);
    await settle(20);
    expect(page('1', 1)).toBeTruthy();

    mockIsOffline = false;
    view.rerender(<ReadChapterScreen />);
    await settle(20);
    expect(page('1', 1)).toBeTruthy();
    expect(mockLoadImages).toHaveBeenCalledTimes(1);
  });

  it('loads by itself once an offline reader is back online', async () => {
    mockIsOffline = true;
    const view = render(<ReadChapterScreen />);
    await waitFor(() =>
      expect(screen.getByText(/isn’t downloaded/)).toBeTruthy()
    );

    mockIsOffline = false;
    view.rerender(<ReadChapterScreen />);
    await waitFor(() => expect(page('1', 1)).toBeTruthy());
  });

  it('loads the reader settings once per open', async () => {
    render(<ReadChapterScreen />);
    await waitFor(() => expect(page('1', 1)).toBeTruthy());
    await settle(20);
    const reads = (AsyncStorage.getItem as jest.Mock).mock.calls.filter(
      ([key]) => key === 'app_settings'
    );
    // One read each for the reading mode and the display options.
    expect(reads).toHaveLength(2);
  });

  it('steps only through downloaded chapters while offline', async () => {
    const getDownloaded =
      chapterStorageService.getDownloadedChapters as jest.Mock;
    getDownloaded.mockResolvedValue(['1', '3']);
    const next = () => screen.getByLabelText('Next chapter');
    const previous = () => screen.getByLabelText('Previous chapter');
    const isDisabled = (button: ReturnType<typeof next>) =>
      button.props.accessibilityState?.disabled === true;
    try {
      // Chapter 1 is open online when the connection drops; 2 is not downloaded.
      const view = render(<ReadChapterScreen />);
      await waitFor(() => expect(page('1', 1)).toBeTruthy());
      mockIsOffline = true;
      view.rerender(<ReadChapterScreen />);
      await settle(20);
      expect(isDisabled(previous())).toBe(true);
      fireEvent.press(next());
      expect(mockRouter.setParams).toHaveBeenLastCalledWith({
        chapterNumber: '3',
      });

      // The current chapter keeps its place in between, also when not downloaded.
      mockIsOffline = false;
      mockParams = { id: 'm1', chapterNumber: '2' };
      view.rerender(<ReadChapterScreen />);
      await waitFor(() => expect(page('2', 1)).toBeTruthy());
      mockIsOffline = true;
      view.rerender(<ReadChapterScreen />);
      await settle(20);
      expect(isDisabled(next())).toBe(false);
      fireEvent.press(previous());
      expect(mockRouter.setParams).toHaveBeenLastCalledWith({
        chapterNumber: '1',
      });

      // Everything is reachable again as soon as the connection returns.
      mockIsOffline = false;
      mockParams = { id: 'm1', chapterNumber: '1' };
      view.rerender(<ReadChapterScreen />);
      await waitFor(() => expect(page('1', 1)).toBeTruthy());
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 600));
      });
      fireEvent.press(next());
      expect(mockRouter.setParams).toHaveBeenLastCalledWith({
        chapterNumber: '2',
      });
    } finally {
      getDownloaded.mockResolvedValue([]);
    }
  });

  it('stops at the last downloaded chapter while offline', async () => {
    const getDownloaded =
      chapterStorageService.getDownloadedChapters as jest.Mock;
    getDownloaded.mockResolvedValue(['1', '2']);
    try {
      mockParams = { id: 'm1', chapterNumber: '2' };
      const view = render(<ReadChapterScreen />);
      await waitFor(() => expect(page('2', 1)).toBeTruthy());
      mockIsOffline = true;
      view.rerender(<ReadChapterScreen />);
      await settle(20);
      fireEvent.press(screen.getByLabelText('Next chapter'));
      expect(mockRouter.setParams).not.toHaveBeenCalled();
    } finally {
      getDownloaded.mockResolvedValue([]);
    }
  });

  it('ignores a slow chapter that resolves after moving to the next one', async () => {
    let resolveSlow: (images: unknown) => void = () => {};
    mockLoadImages.mockImplementationOnce(
      () => new Promise((resolve) => (resolveSlow = resolve))
    );
    const view = render(<ReadChapterScreen />);
    await waitFor(() => expect(mockLoadImages).toHaveBeenCalledTimes(1));
    mockParams = { id: 'm1', chapterNumber: '2' };
    view.rerender(<ReadChapterScreen />);
    await waitFor(() => expect(page('2', 1)).toBeTruthy());

    await act(async () => resolveSlow(pages('1', 3)));
    expect(page('2', 1)).toBeTruthy();
    expect(screen.queryByText('https://img/1/1')).toBeNull();
  });

  it('refreshes title details once, not on every chapter change', async () => {
    const view = render(<ReadChapterScreen />);
    await waitFor(() => expect(page('1', 1)).toBeTruthy());
    for (const chapterNumber of ['2', '3']) {
      mockParams = { id: 'm1', chapterNumber };
      view.rerender(<ReadChapterScreen />);
      await waitFor(() => expect(page(chapterNumber, 1)).toBeTruthy());
    }
    await settle(20);
    expect(mockFetchDetails).toHaveBeenCalledTimes(1);
  });

  it('marks a one-page chapter as read in page mode', async () => {
    mockLoadImages.mockImplementation(async (_id: string, number: string) =>
      pages(number, 1)
    );
    const view = render(<ReadChapterScreen />);
    await waitFor(() => expect(page('1', 1)).toBeTruthy());
    await settle(20);
    expect((await storedProgress())?.readChapters).toEqual(['1']);

    // Moving on must only mark the next chapter once its own page is shown.
    mockLoadImages.mockImplementation(() => new Promise(() => {}));
    mockParams = { id: 'm1', chapterNumber: '2' };
    view.rerender(<ReadChapterScreen />);
    await settle(20);
    expect((await storedProgress())?.readChapters).toEqual(['1']);
  });

  it('lists a finished chapter under recently read without a bookmark', async () => {
    render(<ReadChapterScreen />);
    await waitFor(() => expect(page('1', 1)).toBeTruthy());

    act(() => {
      screen.UNSAFE_getByType(FlatList).props.onMomentumScrollEnd({
        nativeEvent: { contentOffset: { x: 100000 } },
      });
    });
    await settle(20);
    expect((await storedProgress())?.readChapters).toEqual(['1']);
    expect((await getRecentlyReadManga()).map((manga) => manga.id)).toEqual([
      'm1',
    ]);
  });

  it('keeps a sticky header after swiping the chapter list closed', async () => {
    await storeReaderProfile({ keepHeaderVisible: true });
    const createPanResponder = jest.spyOn(PanResponder, 'create');
    render(<ReadChapterScreen />);
    await waitFor(() => expect(page('1', 1)).toBeTruthy());
    fireEvent.press(screen.getByText('Test Manga'));
    expect(screen.getByText('Close')).toBeTruthy();

    jest.useFakeTimers();
    try {
      act(() => {
        createPanResponder.mock.calls[0]?.[0].onPanResponderRelease?.(
          {} as never,
          { dy: 100, vy: 1 } as never
        );
      });
      await act(async () => jest.advanceTimersByTimeAsync(5000));
    } finally {
      jest.useRealTimers();
    }
    expect(screen.queryByText('Close')).toBeNull();
    expect(screen.getByLabelText('Open reader settings')).toBeTruthy();
    fireEvent.press(screen.getByText('Test Manga'));
    expect(screen.getByText('Close')).toBeTruthy();
  });

  it('shows the title once it arrives for a manga it did not know', async () => {
    mockParams = { id: 'unknown1', chapterNumber: '1' };
    mockFetchDetails.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { ...details, id: 'unknown1' };
    });
    render(<ReadChapterScreen />);
    await waitFor(() => expect(page('1', 1)).toBeTruthy());
    expect(await screen.findByText('Test Manga')).toBeTruthy();
  });

  it('leaves the status bar alone once another screen is on top', async () => {
    const setHidden = jest.spyOn(StatusBar, 'setHidden');
    const view = render(<ReadChapterScreen />);
    await waitFor(() => expect(page('1', 1)).toBeTruthy());
    await screen.findByText('Test Manga');
    jest.useFakeTimers();
    try {
      // Closing the chapter list starts the timer that hides the controls.
      fireEvent.press(screen.getByText('Test Manga'));
      fireEvent.press(screen.getByText('Close'));
      mockIsFocused = false;
      view.rerender(<ReadChapterScreen />);
      setHidden.mockClear();
      await act(async () => jest.advanceTimersByTimeAsync(10000));
      expect(setHidden).not.toHaveBeenCalled();

      // The controls did hide by themselves meanwhile.
      mockIsFocused = true;
      view.rerender(<ReadChapterScreen />);
      expect(setHidden).toHaveBeenLastCalledWith(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not re-render while scrolling when no progress is shown', async () => {
    await storeReaderProfile({ readingMode: 'vertical' });
    mockLoadImages.mockImplementation(async (_id: string, number: string) =>
      pages(number, 10)
    );
    render(<ReadChapterScreen />);
    await waitFor(() => expect(page('1', 1)).toBeTruthy());
    await settle(20);

    mockScreenRenders = 0;
    const list = screen.UNSAFE_getByType(FlatList);
    for (let y = 0; y <= 2000; y += 50) {
      act(() =>
        list.props.onScroll({
          nativeEvent: {
            contentOffset: { y },
            layoutMeasurement: { height: 800 },
          },
        })
      );
    }
    expect(mockScreenRenders).toBe(0);
  });
});
