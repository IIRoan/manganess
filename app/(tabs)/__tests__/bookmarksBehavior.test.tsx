import { act, fireEvent, render } from '@testing-library/react-native';
import * as Reanimated from 'react-native-reanimated';
import { BackHandler, FlatList } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import BookmarksScreen from '../bookmarks';
import { getDefaultLayout } from '@/services/settingsService';
import { imageCache } from '@/services/CacheImages';
import { chapterStorageService } from '@/services/chapterStorageService';
import { checkMangaAvailability } from '@/services/mangaFireService';

const mockOpen = jest.fn();
let mockIsOffline = false;
let mockBookmarks: any[] = [];
const mockRefresh = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockOpen }),
  // Unlike a plain call per render, this runs cleanups like the real hook.
  useFocusEffect: (effect: () => void) =>
    require('react').useEffect(effect, [effect]),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ actualTheme: 'light' }),
}));
jest.mock('@/hooks/useOffline', () => ({
  useOffline: () => ({ isOffline: mockIsOffline }),
}));
jest.mock('@/hooks/useLibraryRefresh', () => ({
  useLibraryRefresh: jest.fn(),
}));
jest.mock('@/hooks/useBookmarks', () => ({
  useBookmarks: () => ({
    bookmarks: mockBookmarks,
    refreshBookmarks: mockRefresh,
  }),
}));
jest.mock('@/services/mangaFireService', () => ({
  checkMangaAvailability: jest.fn(),
}));
jest.mock('@/services/chapterStorageService', () => ({
  chapterStorageService: { getDownloadedChapters: jest.fn() },
}));
jest.mock('@/services/settingsService', () => ({
  getDefaultLayout: jest.fn(),
  setDefaultLayout: jest.fn(),
}));
jest.mock('@/services/CacheImages', () => ({
  imageCache: { getCachedImagePath: jest.fn() },
}));
jest.mock('@/components/Alert', () => () => null);
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
jest.mock('@/components/MangaCard', () => {
  const { TouchableOpacity } = require('react-native');
  return function MangaCard(props: any) {
    const { mangaId, title, onPress, onBookmarkChange } = props;
    return (
      <TouchableOpacity
        testID={`cover-${mangaId}`}
        accessibilityLabel={title}
        onPress={onPress}
        onLongPress={() => onBookmarkChange(mangaId, 'Reading')}
      />
    );
  };
});

const bookmark = (id: string) => ({
  id,
  title: `Manga ${id}`,
  bookmarkStatus: 'Reading',
  bannerImage: `${id}.jpg`,
  lastUpdated: 1,
  readChapters: [],
});
const library = (count: number) =>
  Array.from({ length: count }, (_, i) => bookmark(`m${i}`));

const screen = () => (
  <SafeAreaProvider
    initialMetrics={{
      frame: { x: 0, y: 0, width: 320, height: 640 },
      insets: { top: 0, left: 0, right: 0, bottom: 0 },
    }}
  >
    <BookmarksScreen />
  </SafeAreaProvider>
);
const settle = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });

describe('BookmarksScreen behavior', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
    mockIsOffline = false;
    mockBookmarks = library(2);
    mockRefresh.mockResolvedValue(undefined);
    (getDefaultLayout as jest.Mock).mockResolvedValue('list');
    (checkMangaAvailability as jest.Mock).mockResolvedValue('exists');
  });

  it('opens the manga when its cover is tapped in the list layout', async () => {
    const view = render(screen());
    await settle();
    fireEvent.press(view.getByTestId('cover-m0'));
    expect(mockOpen).toHaveBeenCalled();
    // The card names the manga in its long-press menu and toasts.
    expect(view.getByTestId('cover-m0').props.accessibilityLabel).toBe(
      'Manga m0'
    );
  });

  it('keeps the list on screen while a status change is saved', async () => {
    const view = render(screen());
    await settle();
    mockRefresh.mockReturnValue(new Promise(() => {}));
    fireEvent(view.getByTestId('cover-m0'), 'longPress');
    expect(view.queryByText('Loading...')).toBeNull();
  });

  it('flags a removed listing even though the library reloads meanwhile', async () => {
    const answers: ((status: string) => void)[] = [];
    (checkMangaAvailability as jest.Mock).mockImplementation(
      () => new Promise((resolve) => answers.push(resolve))
    );
    const view = render(screen());
    await settle();
    // refreshBookmarks always hands out a new array.
    mockBookmarks = library(2);
    view.rerender(screen());
    for (let i = 0; i < 4; i++) {
      answers.splice(0).forEach((resolve) => resolve('missing'));
      await settle();
    }
    expect(view.getByTestId('missing-bookmark-overlay-m0')).toBeTruthy();
    expect(view.getByTestId('missing-bookmark-overlay-m1')).toBeTruthy();
    expect(checkMangaAvailability).toHaveBeenCalledTimes(2);
  });

  it('stops checking listings when the site does not answer', async () => {
    mockBookmarks = library(50);
    (checkMangaAvailability as jest.Mock).mockResolvedValue('unknown');
    render(screen());
    await settle();
    await settle();
    await settle();
    expect(checkMangaAvailability).toHaveBeenCalledTimes(1);
  });

  it('shows the whole library when going back online beats the offline filter', async () => {
    let answer: (chapters: string[]) => void = () => {};
    (chapterStorageService.getDownloadedChapters as jest.Mock).mockReturnValue(
      new Promise((resolve) => (answer = resolve))
    );
    mockIsOffline = true;
    const view = render(screen());
    await settle();
    mockIsOffline = false;
    view.rerender(screen());
    await settle();
    answer([]);
    await settle();
    expect(view.queryByTestId('cover-m0')).toBeTruthy();
  });

  it('shows the tab highlight once every tab has a size, in any order', async () => {
    const view = render(screen());
    await settle();
    ['Read', 'On Hold', 'To Read', 'Reading'].forEach((title, i) => {
      expect(view.queryByTestId('tab-highlight')).toBeNull();
      fireEvent(view.getByText(title), 'layout', {
        nativeEvent: { layout: { x: (3 - i) * 100 + 4, width: 90 } },
      });
    });
    expect(view.getByTestId('tab-highlight')).toBeTruthy();
  });

  it('closes the sort menu, then the search, on Android Back', async () => {
    const handlers: (() => boolean | null | undefined)[] = [];
    jest
      .spyOn(BackHandler, 'addEventListener')
      .mockImplementation((_event, fn: any) => {
        handlers.push(fn);
        return {
          remove: () => void handlers.splice(handlers.indexOf(fn), 1),
        };
      });
    const back = async () => {
      let handled: boolean | null | undefined = false;
      act(() => {
        handled = handlers.at(-1)?.();
      });
      await settle();
      return handled ?? false;
    };
    const view = render(screen());
    await settle();
    expect(handlers).toHaveLength(0);
    fireEvent.press(view.getByTestId('bookmarks-toggle-search'));
    fireEvent.press(view.getByTestId('bookmarks-toggle-sort'));
    await settle();

    expect(await back()).toBe(true);
    expect(view.queryByText('Last Read (Recent)')).toBeNull();
    expect(view.getByLabelText('Close search')).toBeTruthy();
    expect(await back()).toBe(true);
    expect(view.getByLabelText('Search saved manga')).toBeTruthy();
    expect(await back()).toBe(false);
  });

  it('does not re-check every cover for each letter typed in the search', async () => {
    mockBookmarks = library(500);
    const view = render(screen());
    await settle();
    (imageCache.getCachedImagePath as jest.Mock).mockClear();
    fireEvent.changeText(
      view.getByPlaceholderText('Search saved manga'),
      'manga'
    );
    await settle();
    expect(imageCache.getCachedImagePath).not.toHaveBeenCalled();
  });

  it('does not make rows further down wait to fade in', async () => {
    const delay = jest.spyOn((Reanimated as any).FadeInDown, 'delay');
    const view = render(screen());
    await settle();
    const list = view.UNSAFE_getAllByType(FlatList)[0]!;
    delay.mockClear();
    list.props.renderItem({ item: mockItem, index: 200 });
    expect(delay.mock.calls[0]?.[0]).toBeLessThanOrEqual(300);
  });

  it('does not scroll the list to the top while panning within a section', async () => {
    const frames: (() => void)[] = [];
    jest
      .spyOn(Reanimated, 'useDerivedValue')
      .mockImplementation((update: any) => {
        frames.push(update);
        return { value: undefined } as any;
      });
    jest
      .spyOn(Reanimated, 'useAnimatedReaction')
      .mockImplementation((prepare: any, react: any) => {
        let previous: any = null;
        frames.push(() => {
          const next = prepare();
          react(next, previous);
          previous = next;
        });
      });
    const scroll = jest
      .spyOn(FlatList.prototype, 'scrollToOffset')
      .mockImplementation(() => {});
    render(screen());
    await settle();
    const frame = frames.at(-1)!;
    act(() => frame());
    scroll.mockClear();
    act(() => {
      frame();
      frame();
    });
    expect(scroll).not.toHaveBeenCalled();
  });
});

const mockItem = {
  id: 'm200',
  title: 'Manga m200',
  status: 'Reading',
  lastReadChapter: 'Not started',
  imageUrl: '',
};
