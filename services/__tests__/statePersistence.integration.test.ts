import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  atom,
  api,
  createEcosystem,
  injectEffect,
  injectStore,
} from '@zedux/react';
import { settingsAtom } from '@/atoms/settingsAtom';
import { bookmarkListAtom } from '@/atoms/bookmarkListAtom';
import { asyncStoragePlugin } from '@/atoms/plugins/asyncStoragePlugin';
import {
  getReaderProfile,
  patchReaderProfile,
  setDefaultLayout,
} from '../settingsService';
import {
  getMangaData,
  setMangaData,
  removeBookmarkKeyFromIndex,
} from '../bookmarkService';
import { markChapterAsRead } from '../mangaFireService';
import type { MangaData } from '@/types/manga';

jest.mock('../anilistService', () => ({}));

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const manga = (id: string): MangaData => ({
  id,
  title: id,
  bannerImage: 'cover.jpg',
  bookmarkStatus: 'Reading',
  readChapters: ['1'],
  lastUpdated: 0,
});

describe('shared persistence integration', () => {
  let ecosystem: ReturnType<typeof createEcosystem>;
  beforeEach(async () => {
    await AsyncStorage.clear();
    ecosystem = createEcosystem();
  });
  afterEach(() => {
    ecosystem.destroy();
  });

  it('preserves reader preferences and layout when theme changes', async () => {
    const settings = ecosystem.getInstance(settingsAtom);
    await flush();
    await patchReaderProfile('manga', { readerDimPercent: 50 });
    await setDefaultLayout('grid');
    await settings.exports.updateSettings({ theme: 'dark' });
    expect(await getReaderProfile('manga')).toMatchObject({
      readerDimPercent: 50,
    });
    expect(settings.getState()).toMatchObject({
      theme: 'dark',
      defaultLayout: 'grid',
    });
  });

  it('keeps manhwa defaults when the first saved setting is unrelated to reading', async () => {
    const settings = ecosystem.getInstance(settingsAtom);
    await flush();
    await settings.exports.updateSettings({ theme: 'dark' });
    await setDefaultLayout('grid');
    expect(await getReaderProfile('manhwa')).toMatchObject({
      readingMode: 'vertical',
      readerImageFit: 'width',
    });
  });

  it('merges concurrent updates from both reader profiles and the settings atom', async () => {
    const settings = ecosystem.getInstance(settingsAtom);
    await flush();
    await Promise.all([
      patchReaderProfile('manga', { readerDimPercent: 30 }),
      patchReaderProfile('manhwa', { readerBackground: 'black' }),
      settings.exports.updateSettings({ theme: 'dark' }),
    ]);
    expect(await getReaderProfile('manga')).toMatchObject({
      readerDimPercent: 30,
    });
    expect(await getReaderProfile('manhwa')).toMatchObject({
      readerBackground: 'black',
    });
    expect(settings.getState().theme).toBe('dark');
  });

  it('keeps both concurrent chapter-read updates', async () => {
    await setMangaData(manga('reading'));
    await Promise.all([
      markChapterAsRead('reading', '2', 'Example'),
      markChapterAsRead('reading', '3', 'Example'),
    ]);
    expect((await getMangaData('reading'))?.readChapters).toEqual([
      '1',
      '2',
      '3',
    ]);
  });

  it('keeps index entries from concurrent service and atom bookmark writes', async () => {
    const bookmarks = ecosystem.getInstance(bookmarkListAtom);
    await flush();
    await Promise.all([
      setMangaData(manga('a')),
      setMangaData(manga('b')),
      bookmarks.exports.addBookmark(manga('c')),
    ]);
    expect(JSON.parse((await AsyncStorage.getItem('bookmarkKeys'))!)).toEqual(
      expect.arrayContaining(['bookmark_a', 'bookmark_b', 'bookmark_c'])
    );
    await Promise.all([
      removeBookmarkKeyFromIndex('a'),
      setMangaData(manga('d')),
    ]);
    await bookmarks.exports.refreshBookmarks();
    expect(bookmarks.getState().bookmarkKeys.sort()).toEqual([
      'bookmark_b',
      'bookmark_c',
      'bookmark_d',
    ]);
  });

  it('unsubscribes real Zedux stores without throwing during teardown', async () => {
    const persisted = atom('persistenceCleanup', () => {
      const store = injectStore({ value: 0 });
      injectEffect(
        () => asyncStoragePlugin({ key: 'cleanup_test' })(store),
        []
      );
      return api(store);
    });
    ecosystem.getInstance(persisted);
    await flush();
    expect(() => ecosystem.destroy()).not.toThrow();
    ecosystem = createEcosystem();
  });
});
