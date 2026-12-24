import { fireEvent, render, waitFor } from '@testing-library/react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import DownloadsScreen from '../downloads';
import { imageCache } from '@/services/CacheImages';
import { chapterStorageService } from '@/services/chapterStorageService';
import { offlineCacheService } from '@/services/offlineCacheService';
import * as settingsService from '@/services/settingsService';

const mockShowToast = jest.fn();
const mockPush = jest.fn();
const mockFileText = jest.fn();
const mockFileCreate = jest.fn();
const mockFileWrite = jest.fn();

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: mockPush }),
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-file-system', () => ({
  File: jest.fn(() => ({
    uri: 'file:///export.json',
    text: mockFileText,
    create: mockFileCreate,
    write: mockFileWrite,
  })),
  Paths: {},
}));
jest.mock('@/utils/logger', () => ({
  logger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
}));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => {}),
}));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(),
  selectionAsync: jest.fn(),
  ImpactFeedbackStyle: { Light: 'light' },
}));
jest.mock('expo-linking', () => ({ createURL: () => '' }));
jest.mock('@/components/BackButton', () => () => null);
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark', actualTheme: 'dark' }),
}));
jest.mock('@/hooks/useMarkInteractive', () => ({
  useMarkInteractive: jest.fn(),
}));
jest.mock('@/hooks/useToast', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));
jest.mock('@/services/CacheImages', () => ({
  imageCache: {
    getCacheStats: jest.fn(async () => null),
    clearCache: jest.fn(async () => {}),
  },
}));
jest.mock('@/services/chapterStorageService', () => ({
  chapterStorageService: {
    getDetailedStorageStats: jest.fn(),
    getDownloadedChapters: jest.fn(async () => ['1']),
    clearAllDownloads: jest.fn(async () => {}),
    deleteChapter: jest.fn(async () => {}),
  },
}));
jest.mock('@/services/offlineCacheService', () => ({
  offlineCacheService: {
    getCachedMangaHeader: jest.fn(),
    getCachedMangaDetails: jest.fn(async () => null),
    getCacheStats: jest.fn(async () => null),
    clearAllCache: jest.fn(async () => {}),
  },
}));
jest.mock('@/services/settingsService', () => ({
  ...jest.requireActual('@/services/settingsService'),
  exportAppData: jest.fn(),
  importAppData: jest.fn(),
  clearAppData: jest.fn(),
  refreshMangaImages: jest.fn(),
  migrateToNewStorage: jest.fn(),
}));

const settings = jest.mocked(settingsService);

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

  const expectToast = (message: string | RegExp, type: string) =>
    waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({
          message:
            typeof message === 'string'
              ? message
              : expect.stringMatching(message),
          type,
        })
      )
    );

  it('clears the search and opens a title', async () => {
    const view = render(<DownloadsScreen />);
    await view.findByText('Vinland Saga');
    const search = view.getByPlaceholderText('Search manga...');
    fireEvent.changeText(search, 'nothing like this');
    expect(view.getByText('No results found')).toBeTruthy();

    fireEvent.press(view.getByLabelText('Clear search'));
    fireEvent.press(view.getByText('Vinland Saga'));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mockPush.mock.calls[0])).toContain('aaa1');
  });

  it('says so when the downloads cannot be read', async () => {
    (
      chapterStorageService.getDetailedStorageStats as jest.Mock
    ).mockRejectedValue(new Error('disk'));
    const view = render(<DownloadsScreen />);
    await expectToast('Failed to load downloads', 'error');
    expect(await view.findByText('No downloads yet')).toBeTruthy();
  });

  describe('deleting one title', () => {
    // Largest first: Berserk, Vinland Saga, gone.
    const deleteBerserk = async (view: ReturnType<typeof render>) => {
      await view.findByText('Berserk');
      fireEvent.press(view.getAllByText('Delete')[0]!);
      // The dialog's own button comes after the ones in the list.
      fireEvent.press(view.getAllByText('Delete').at(-1)!);
    };

    it('deletes every chapter of that title only and reloads the list', async () => {
      (
        chapterStorageService.getDownloadedChapters as jest.Mock
      ).mockImplementation(async (id: string) =>
        id === 'zzz9' ? ['1', '2.5'] : ['1']
      );
      (
        chapterStorageService.getDetailedStorageStats as jest.Mock
      ).mockResolvedValueOnce({
        totalChapters: 3,
        storageBreakdown: {
          aaa1: { chapters: 1, totalSize: 10 },
          zzz9: { chapters: 2, totalSize: 20 },
        },
      });
      (
        chapterStorageService.getDetailedStorageStats as jest.Mock
      ).mockResolvedValue({
        totalChapters: 1,
        storageBreakdown: { aaa1: { chapters: 1, totalSize: 10 } },
      });
      const view = render(<DownloadsScreen />);
      await deleteBerserk(view);
      await expectToast('Deleted 2 chapters', 'success');
      expect(
        (chapterStorageService.deleteChapter as jest.Mock).mock.calls
      ).toEqual([
        ['zzz9', '1'],
        ['zzz9', '2.5'],
      ]);
      expect(view.queryByText('Berserk')).toBeNull();
      expect(view.getByText('Vinland Saga')).toBeTruthy();
    });

    it('reports a failure and lets the user try again', async () => {
      (chapterStorageService.deleteChapter as jest.Mock).mockRejectedValueOnce(
        new Error('disk')
      );
      const view = render(<DownloadsScreen />);
      await deleteBerserk(view);
      await expectToast('Failed to delete chapters', 'error');
      expect(mockShowToast).toHaveBeenCalledTimes(1);

      await waitFor(() =>
        expect(view.getAllByText('Delete').length).toBeGreaterThanOrEqual(3)
      );
      await deleteBerserk(view);
      await expectToast('Deleted 1 chapter', 'success');
    });
  });

  it('reports a failed Clear All and shows the list again', async () => {
    (
      chapterStorageService.clearAllDownloads as jest.Mock
    ).mockRejectedValueOnce(new Error('disk'));
    const view = render(<DownloadsScreen />);
    fireEvent.press(await view.findByText('Clear All Downloads'));
    fireEvent.press(view.getByText('Delete All'));
    await expectToast('Failed to clear downloads', 'error');
    expect(await view.findByText('Vinland Saga')).toBeTruthy();
  });

  it.each([
    ['Clear Search Cache', 'search', 'Search cache'],
    ['Clear Manga Cache', 'manga', 'Manga cache'],
    ['Clear All Image Cache', undefined, 'All image cache'],
  ])('%s clears only that cache', async (button, context, name) => {
    const view = render(<DownloadsScreen />);
    fireEvent.press(await view.findByText(button));
    fireEvent.press(view.getByText('Clear'));
    await expectToast(`${name} cleared successfully`, 'success');
    expect((imageCache.clearCache as jest.Mock).mock.calls).toEqual([
      [context],
    ]);

    (imageCache.clearCache as jest.Mock).mockRejectedValueOnce(
      new Error('disk')
    );
    fireEvent.press(view.getByText(button));
    fireEvent.press(view.getByText('Clear'));
    await expectToast(`Failed to clear ${name.toLowerCase()}`, 'error');
  });

  it('refreshes the image cache numbers', async () => {
    const view = render(<DownloadsScreen />);
    await view.findByText('Refresh Cache Stats');
    (imageCache.getCacheStats as jest.Mock).mockResolvedValueOnce({
      totalSize: 2048,
      totalFiles: 77,
      mangaCount: 5,
      searchCount: 6,
      oldestEntry: 1,
    });
    fireEvent.press(view.getByText('Refresh Cache Stats'));
    expect(await view.findByText('77')).toBeTruthy();
    expect(view.getByText('2 KB')).toBeTruthy();
  });

  it('clears the offline cache after confirming, and reports a failure', async () => {
    const view = render(<DownloadsScreen />);
    fireEvent.press(await view.findByText('Clear Offline Cache'));
    expect(offlineCacheService.clearAllCache).not.toHaveBeenCalled();
    fireEvent.press(view.getByText('Clear'));
    await expectToast('Offline cache cleared', 'success');

    (offlineCacheService.clearAllCache as jest.Mock).mockRejectedValueOnce(
      new Error('disk')
    );
    fireEvent.press(view.getAllByText('Clear Offline Cache')[0]!);
    fireEvent.press(view.getByText('Clear'));
    await expectToast('Failed to clear offline cache', 'error');
  });

  it('exports the data to a file and offers to share it', async () => {
    const data = { bookmarkKeys: ['bookmark_1'] };
    settings.exportAppData.mockResolvedValue(data as never);
    // Exporting twice on one day finds the file already there.
    mockFileCreate.mockImplementationOnce(() => {
      throw new Error('exists');
    });
    const view = render(<DownloadsScreen />);
    fireEvent.press(await view.findByText('Export App Data'));
    await waitFor(() =>
      expect(Sharing.shareAsync).toHaveBeenCalledWith(
        'file:///export.json',
        expect.anything()
      )
    );
    expect(JSON.parse(mockFileWrite.mock.calls[0][0])).toEqual(data);
    await expectToast('Data exported successfully', 'success');
  });

  it('reports a failed export', async () => {
    settings.exportAppData.mockResolvedValue({} as never);
    mockFileWrite.mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    const view = render(<DownloadsScreen />);
    fireEvent.press(await view.findByText('Export App Data'));
    await expectToast('Failed to export data', 'error');
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
  });

  describe('importing a backup', () => {
    const backup = { bookmarkKeys: [], readChapters: {} };
    const pick = async (view: ReturnType<typeof render>) => {
      fireEvent.press(await view.findByText('Import App Data'));
      await view.findByText('Import Data');
    };

    beforeEach(() => {
      (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValue({
        canceled: false,
        assets: [{ uri: 'file:///backup.json' }],
      });
      mockFileText.mockImplementation(async () => JSON.stringify(backup));
      settings.importAppData.mockResolvedValue(undefined as never);
    });

    it('replaces the data only after confirming', async () => {
      const view = render(<DownloadsScreen />);
      await pick(view);
      fireEvent.press(view.getByText('Cancel'));
      expect(settings.importAppData).not.toHaveBeenCalled();

      await pick(view);
      fireEvent.press(view.getByText('Import'));
      await expectToast('Data imported! Please restart the app', 'success');
      expect(settings.importAppData.mock.calls).toEqual([[backup]]);
    });

    it('reports a failed import', async () => {
      settings.importAppData.mockRejectedValueOnce(new Error('disk'));
      const view = render(<DownloadsScreen />);
      await pick(view);
      fireEvent.press(view.getByText('Import'));
      await expectToast('Failed to import data', 'error');
    });

    it('does nothing when no file is chosen', async () => {
      (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValue({
        canceled: true,
      });
      const view = render(<DownloadsScreen />);
      fireEvent.press(await view.findByText('Import App Data'));
      await waitFor(() =>
        expect(DocumentPicker.getDocumentAsync).toHaveBeenCalled()
      );
      expect(mockFileText).not.toHaveBeenCalled();
      expect(mockShowToast).not.toHaveBeenCalled();
    });
  });

  it('clears the app data after confirming, and reports a failure', async () => {
    const view = render(<DownloadsScreen />);
    fireEvent.press(await view.findByText('Clear App Data'));
    expect(settings.clearAppData).not.toHaveBeenCalled();
    fireEvent.press(view.getByText('Clear'));
    await expectToast('All app data has been cleared', 'success');

    settings.clearAppData.mockRejectedValueOnce(new Error('disk'));
    fireEvent.press(view.getAllByText('Clear App Data')[0]!);
    fireEvent.press(view.getByText('Clear'));
    await expectToast('Failed to clear app data', 'error');
  });

  it.each([
    ['Refresh Manga Images', 'refreshMangaImages', /refresh manga images/],
    ['Migrate Storage Format', 'migrateToNewStorage', /migrate data/],
  ] as const)('%s reports the outcome', async (button, action, failure) => {
    settings[action].mockResolvedValueOnce({ success: true, message: 'Done' });
    settings[action].mockResolvedValueOnce({ success: false, message: 'Some' });
    settings[action].mockRejectedValueOnce(new Error('disk'));
    const view = render(<DownloadsScreen />);
    fireEvent.press(await view.findByText(button));
    await expectToast('Done', 'success');
    fireEvent.press(await view.findByText(button));
    await expectToast('Some', 'warning');
    fireEvent.press(await view.findByText(button));
    await expectToast(failure, 'error');
  });
});
