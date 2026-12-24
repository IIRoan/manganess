import { fireEvent, render, waitFor } from '@testing-library/react-native';
import * as DocumentPicker from 'expo-document-picker';
import DownloadsScreen from '../downloads';
import { chapterStorageService } from '@/services/chapterStorageService';
import { offlineCacheService } from '@/services/offlineCacheService';

const mockShowToast = jest.fn();
const mockFileText = jest.fn();

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: jest.fn() }),
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-file-system', () => ({
  File: jest.fn(() => ({ text: mockFileText })),
  Paths: {},
}));
jest.mock('@/utils/logger', () => ({
  logger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
}));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-sharing', () => ({}));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(),
  selectionAsync: jest.fn(),
  ImpactFeedbackStyle: { Light: 'light' },
}));
jest.mock('expo-linking', () => ({ createURL: () => '' }));
jest.mock('@/components/BackButton', () => () => null);
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
jest.mock('@/hooks/useMarkInteractive', () => ({
  useMarkInteractive: jest.fn(),
}));
jest.mock('@/hooks/useToast', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));
jest.mock('@/services/CacheImages', () => ({
  imageCache: { getCacheStats: jest.fn(async () => null) },
}));
jest.mock('@/services/chapterStorageService', () => ({
  chapterStorageService: {
    getDetailedStorageStats: jest.fn(),
    getDownloadedChapters: jest.fn(async () => ['1']),
    clearAllDownloads: jest.fn(async () => {}),
  },
}));
jest.mock('@/services/offlineCacheService', () => ({
  offlineCacheService: {
    getCachedMangaHeader: jest.fn(),
    getCacheStats: jest.fn(async () => null),
  },
}));

describe('downloads screen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (
      chapterStorageService.getDetailedStorageStats as jest.Mock
    ).mockResolvedValue({
      totalChapters: 3,
      storageBreakdown: {
        aaa1: { chapters: 1, totalSize: 10 },
        zzz9: { chapters: 1, totalSize: 20 },
        gone: { chapters: 1, totalSize: 5 },
      },
    });
    const titles: Record<string, string> = {
      aaa1: 'Vinland Saga',
      zzz9: 'Berserk',
    };
    (offlineCacheService.getCachedMangaHeader as jest.Mock).mockImplementation(
      async (id: string) => (titles[id] ? { title: titles[id] } : null)
    );
  });

  it('lists, sorts and finds downloads by title', async () => {
    const view = render(<DownloadsScreen />);
    await view.findByText('Vinland Saga');
    // Nothing is known about this one any more.
    expect(view.getByText('gone')).toBeTruthy();

    fireEvent.press(view.getByText('Name'));
    expect(
      view
        .getAllByText(/^(Vinland Saga|Berserk|gone)$/)
        .map((node) => node.props.children)
    ).toEqual(['Berserk', 'gone', 'Vinland Saga']);

    fireEvent.changeText(
      view.getByPlaceholderText('Search manga...'),
      'vinland'
    );
    expect(view.getByText('Vinland Saga')).toBeTruthy();
    expect(view.queryByText('Berserk')).toBeNull();
  });

  it('clears all downloads only after confirming', async () => {
    const view = render(<DownloadsScreen />);
    fireEvent.press(await view.findByText('Clear All Downloads'));
    fireEvent.press(view.getByText('Cancel'));
    expect(chapterStorageService.clearAllDownloads).not.toHaveBeenCalled();

    fireEvent.press(view.getByText('Clear All Downloads'));
    fireEvent.press(view.getByText('Delete All'));
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Cleared all downloads' })
      )
    );
    expect(chapterStorageService.clearAllDownloads).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another JSON file', async () => '{"hello":"world"}', /not a MangaNess/],
    ['a cut-off file', async () => '{"bookmarkKeys": [', /not a MangaNess/],
    [
      'a file it cannot open',
      async () => {
        throw new Error('Missing READ permission');
      },
      /Failed to read/,
    ],
  ])('refuses %s without asking to replace data', async (_, read, message) => {
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///backup.json' }],
    });
    mockFileText.mockImplementation(read);
    const view = render(<DownloadsScreen />);
    fireEvent.press(await view.findByText('Import App Data'));
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({
        message: expect.stringMatching(message),
        type: 'error',
      })
    );
    expect(view.queryByText('Import Data')).toBeNull();
  });
});
