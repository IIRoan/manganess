import AsyncStorage from '@react-native-async-storage/async-storage';
import { createEcosystem } from '@zedux/react';
import { Alert } from 'react-native';
import { bookmarkListAtom } from '@/atoms/bookmarkListAtom';
import {
  getAppSettings,
  importAppData,
  clearAppData,
  exportAppData,
  migrateToNewStorage,
  refreshMangaImages,
  setOnboardingCompleted,
} from '../settingsService';
import {
  getChapterLongPressAlertConfig,
  getMangaData,
  removeBookmark,
  replaceBookmark,
  saveBookmark,
  setMangaData,
  updateMangaData,
} from '../bookmarkService';
import { markChapterAsUnread } from '../readChapterService';
import { offlineCacheService } from '../offlineCacheService';
import { shouldSkipBackgroundNetworkRefresh } from '../mangaDetailLoadService';
import {
  detectLegacyStorageNeeds,
  runStartupMigration,
} from '../startupMigrationService';
import { saveMangaMapping } from '../mangaMappingService';
import type { BookmarkStatus } from '@/types';
import type { MangaData, MangaDetails } from '@/types/manga';

jest.mock('../offlineCacheService', () =>
  jest.requireActual('../offlineCacheService')
);
jest.mock('../anilistService', () => ({}));
jest.mock('../CacheImages', () => ({
  imageCache: { clearCache: jest.fn(), getCachedImagePath: jest.fn() },
}));
jest.mock('../mangaFireService', () => ({ fetchMangaDetails: jest.fn() }));
jest.mock('../mangaFireApi', () => ({
  searchTitles: jest.fn(),
  titleExists: jest.fn(),
  fetchTitleDetailsIfExists: jest.fn(),
}));

const { fetchMangaDetails } = require('../mangaFireService');
const { searchTitles, fetchTitleDetailsIfExists } = require('../mangaFireApi');

const manga = (id: string, overrides: Partial<MangaData> = {}): MangaData => ({
  id,
  title: `Title ${id}`,
  bannerImage: 'cover.jpg',
  bookmarkStatus: 'Reading',
  readChapters: ['1', '2'],
  lastReadChapter: '2',
  lastUpdated: 1000,
  ...overrides,
});

const storedKeys = async (): Promise<string[]> =>
  JSON.parse((await AsyncStorage.getItem('bookmarkKeys')) || '[]');

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  offlineCacheService.invalidateMemoryCache();
  searchTitles.mockResolvedValue([]);
  fetchTitleDetailsIfExists.mockResolvedValue(null);
  fetchMangaDetails.mockReset();
});

describe('unreadable settings', () => {
  it('can still finish onboarding when app_settings is corrupt', async () => {
    await AsyncStorage.setItem('app_settings', '{"theme":');
    await setOnboardingCompleted(true);
    expect((await getAppSettings()).onboardingCompleted).toBe(true);
  });
});

describe('backup import', () => {
  it.each([
    ['null', null],
    ['an array', []],
    ['an empty object', {}],
    ['some other JSON file', { name: 'package', version: '1.0.0' }],
    ['a broken bookmark index', { bookmarkKeys: 'oops', manga_a: manga('a') }],
  ])('keeps the library when the file is %s', async (_label, data) => {
    await setMangaData(manga('a'));
    await expect(importAppData(data as any)).rejects.toThrow();
    expect(await getMangaData('a')).toMatchObject({ readChapters: ['1', '2'] });
    expect(await storedKeys()).toEqual(['bookmark_a']);
  });

  it('keeps the library when writing the backup fails', async () => {
    await setMangaData(manga('a'));
    (AsyncStorage.multiSet as jest.Mock).mockRejectedValueOnce(
      new Error('database or disk is full')
    );
    await expect(
      importAppData({ bookmarkKeys: ['bookmark_b'], manga_b: manga('b') })
    ).rejects.toThrow('full');
    expect(await getMangaData('a')).not.toBeNull();
    expect(await storedKeys()).toEqual(['bookmark_a']);
  });

  it('round-trips an export and drops keys the backup does not have', async () => {
    await setMangaData(manga('a'));
    await AsyncStorage.setItem('search_history', '[{"query":"x"}]');
    const backup = JSON.parse(JSON.stringify(await exportAppData()));
    const before = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());

    await clearAppData();
    await setMangaData(manga('later'));
    await importAppData(backup);

    const after = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());
    const sort = (pairs: readonly (readonly [string, string | null])[]) =>
      [...pairs].sort(([a], [b]) => a.localeCompare(b));
    expect(sort(after)).toEqual(sort(before));
  });

  describe('things that belong to one phone', () => {
    const DEVICE_KEYS = [
      'anilist_auth',
      'download_queue',
      'download_manager_paused_contexts',
      'download_usage_stats',
      'image_cache_metadata',
    ];
    const setDevice = (value: string) =>
      AsyncStorage.multiSet(
        [...DEVICE_KEYS, 'chapter_downloads_metadata'].map((key) => [
          key,
          JSON.stringify({ from: value }),
        ])
      );
    const oldBackup = {
      bookmarkKeys: ['bookmark_a'],
      manga_a: manga('a'),
      ...Object.fromEntries(
        [...DEVICE_KEYS, 'chapter_downloads_metadata'].map((key) => [
          key,
          { from: 'other phone' },
        ])
      ),
    };

    it('leaves the AniList login and download bookkeeping out of a backup', async () => {
      await setMangaData(manga('a'));
      await setDevice('this phone');
      expect(Object.keys(await exportAppData()).sort()).toEqual([
        'bookmarkChanged',
        'bookmarkKeys',
        'manga_a',
      ]);
    });

    it('ignores them in older backups and keeps what this phone has', async () => {
      await setDevice('this phone');
      await importAppData(oldBackup);
      for (const key of DEVICE_KEYS) {
        expect([key, await AsyncStorage.getItem(key)]).toEqual([
          key,
          '{"from":"this phone"}',
        ]);
      }
      expect(await getMangaData('a')).not.toBeNull();
    });

    it('does not sign a fresh phone in with the login of a shared backup', async () => {
      await importAppData(oldBackup);
      expect(await AsyncStorage.getItem('anilist_auth')).toBeNull();
    });

    it('drops the download index, so it is rebuilt from the files on disk', async () => {
      await setDevice('this phone');
      await importAppData(oldBackup);
      expect(
        await AsyncStorage.getItem('chapter_downloads_metadata')
      ).toBeNull();
    });
  });

  it('tells the Bookmarks tab to reload after a clear', async () => {
    await setMangaData(manga('a'));
    await AsyncStorage.setItem('bookmarkChanged', 'false');
    await clearAppData();
    expect(await AsyncStorage.getItem('bookmarkChanged')).toBe('true');
  });

  it('does not write the old offline library back after a clear', async () => {
    const details = (id: string) =>
      ({ id, title: id, chapters: [{ number: '1' }] }) as MangaDetails;
    await offlineCacheService.cacheMangaDetails('old', details('old'));
    await clearAppData();
    await offlineCacheService.cacheMangaDetails('new', details('new'));
    expect(
      Object.keys(await offlineCacheService.getAllCachedMangaDetails())
    ).toEqual(['new']);
  });
});

describe('storage writes that fail', () => {
  it('reports a failed manga write instead of swallowing it', async () => {
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(
      new Error('database or disk is full')
    );
    await expect(setMangaData(manga('a'))).rejects.toThrow('full');
  });

  it('keeps the legacy bookmark when its migrated copy cannot be saved', async () => {
    await AsyncStorage.multiSet([
      ['bookmark_abc12', 'Reading'],
      ['title_abc12', 'Old'],
      ['manga_abc12_read_chapters', '["1","2"]'],
    ]);
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(
      new Error('database or disk is full')
    );
    await migrateToNewStorage();
    expect(await AsyncStorage.getItem('bookmark_abc12')).toBe('Reading');
    expect(await AsyncStorage.getItem('manga_abc12_read_chapters')).toBe(
      '["1","2"]'
    );
  });
});

describe('concurrent manga writers', () => {
  it('does not bring back a bookmark removed while another write is running', async () => {
    await setMangaData(manga('abc12'));
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const write = updateMangaData('abc12', async (current) => {
      await gate;
      return { ...current!, description: 'A new description' };
    });
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    await tick();
    const removal = removeBookmark('abc12', jest.fn(), jest.fn());
    await tick();
    release();
    await Promise.all([write, removal]);
    expect((await getMangaData('abc12'))?.bookmarkStatus).toBeNull();
    expect(await storedKeys()).toEqual([]);
  });

  it('keeps a chapter read, and the reading order, while covers refresh', async () => {
    await setMangaData(manga('abc12'));
    fetchMangaDetails.mockImplementation(async () => {
      await setMangaData(manga('abc12', { readChapters: ['1', '2', '3'] }));
      return { bannerImage: 'new.jpg' };
    });
    await refreshMangaImages();
    expect(await getMangaData('abc12')).toMatchObject({
      bannerImage: 'new.jpg',
      readChapters: ['1', '2', '3'],
      lastUpdated: 1000,
    });
  });
});

describe('removing a bookmark', () => {
  const progress = {
    readChapters: ['1', '2'],
    lastReadChapter: '2',
    downloadedChapters: ['1'],
    lastUpdated: 1000,
  };
  const listed = async (): Promise<string[]> => {
    const ecosystem = createEcosystem();
    const list = ecosystem.getInstance(bookmarkListAtom);
    await list.exports.refreshBookmarks();
    const ids = list.getState().bookmarks.map((bookmark) => bookmark.id);
    ecosystem.destroy();
    return ids;
  };
  const expectOnlyUnbookmarked = async () => {
    expect(await getMangaData('abc12')).toMatchObject({
      ...progress,
      bookmarkStatus: null,
    });
    expect(await storedKeys()).toEqual([]);
    expect(await listed()).toEqual([]);
  };

  beforeEach(() => setMangaData(manga('abc12', progress)));

  it('keeps reading progress and downloads', async () => {
    await removeBookmark('abc12', jest.fn(), jest.fn());
    await expectOnlyUnbookmarked();
  });

  it('keeps them when removed through the bookmark list too', async () => {
    const ecosystem = createEcosystem();
    const list = ecosystem.getInstance(bookmarkListAtom);
    await list.exports.refreshBookmarks();
    await list.exports.removeBookmark('abc12');
    expect(list.getState().bookmarks).toEqual([]);
    ecosystem.destroy();
    await expectOnlyUnbookmarked();
  });

  it('does not come back after a restart or a backup round trip', async () => {
    await removeBookmark('abc12', jest.fn(), jest.fn());
    await runStartupMigration();
    await expectOnlyUnbookmarked();
    const backup = JSON.parse(JSON.stringify(await exportAppData()));
    await clearAppData();
    await importAppData(backup);
    await runStartupMigration();
    await expectOnlyUnbookmarked();
  });

  it('does not come back when the app dies before the index is updated', async () => {
    await removeBookmark('abc12', jest.fn(), jest.fn());
    await AsyncStorage.setItem('bookmarkKeys', '["bookmark_abc12"]');
    expect(await listed()).toEqual([]);
  });

  it('does not come back under the new id when its link is replaced', async () => {
    await removeBookmark('abc12', jest.fn(), jest.fn());
    await expect(
      replaceBookmark('abc12', { id: 'new12', title: 'N', bannerImage: '' })
    ).rejects.toThrow('Original bookmark could not be found');
    expect(await storedKeys()).toEqual([]);
  });

  it('gives the progress back when bookmarked again', async () => {
    await removeBookmark('abc12', jest.fn(), jest.fn());
    await saveBookmark(
      'abc12',
      'Reading',
      { title: 'Title abc12', bannerImage: 'cover.jpg' },
      (await getMangaData('abc12'))?.readChapters ?? [],
      jest.fn(),
      jest.fn(),
      jest.fn()
    );
    expect(await getMangaData('abc12')).toMatchObject({
      bookmarkStatus: 'Reading',
      readChapters: ['1', '2'],
      downloadedChapters: ['1'],
    });
    expect(await listed()).toEqual(['abc12']);
  });
});

describe('marking chapters up to X as read', () => {
  it('works for a title that has no stored record yet', async () => {
    const setReadChapters = jest.fn();
    const onSuccess = jest.fn();
    const config = getChapterLongPressAlertConfig(
      false,
      '2',
      {
        title: 'Never opened',
        bannerImage: 'cover.jpg',
        chapters: [{ number: '3' }, { number: '2' }, { number: '1' }],
      },
      'fresh1',
      [],
      setReadChapters,
      onSuccess
    );
    await config!.options[1]!.onPress();

    expect(await getMangaData('fresh1')).toMatchObject({
      id: 'fresh1',
      title: 'Never opened',
      bookmarkStatus: null,
      readChapters: ['2', '1'],
      lastReadChapter: '2',
      totalChapters: 3,
    });
    expect(await storedKeys()).toEqual([]);
    expect(setReadChapters).toHaveBeenCalledWith(['2', '1']);
    expect(onSuccess).toHaveBeenCalledWith(2, '2');
  });
});

describe('changing the bookmark status before the screen knows all progress', () => {
  const details = {
    title: 'T',
    bannerImage: '',
    chapters: [{ number: '5' }, { number: '4' }],
  };
  const save = (
    status: BookmarkStatus,
    onScreen: string[],
    setReadChapters = jest.fn()
  ) =>
    saveBookmark(
      'abc12',
      status,
      details,
      onScreen,
      jest.fn(),
      jest.fn(),
      setReadChapters
    );
  const stored = async () => (await getMangaData('abc12'))!;

  beforeEach(async () => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await setMangaData(
      manga('abc12', {
        bookmarkStatus: null,
        readChapters: ['1', '2', '3'],
        lastReadChapter: '3',
      })
    );
  });

  it('keeps the stored progress', async () => {
    await save('Reading', []);
    expect(await stored()).toMatchObject({
      bookmarkStatus: 'Reading',
      readChapters: ['1', '2', '3'],
      lastReadChapter: '3',
    });
  });

  it('keeps a chapter that is read while the bookmark is being saved', async () => {
    const reading = updateMangaData('abc12', (existing) => ({
      ...existing!,
      readChapters: [...existing!.readChapters, '4'],
      lastReadChapter: '4',
    }));
    await Promise.all([reading, save('Reading', ['1', '2', '3'])]);
    expect((await stored()).readChapters).toEqual(['1', '2', '3', '4']);
  });

  it('does not bring back a chapter just marked unread', async () => {
    const unread = markChapterAsUnread('abc12', '3', []);
    await Promise.all([unread, save('Reading', ['1', '2'])]);
    expect(await stored()).toMatchObject({
      readChapters: ['1', '2'],
      lastReadChapter: '2',
    });
  });

  it('adds the loaded chapters when all are marked as read', async () => {
    const setReadChapters = jest.fn();
    await save('Read', [], setReadChapters);
    await (Alert.alert as jest.Mock).mock.calls[0][2][1].onPress();
    expect(await stored()).toMatchObject({
      bookmarkStatus: 'Read',
      readChapters: ['1', '2', '3', '5', '4'],
      lastReadChapter: '5',
    });
    expect(setReadChapters).toHaveBeenCalledWith(['1', '2', '3', '5', '4']);
  });

  it('keeps the stored progress when the user answers No', async () => {
    await save('Read', []);
    await (Alert.alert as jest.Mock).mock.calls[0][2][0].onPress();
    expect(await stored()).toMatchObject({
      bookmarkStatus: 'Read',
      readChapters: ['1', '2', '3'],
      lastReadChapter: '3',
    });
  });

  it('keeps the stored progress when marking up to a chapter', async () => {
    const config = getChapterLongPressAlertConfig(
      false,
      '4',
      details,
      'abc12',
      [],
      jest.fn()
    );
    await config!.options[1]!.onPress();
    expect((await stored()).readChapters).toEqual(['1', '2', '3', '4']);
  });
});

describe('chapters with a name instead of a number', () => {
  const details = {
    title: 'T',
    bannerImage: '',
    chapters: [{ number: 'Oneshot' }],
  };

  it('never stores NaN as the last read chapter', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const noop = jest.fn();
    await saveBookmark('one1', 'Read', details, [], noop, noop, noop);
    await alert.mock.calls[0]![2]![1]!.onPress!();
    expect((await getMangaData('one1'))?.lastReadChapter).toBe('Oneshot');

    await setMangaData(
      manga('one2', { readChapters: [], lastReadChapter: undefined as any })
    );
    const config = getChapterLongPressAlertConfig(
      false,
      'Oneshot',
      details,
      'one2',
      [],
      noop
    );
    await config!.options[1]!.onPress();
    expect(await getMangaData('one2')).toMatchObject({
      readChapters: ['Oneshot'],
      lastReadChapter: 'Oneshot',
    });
  });
});

describe('a read that fails while updating', () => {
  it('does not replace the stored progress with an empty record', async () => {
    await setMangaData(manga('abc12', { readChapters: ['1', '2', '3'] }));
    (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(
      new Error('database is locked')
    );
    await expect(
      updateMangaData('abc12', (existing) => ({
        ...(existing ?? manga('abc12', { readChapters: [] })),
        lastReadChapter: '4',
      }))
    ).rejects.toThrow('locked');
    expect((await getMangaData('abc12'))?.readChapters).toEqual([
      '1',
      '2',
      '3',
    ]);
  });
});

describe('bookmarking from a card, which has no chapter list', () => {
  const bookmarkFromCard = (id: string, status: BookmarkStatus) =>
    saveBookmark(
      id,
      status,
      { title: `Title ${id}`, bannerImage: 'cover.jpg', chapters: [] },
      [],
      jest.fn(),
      jest.fn(),
      jest.fn()
    );

  it('still lets the details screen fetch the chapters', async () => {
    await bookmarkFromCard('abc12', 'Reading');
    const cached = await offlineCacheService.getCachedMangaDetails('abc12');
    expect(shouldSkipBackgroundNetworkRefresh(cached?.cachedAt)).toBe(false);
  });

  it('keeps cached chapters and marks them as bookmarked', async () => {
    const chapters = [{ number: '1', title: 'One', date: '', url: '' }];
    await offlineCacheService.cacheMangaDetails('abc12', {
      title: 'Title abc12',
      chapters,
    } as unknown as MangaDetails);
    await bookmarkFromCard('abc12', 'Reading');
    expect(
      await offlineCacheService.getCachedMangaDetails('abc12')
    ).toMatchObject({ chapters: [{ number: '1' }], isBookmarked: true });
  });

  it('does not offer to mark chapters it cannot see as read', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await bookmarkFromCard('abc12', 'Read');
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('startup migration', () => {
  const match = (id: string, title: string) => ({
    id,
    title,
    link: `https://mangafire.to/title/${id}`,
    banner: 'new.jpg',
    imageUrl: 'new.jpg',
  });

  it('never treats AniList mappings as library entries', async () => {
    await setMangaData(manga('abc12'));
    await saveMangaMapping('abc12', 42, 'Title abc12');
    searchTitles.mockResolvedValue([match('abc12', 'Title abc12')]);

    await runStartupMigration();

    expect(await getMangaData('abc12')).toMatchObject({
      bookmarkStatus: 'Reading',
      readChapters: ['1', '2'],
    });
    expect(await AsyncStorage.getItem('manga_mapping_abc12')).not.toBeNull();
    expect(searchTitles).not.toHaveBeenCalled();
  });

  it('keeps bookmarks listed when MangaFire cannot be reached', async () => {
    await setMangaData(manga('one-piece'));
    searchTitles.mockRejectedValue(new Error('Network Error'));
    fetchTitleDetailsIfExists.mockRejectedValue(new Error('Network Error'));

    await runStartupMigration();
    await detectLegacyStorageNeeds();

    expect(await storedKeys()).toEqual(['bookmark_one-piece']);
    expect(await getMangaData('one-piece')).toMatchObject({
      readChapters: ['1', '2'],
    });
  });

  describe('while MangaFire is down', () => {
    const down = () => {
      searchTitles.mockRejectedValue(new Error('timeout'));
      fetchTitleDetailsIfExists.mockRejectedValue(new Error('timeout'));
      fetchMangaDetails.mockRejectedValue(new Error('timeout'));
    };
    const names = ['one', 'two', 'three', 'four', 'five', 'six'];
    const ids = names.map((name) => `${name}-piece`);

    it('gives up quickly and moves every bookmark over once it is back', async () => {
      for (const id of ids) await setMangaData(manga(id));
      down();
      await runStartupMigration();
      expect(fetchTitleDetailsIfExists.mock.calls.length).toBeLessThanOrEqual(
        3
      );

      fetchTitleDetailsIfExists.mockResolvedValue(null);
      searchTitles.mockResolvedValue(
        names.map((name, i) => ({
          ...match(`${i}${i}${i}${i}${i}`, name),
          link: `/title/${name}-piece.${i}${i}${i}${i}${i}`,
        }))
      );
      expect(await runStartupMigration()).toMatchObject({ idsRemapped: 6 });
    });

    it('does not keep the overlay up while old bookmarks are looked up', async () => {
      await AsyncStorage.multiSet(
        ids.map((id): [string, string] => [`bookmark_${id}`, 'Reading'])
      );
      down();
      let overlay: unknown = null;
      const lookupsUnderOverlay = jest.fn();
      const count = async () => {
        if (overlay) lookupsUnderOverlay();
        throw new Error('timeout');
      };
      fetchTitleDetailsIfExists.mockImplementation(count);
      fetchMangaDetails.mockImplementation(count);

      await runStartupMigration((progress) => {
        overlay = progress;
      });

      expect(lookupsUnderOverlay).toHaveBeenCalledTimes(1);
      expect((await storedKeys()).sort()).toEqual(
        ids.map((id) => `bookmark_${id}`).sort()
      );
    });
  });

  it('keeps an old-style bookmark that shows up after the migration finished', async () => {
    await AsyncStorage.setItem('startup_migration_completed_v1', 'true');
    await setMangaData(manga('one-piece'));
    await detectLegacyStorageNeeds();
    expect(await storedKeys()).toEqual(['bookmark_one-piece']);
  });

  it('retries a bookmark that could not be saved while others moved over', async () => {
    await setMangaData(manga('one-piece'));
    await setMangaData(manga('two-piece'));
    searchTitles.mockResolvedValue([
      { ...match('11111', 'One'), link: '/title/one-piece.11111' },
      { ...match('22222', 'Two'), link: '/title/two-piece.22222' },
    ]);
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(
      new Error('database or disk is full')
    );
    expect(await runStartupMigration()).toMatchObject({
      idsRemapped: 1,
      failures: 1,
    });

    await runStartupMigration();

    expect((await storedKeys()).sort()).toEqual([
      'bookmark_11111',
      'bookmark_22222',
    ]);
  });

  it('merges progress when an interrupted storage migration runs again', async () => {
    const legacy: [string, string][] = [
      ['bookmark_abc12', 'Reading'],
      ['title_abc12', 'Old'],
      ['manga_abc12_read_chapters', '["1","2"]'],
    ];
    await AsyncStorage.multiSet(legacy);
    (AsyncStorage.multiRemove as jest.Mock).mockRejectedValueOnce(
      new Error('interrupted')
    );
    await migrateToNewStorage();
    const migrated = (await getMangaData('abc12'))!;
    await setMangaData({
      ...migrated,
      bookmarkStatus: 'Read',
      readChapters: ['1', '2', '3'],
      lastReadChapter: '3',
    });

    await migrateToNewStorage();

    expect(await getMangaData('abc12')).toMatchObject({
      bookmarkStatus: 'Read',
      readChapters: ['1', '2', '3'],
      lastReadChapter: '3',
    });
    expect(await AsyncStorage.getItem('bookmark_abc12')).toBeNull();
  });

  it('checks a large, already migrated library without reading every entry', async () => {
    const ids = Array.from({ length: 500 }, (_, i) => `m${i}`);
    await AsyncStorage.multiSet([
      ['bookmarkKeys', JSON.stringify(ids.map((id) => `bookmark_${id}`))],
      ...ids.map((id): [string, string] => [
        `manga_${id}`,
        JSON.stringify(manga(id)),
      ]),
    ]);
    jest.clearAllMocks();

    expect((await detectLegacyStorageNeeds()).needsMigration).toBe(false);

    const calls =
      (AsyncStorage.getItem as jest.Mock).mock.calls.length +
      (AsyncStorage.getAllKeys as jest.Mock).mock.calls.length;
    expect(calls).toBeLessThanOrEqual(5);
    expect((await storedKeys()).length).toBe(500);
  });
});
