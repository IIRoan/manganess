import { act, fireEvent, render } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import MangaSearchScreen from '../mangasearch';
import { searchManga } from '@/services/mangaFireService';
import { getLastReadChapters } from '@/services/readChapterService';
import { getSearchHistory } from '@/services/searchHistoryService';

const mockSetParams = jest.fn();
const mockSkeletonMounted = jest.fn();
let mockParams: Record<string, string> = {};
let mockIsFocused = true;

jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: jest.fn(), push: jest.fn() }),
  useNavigation: () => ({
    setParams: mockSetParams,
    isFocused: () => mockIsFocused,
  }),
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
  // Runs on focus, cleans up on blur, like the real hook.
  useFocusEffect: (effect: () => (() => void) | undefined) =>
    require('react').useEffect(
      () => (mockIsFocused ? effect() : undefined),
      [effect, mockIsFocused]
    ),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ actualTheme: 'light' }),
}));
jest.mock('@/hooks/useOffline', () => ({
  useOffline: () => ({ isOffline: false }),
}));
jest.mock('@/hooks/useDebounce', () => ({ useDebounce: (v: string) => v }));
jest.mock('@/hooks/useToast', () => ({
  useToast: () => ({ showToast: jest.fn() }),
}));
jest.mock('@/services/searchHistoryService', () => ({
  getSearchHistory: jest.fn(),
  addSearchHistoryItem: jest.fn(),
}));
jest.mock('@/services/settingsService', () => ({
  getDefaultLayout: jest.fn(async () => 'list'),
}));
jest.mock('@/services/mangaFireService', () => ({ searchManga: jest.fn() }));
jest.mock('@/services/readChapterService', () => ({
  getLastReadChapters: jest.fn(),
}));
jest.mock('@/services/bookmarkService', () => ({}));
jest.mock('@/utils/haptics', () => ({ hapticFeedback: {} }));
jest.mock('@/utils/logger', () => ({
  logger: () => ({ error: jest.fn() }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
jest.mock('@/components/Alert', () => () => null);
jest.mock('@/components/MangaCard', () => () => null);
jest.mock('@/components/SearchSkeleton', () => () => {
  require('react').useEffect(() => mockSkeletonMounted(), []);
  return null;
});

const item = (title: string) => ({ id: title, title, banner: '', link: '' });
const screen = () => (
  <SafeAreaProvider
    initialMetrics={{
      frame: { x: 0, y: 0, width: 320, height: 640 },
      insets: { top: 0, left: 0, right: 0, bottom: 0 },
    }}
  >
    <MangaSearchScreen />
  </SafeAreaProvider>
);
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
const open = async () => {
  const view = render(screen());
  await settle();
  const type = (text: string) =>
    fireEvent.changeText(
      view.getByPlaceholderText('Search by title, author...'),
      text
    );
  return { ...view, type };
};
const deferred = () => {
  let resolve: (value: unknown) => void = () => {};
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

describe('MangaSearchScreen behavior', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = {};
    mockIsFocused = true;
    (getSearchHistory as jest.Mock).mockResolvedValue([]);
    (getLastReadChapters as jest.Mock).mockResolvedValue({});
  });

  it.each(['', 'na'])(
    'ignores a slow answer once the query is cut down to "%s"',
    async (shorter) => {
      const answer = deferred();
      (searchManga as jest.Mock).mockReturnValue(answer.promise);
      const view = await open();
      view.type('naruto');
      view.type(shorter);
      answer.resolve([item('Naruto')]);
      await settle();
      expect(view.queryByText('Naruto')).toBeNull();
      expect(view.UNSAFE_queryByType('ActivityIndicator' as any)).toBeNull();
    }
  );

  it('says so when a search fails, instead of keeping the old results', async () => {
    (searchManga as jest.Mock).mockResolvedValueOnce([item('Naruto')]);
    const view = await open();
    view.type('naruto');
    await settle();
    expect(view.getByText('Naruto')).toBeTruthy();

    (searchManga as jest.Mock).mockRejectedValueOnce(new Error('timeout'));
    view.type('bleach');
    await settle();
    expect(view.queryByText('Naruto')).toBeNull();

    (searchManga as jest.Mock).mockResolvedValueOnce([item('Bleach')]);
    fireEvent.press(view.getByText('Try Again'));
    await settle();
    expect(view.getByText('Bleach')).toBeTruthy();
  });

  it('gives the search bar its own space above the results', async () => {
    const view = await open();
    // Anything positioned absolutely covers the first result.
    for (
      let node = view.getByPlaceholderText('Search by title, author...').parent;
      node;
      node = node.parent
    ) {
      expect(StyleSheet.flatten(node.props.style)?.position).not.toBe(
        'absolute'
      );
    }
  });

  it('shows progress only for started manga and refreshes it on return', async () => {
    (searchManga as jest.Mock).mockResolvedValue([item('Naruto')]);
    (getLastReadChapters as jest.Mock).mockResolvedValue({
      Naruto: 'Not started',
    });
    const view = await open();
    view.type('naruto');
    await settle();
    expect(view.queryByText('Not started')).toBeNull();

    mockIsFocused = false;
    view.rerender(screen());
    (getLastReadChapters as jest.Mock).mockResolvedValue({
      Naruto: 'Chapter 5',
    });
    mockIsFocused = true;
    view.rerender(screen());
    await settle();
    expect(view.getByText('Chapter 5')).toBeTruthy();
  });

  it('does not restart the loading skeleton on every letter', async () => {
    (searchManga as jest.Mock).mockReturnValue(deferred().promise);
    const view = await open();
    for (const text of ['nar', 'naru', 'narut', 'naruto']) view.type(text);
    expect(mockSkeletonMounted).toHaveBeenCalledTimes(1);
  });

  it('leaves "replace this bookmark" mode when the user leaves the tab', async () => {
    mockParams = {
      query: 'Naruto',
      replacementSourceId: 'old',
      replacementSourceTitle: 'Naruto',
    };
    (searchManga as jest.Mock).mockResolvedValue([]);
    const view = await open();
    expect(mockSetParams).not.toHaveBeenCalled();
    mockIsFocused = false;
    view.rerender(screen());
    expect(mockSetParams).toHaveBeenCalledWith({
      query: undefined,
      replacementSourceId: undefined,
      replacementSourceTitle: undefined,
    });
  });
});
