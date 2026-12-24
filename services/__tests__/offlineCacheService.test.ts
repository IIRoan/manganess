import AsyncStorage from '@react-native-async-storage/async-storage';

// Note: offlineCacheService is mocked in jest.setup.ts
// This test file tests the ACTUAL implementation, so we need to unmock it
jest.unmock('@/services/offlineCacheService');

// Mock the image cache
jest.mock('@/services/CacheImages', () => ({
  imageCache: {
    getCachedImagePath: jest.fn().mockResolvedValue('/cached/path/image.jpg'),
  },
}));

jest.mock('@/services/chapterStorageService', () => ({
  chapterStorageService: {
    getDownloadedChaptersCount: jest.fn(async () => 0),
  },
}));

jest.mock('@/utils/logger', () => ({
  logger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

import { offlineCacheService } from '../offlineCacheService';
import { chapterStorageService } from '../chapterStorageService';
import type { MangaDetails } from '@/types';

describe('offlineCacheService', () => {
  const mockMangaDetails: MangaDetails = {
    id: 'manga-1',
    title: 'Test Manga',
    alternativeTitle: 'Test Manga Alt',
    bannerImage: 'https://example.com/banner.jpg',
    description: 'A test manga description',
    status: 'Ongoing',
    author: ['Test Author'],
    published: '2024',
    genres: ['Action', 'Adventure'],
    rating: '4.5',
    reviewCount: '100',
    chapters: [
      { number: '1', title: 'Chapter 1', url: '/ch/1', date: '2024-01-01' },
      { number: '2', title: 'Chapter 2', url: '/ch/2', date: '2024-01-02' },
    ],
  };

  beforeEach(async () => {
    await AsyncStorage.clear();
    offlineCacheService.invalidateMemoryCache();
    jest.clearAllMocks();
  });

  describe('Manga Details Caching', () => {
    it('caches manga details', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );

      const cached = await offlineCacheService.getCachedMangaDetails('manga-1');

      expect(cached).not.toBeNull();
      expect(cached?.title).toBe('Test Manga');
      expect(cached?.isBookmarked).toBe(true);
      expect(cached?.cachedAt).toBeDefined();
    });

    it('refreshes cachedAt when the merged payload is otherwise unchanged', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      try {
        await offlineCacheService.cacheMangaDetails(
          'manga-1',
          mockMangaDetails,
          true
        );
        const first =
          await offlineCacheService.getCachedMangaDetails('manga-1');

        jest.setSystemTime(new Date('2026-01-01T00:01:00.000Z'));
        await offlineCacheService.cacheMangaDetails(
          'manga-1',
          mockMangaDetails,
          true
        );
        const second =
          await offlineCacheService.getCachedMangaDetails('manga-1');

        expect(second?.cachedAt).toBeGreaterThan(first?.cachedAt ?? 0);
        expect(second?.title).toBe('Test Manga');
        expect(second?.chapters[0]?.url).toBe('/ch/1');
      } finally {
        jest.useRealTimers();
      }
    });

    it('writes healed chapter URLs even when the list length is unchanged', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );

      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        {
          ...mockMangaDetails,
          chapters: [
            { ...mockMangaDetails.chapters[0]!, url: '/chapter/999' },
            mockMangaDetails.chapters[1]!,
          ],
        },
        true
      );

      const cached = await offlineCacheService.getCachedMangaDetails('manga-1');
      expect(cached?.chapters[0]?.url).toBe('/chapter/999');
    });

    it('persists complete chapter pagination and refuses page-1 incomplete overwrites', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        {
          ...mockMangaDetails,
          chapters: Array.from({ length: 120 }, (_, i) => ({
            number: String(120 - i),
            title: `Chapter ${120 - i}`,
            date: '',
            url: `/ch/${120 - i}`,
          })),
          totalChapters: 2432,
          chapterPagination: {
            hasMore: false,
            nextPage: 42,
            lastPage: 41,
          },
        },
        false
      );

      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        {
          ...mockMangaDetails,
          chapters: mockMangaDetails.chapters,
          totalChapters: 2432,
          chapterPagination: {
            hasMore: true,
            nextPage: 2,
            lastPage: 41,
          },
        },
        false
      );

      const cached = await offlineCacheService.getCachedMangaDetails('manga-1');
      expect(cached?.chapterPagination).toEqual({
        hasMore: false,
        nextPage: 42,
        lastPage: 41,
      });
      expect(cached?.chapters).toHaveLength(120);
    });

    it('allows reopening a crawl when a sealed cache skips early chapters', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        {
          ...mockMangaDetails,
          chapters: Array.from({ length: 51 }, (_, i) => ({
            number: String(90 - i),
            title: `Chapter ${90 - i}`,
            date: '',
            url: `/ch/${90 - i}`,
          })),
          totalChapters: 51,
          chapterPagination: {
            hasMore: false,
            nextPage: 2,
          },
        },
        false
      );

      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        {
          ...mockMangaDetails,
          chapters: Array.from({ length: 51 }, (_, i) => ({
            number: String(90 - i),
            title: `Chapter ${90 - i}`,
            date: '',
            url: `/ch/${90 - i}`,
          })),
          totalChapters: 90,
          chapterPagination: {
            hasMore: true,
            nextPage: 2,
          },
        },
        false
      );

      const cached = await offlineCacheService.getCachedMangaDetails('manga-1');
      expect(cached?.chapterPagination).toEqual({
        hasMore: true,
        nextPage: 2,
      });
    });

    it('returns the same details for parallel cache reads after a cold load', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );
      offlineCacheService.invalidateMemoryCache();

      const [first, second] = await Promise.all([
        offlineCacheService.getCachedMangaDetails('manga-1'),
        offlineCacheService.getCachedMangaDetails('manga-1'),
      ]);

      expect(first?.title).toBe('Test Manga');
      expect(second).toEqual(first);
    });

    it('patches a chapter API id in the cached chapter list', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        {
          ...mockMangaDetails,
          chapters: [
            {
              number: '261',
              title: 'Chapter 261',
              url: '/chapter/7333615',
              date: '2024-01-01',
            },
            {
              number: '260',
              title: 'Chapter 260',
              url: '/chapter/old-260',
              date: '2024-01-01',
            },
          ],
        },
        false
      );

      const patched = await offlineCacheService.patchCachedChapterApiId(
        'manga-1',
        '261',
        '9318286'
      );
      expect(patched).toBe(true);

      const cached = await offlineCacheService.getCachedMangaDetails('manga-1');
      expect(cached?.chapters[0]?.url).toBe('/chapter/9318286');
      expect(cached?.chapters[1]?.url).toBe('/chapter/old-260');
    });

    it('returns null for non-existent manga', async () => {
      const cached =
        await offlineCacheService.getCachedMangaDetails('non-existent');

      expect(cached).toBeNull();
    });

    it('reuses in-memory cache without re-reading AsyncStorage', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );

      const first = await offlineCacheService.getCachedMangaDetails('manga-1');
      const second = await offlineCacheService.getCachedMangaDetails('manga-1');

      expect(first).toEqual(second);
      expect(second?.title).toBe('Test Manga');
    });

    it('updates existing cached manga', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        false
      );

      const updatedDetails = { ...mockMangaDetails, title: 'Updated Title' };
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        updatedDetails,
        true
      );

      const cached = await offlineCacheService.getCachedMangaDetails('manga-1');

      expect(cached?.title).toBe('Updated Title');
      expect(cached?.isBookmarked).toBe(true);
    });

    it('gets all cached manga details', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );
      await offlineCacheService.cacheMangaDetails(
        'manga-2',
        {
          ...mockMangaDetails,
          id: 'manga-2',
          title: 'Second Manga',
        },
        false
      );

      const allCached = await offlineCacheService.getAllCachedMangaDetails();

      expect(Object.keys(allCached)).toHaveLength(2);
      expect(allCached['manga-1']?.title).toBe('Test Manga');
      expect(allCached['manga-2']?.title).toBe('Second Manga');
    });

    it('gets only bookmarked manga details', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );
      await offlineCacheService.cacheMangaDetails(
        'manga-2',
        {
          ...mockMangaDetails,
          id: 'manga-2',
        },
        false
      );
      await offlineCacheService.cacheMangaDetails(
        'manga-3',
        {
          ...mockMangaDetails,
          id: 'manga-3',
        },
        true
      );

      const bookmarked = await offlineCacheService.getBookmarkedMangaDetails();

      expect(bookmarked).toHaveLength(2);
      expect(bookmarked.map((m) => m.id).sort()).toEqual([
        'manga-1',
        'manga-3',
      ]);
    });

    it('removes manga from cache', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );

      let cached = await offlineCacheService.getCachedMangaDetails('manga-1');
      expect(cached).not.toBeNull();

      await offlineCacheService.removeMangaFromCache('manga-1');

      cached = await offlineCacheService.getCachedMangaDetails('manga-1');
      expect(cached).toBeNull();
    });

    it('updates bookmark status', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );

      await offlineCacheService.updateMangaBookmarkStatus('manga-1', false);

      const cached = await offlineCacheService.getCachedMangaDetails('manga-1');
      expect(cached?.isBookmarked).toBe(false);
    });

    it('handles updating non-existent manga bookmark status', async () => {
      // Should not throw
      await offlineCacheService.updateMangaBookmarkStatus('non-existent', true);

      const cached =
        await offlineCacheService.getCachedMangaDetails('non-existent');
      expect(cached).toBeNull();
    });

    it('keeps a longer cached chapter list when a later write only has page 1', async () => {
      const longList = Array.from({ length: 8 }, (_, index) => ({
        number: String(8 - index),
        title: `Chapter ${8 - index}`,
        url: `/ch/${8 - index}`,
        date: '2024-01-01',
      }));

      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        { ...mockMangaDetails, chapters: longList },
        true
      );
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        {
          ...mockMangaDetails,
          title: 'Updated Title',
          chapters: longList.slice(0, 2),
        },
        true
      );

      const cached = await offlineCacheService.getCachedMangaDetails('manga-1');
      expect(cached?.title).toBe('Updated Title');
      expect(cached?.chapters).toHaveLength(8);
    });
  });

  describe('Manga header caching', () => {
    it('stores a lightweight header snapshot for later opens', async () => {
      await offlineCacheService.cacheMangaHeader('manga-1', mockMangaDetails, {
        opened: true,
        isBookmarked: true,
      });

      const header = await offlineCacheService.getCachedMangaHeader('manga-1');

      expect(header).toMatchObject({
        id: 'manga-1',
        title: 'Test Manga',
        description: 'A test manga description',
        isBookmarked: true,
      });
      expect(header).not.toHaveProperty('chapters');
    });

    it('does not replace a saved description with an empty title-only write', async () => {
      await offlineCacheService.cacheMangaHeader('manga-1', mockMangaDetails, {
        opened: true,
      });
      await offlineCacheService.cacheMangaHeader(
        'manga-1',
        { ...mockMangaDetails, description: '' },
        { opened: true }
      );

      const header = await offlineCacheService.getCachedMangaHeader('manga-1');
      expect(header?.description).toBe('A test manga description');
    });

    it('keeps bookmarked headers and only the latest 30 recent opens', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

        await offlineCacheService.cacheMangaHeader(
          'bookmarked',
          { ...mockMangaDetails, id: 'bookmarked', title: 'Bookmarked' },
          { isBookmarked: true, opened: true }
        );

        for (let index = 0; index < 31; index += 1) {
          jest.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, index + 1)));
          await offlineCacheService.cacheMangaHeader(
            `recent-${index}`,
            {
              ...mockMangaDetails,
              id: `recent-${index}`,
              title: `Recent ${index}`,
            },
            { opened: true }
          );
        }

        const headers = await offlineCacheService.getAllCachedMangaHeaders();
        const recentIds = Object.keys(headers).filter((id) =>
          id.startsWith('recent-')
        );

        expect(headers.bookmarked?.title).toBe('Bookmarked');
        expect(recentIds).toHaveLength(30);
        expect(headers['recent-0']).toBeUndefined();
        expect(headers['recent-30']).toBeDefined();
      } finally {
        jest.useRealTimers();
      }
    });

    it('persists lastOpenedAt when an unchanged header is opened again', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      try {
        await offlineCacheService.cacheMangaHeader(
          'manga-1',
          mockMangaDetails,
          {
            opened: true,
            isBookmarked: true,
          }
        );
        const first = await offlineCacheService.getCachedMangaHeader('manga-1');

        jest.setSystemTime(new Date('2026-01-02T00:00:00.000Z'));
        await offlineCacheService.cacheMangaHeader(
          'manga-1',
          mockMangaDetails,
          {
            opened: true,
            isBookmarked: true,
          }
        );
        const second =
          await offlineCacheService.getCachedMangaHeader('manga-1');

        expect(second?.cachedAt).toBe(first?.cachedAt);
        expect(second?.lastOpenedAt).toBeGreaterThan(first?.lastOpenedAt ?? 0);
        expect(second?.description).toBe('A test manga description');

        offlineCacheService.invalidateMemoryCache();
        const persisted =
          await offlineCacheService.getCachedMangaHeader('manga-1');
        expect(persisted?.lastOpenedAt).toBe(second?.lastOpenedAt);
      } finally {
        jest.useRealTimers();
      }
    });

    it('does not persist a backfill read from the full details cache', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );
      offlineCacheService.invalidateMemoryCache();
      await AsyncStorage.removeItem('offline_manga_header_cache');
      offlineCacheService.invalidateMemoryCache();

      const header = await offlineCacheService.getCachedMangaHeader('manga-1');

      expect(header?.description).toBe('A test manga description');
      expect(
        await AsyncStorage.getItem('offline_manga_header_cache')
      ).toBeNull();
    });
  });

  describe('Utility Methods', () => {
    it('clears all cache', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );
      await AsyncStorage.setItem('offline_search_cache', '{}');
      await AsyncStorage.setItem('offline_home_cache', '{}');

      await offlineCacheService.clearAllCache();

      expect(
        await offlineCacheService.getCachedMangaDetails('manga-1')
      ).toBeNull();
      expect(await AsyncStorage.getAllKeys()).toEqual([]);
    });

    it('keeps what downloaded chapters need to open offline', async () => {
      for (const id of ['downloaded', 'other']) {
        await offlineCacheService.cacheMangaDetails(id, mockMangaDetails, true);
      }
      const count =
        chapterStorageService.getDownloadedChaptersCount as jest.Mock;
      count.mockImplementation(async (id) => (id === 'downloaded' ? 2 : 0));

      try {
        await offlineCacheService.clearAllCache();
      } finally {
        count.mockImplementation(async () => 0);
      }

      offlineCacheService.invalidateMemoryCache();
      expect(
        Object.keys(await offlineCacheService.getAllCachedMangaDetails())
      ).toEqual(['downloaded']);
    });

    it('returns cache stats', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );
      await offlineCacheService.cacheMangaDetails(
        'manga-2',
        mockMangaDetails,
        false
      );
      const stats = await offlineCacheService.getCacheStats();

      expect(stats.mangaCount).toBe(2);
      expect(stats.bookmarkedCount).toBe(1);
      expect(stats.totalSizeEstimate).toBeDefined();
    });

    it('returns empty stats when no cache', async () => {
      const stats = await offlineCacheService.getCacheStats();

      expect(stats.mangaCount).toBe(0);
      expect(stats.bookmarkedCount).toBe(0);
      // Empty objects still have some bytes when stringified
      expect(stats.totalSizeEstimate).toBeDefined();
    });

    it('formats bytes correctly in stats', async () => {
      // Cache some data to get non-zero size
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );

      const stats = await offlineCacheService.getCacheStats();

      // Should have some size estimate
      expect(stats.totalSizeEstimate).toMatch(/\d+(\.\d+)?\s*(B|KB|MB|GB)/);
    });
  });

  describe('Details blob on disk', () => {
    const BLOB = 'offline_manga_cache';
    const onDisk = async () =>
      JSON.parse((await AsyncStorage.getItem(BLOB)) ?? '{}');
    const HEADERS = 'offline_manga_header_cache';
    const restart = () => offlineCacheService.invalidateMemoryCache();
    const onDiskRaw = async () => [
      await AsyncStorage.getItem(BLOB),
      await AsyncStorage.getItem(HEADERS),
    ];
    // About 40 KB each, so 60 of them pass Android's 2 MB row limit.
    const chapters = Array.from({ length: 400 }, (_, i) => ({
      number: `${i + 1}`,
      title: `Chapter ${i + 1}: A title of a normal length`,
      url: `/chapter/${7000000 + i}`,
      date: '12/24/2026',
    }));
    const fillPastTheLimit = async () => {
      const blob = JSON.stringify(
        Object.fromEntries(
          Array.from({ length: 60 }, (_, i) => [
            `m${i}`,
            {
              ...mockMangaDetails,
              chapters,
              cachedAt: i,
              isBookmarked: i < 10,
            },
          ])
        )
      );
      await AsyncStorage.setItem(BLOB, blob);
      restart();
      return blob;
    };
    /** Every read of these rows fails until the returned function is called. */
    const failReads = (message: string, rows: string[]) => {
      const mock = AsyncStorage.getItem as jest.Mock;
      const read = mock.getMockImplementation()!;
      mock.mockImplementation((key: string) =>
        rows.includes(key) ? Promise.reject(new Error(message)) : read(key)
      );
      return () => mock.mockImplementation(read);
    };
    const saveNew = () =>
      offlineCacheService.cacheMangaDetails('new', {
        ...mockMangaDetails,
        id: 'new',
        title: 'New Manga',
      });

    describe.each([
      ['details', [BLOB]],
      ['headers', [HEADERS]],
      ['both', [BLOB, HEADERS]],
    ])('when reading fails for now (%s)', (_, rows) => {
      it.each([
        ['cacheMangaDetails', saveNew],
        [
          'cacheMangaHeader',
          () =>
            offlineCacheService.cacheMangaHeader('new', mockMangaDetails, {
              opened: true,
            }),
        ],
        [
          'patchCachedChapterApiId',
          () => offlineCacheService.patchCachedChapterApiId('m1', '1', '99'),
        ],
        [
          'updateMangaBookmarkStatus',
          () => offlineCacheService.updateMangaBookmarkStatus('m1', false),
        ],
        [
          'removeMangaFromCache',
          () => offlineCacheService.removeMangaFromCache('m1'),
        ],
      ])('%s keeps the other saved manga', async (_name, save) => {
        await offlineCacheService.cacheMangaDetails(
          'm1',
          mockMangaDetails,
          true
        );
        await offlineCacheService.cacheMangaDetails(
          'm2',
          { ...mockMangaDetails, id: 'm2', title: 'Second' },
          true
        );
        restart();

        const recover = failReads(
          'database is locked (code 5 SQLITE_BUSY)',
          rows
        );
        await save();
        recover();

        const [details, headers] = await onDiskRaw();
        expect(JSON.parse(details!)).toHaveProperty('m2');
        expect(JSON.parse(headers!)).toHaveProperty('m2');

        // The next save works again and still has everything.
        await saveNew();
        expect(Object.keys(await onDisk())).toEqual(
          expect.arrayContaining(['m2', 'new'])
        );
      });
    });

    it.each([
      [
        'Android 9 and later',
        'Row too big to fit into CursorWindow requiredPos=0, totalPos=1',
      ],
      [
        'older Android',
        "Couldn't read row 0, col 0 from CursorWindow.  Make sure the Cursor is initialized correctly before accessing data from it.",
      ],
      ['iOS', 'Incorrect encoding of storage file: 1'],
    ])('replaces a row that can never be read again (%s)', async (_, error) => {
      const recover = failReads(error, [BLOB, HEADERS]);
      await saveNew();
      recover();

      const [details, headers] = await onDiskRaw();
      expect(Object.keys(JSON.parse(details!))).toEqual(['new']);
      expect(Object.keys(JSON.parse(headers!))).toEqual(['new']);
    });

    it.each(['{"m1":{"title":"cut o', 'null', '"text"'])(
      'replaces a corrupt row: %s',
      async (corrupt) => {
        await AsyncStorage.setItem(BLOB, corrupt);
        await AsyncStorage.setItem(HEADERS, corrupt);
        restart();

        await saveNew();

        const [details, headers] = await onDiskRaw();
        expect(Object.keys(JSON.parse(details!))).toEqual(['new']);
        expect(Object.keys(JSON.parse(headers!))).toEqual(['new']);
      }
    );

    it('keeps every saved manga when one read fails', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );
      restart();
      const headersBefore = await AsyncStorage.getItem(
        'offline_manga_header_cache'
      );

      jest
        .spyOn(AsyncStorage, 'getItem')
        .mockRejectedValueOnce(new Error('database is locked'))
        .mockRejectedValueOnce(new Error('database is locked'));
      await Promise.all([
        offlineCacheService.getAllCachedMangaDetails(),
        offlineCacheService.getAllCachedMangaHeaders(),
      ]);
      await offlineCacheService.cacheMangaDetails('manga-2', {
        ...mockMangaDetails,
        id: 'manga-2',
      });

      expect(Object.keys(await onDisk()).sort()).toEqual([
        'manga-1',
        'manga-2',
      ]);
      expect(headersBefore).toContain('manga-1');
      expect(
        await AsyncStorage.getItem('offline_manga_header_cache')
      ).toContain('"manga-1"');
    });

    it('does not rewrite the blob when a reopened manga did not change', async () => {
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );
      jest.clearAllMocks();
      await offlineCacheService.cacheMangaDetails(
        'manga-1',
        mockMangaDetails,
        true
      );

      expect(AsyncStorage.setItem).not.toHaveBeenCalledWith(
        BLOB,
        expect.anything()
      );
    });

    it('drops the oldest manga before Android can no longer read the blob', async () => {
      const blob = await fillPastTheLimit();
      expect(blob.length).toBeGreaterThan(2 * 1024 * 1024);

      await saveNew();

      const kept = Object.keys(await onDisk());
      expect((await AsyncStorage.getItem(BLOB))!.length).toBeLessThan(
        1.5 * 1024 * 1024
      );
      expect(kept).toEqual(expect.arrayContaining(['m0', 'm9', 'm59', 'new']));
      expect(kept).not.toContain('m10');
      expect(kept.length).toBeGreaterThan(25);
    });

    describe('with downloaded chapters', () => {
      const downloaded = (isDownloaded: (id: string) => boolean) =>
        (
          chapterStorageService.getDownloadedChaptersCount as jest.Mock
        ).mockImplementation(async (id: string) => (isDownloaded(id) ? 3 : 0));

      afterEach(() => downloaded(() => false));

      it('never drops a manga that can be read offline', async () => {
        downloaded((id) => id === 'm10' || id === 'm12');
        await fillPastTheLimit();

        await saveNew();

        const kept = Object.keys(await onDisk());
        expect((await AsyncStorage.getItem(BLOB))!.length).toBeLessThan(
          1.5 * 1024 * 1024
        );
        expect(kept).toEqual(expect.arrayContaining(['m10', 'm12', 'new']));
        expect(kept).not.toContain('m11');
      });

      it('leaves the saved row alone when downloads alone fill it', async () => {
        downloaded((id) => id !== 'm59');
        const blob = await fillPastTheLimit();

        await saveNew();

        expect(await AsyncStorage.getItem(BLOB)).toBe(blob);
        // Still there for this session, and nothing left the memory either.
        const inMemory = await offlineCacheService.getAllCachedMangaDetails();
        expect(Object.keys(inMemory)).toEqual(
          expect.arrayContaining(['m0', 'm59', 'new'])
        );
      });
    });
  });

  describe('Error Handling', () => {
    it('handles AsyncStorage errors gracefully for getMangaDetails', async () => {
      jest
        .spyOn(AsyncStorage, 'getItem')
        .mockRejectedValueOnce(new Error('Storage error'));

      const cached = await offlineCacheService.getCachedMangaDetails('manga-1');

      expect(cached).toBeNull();
    });

    it('handles AsyncStorage errors gracefully for getAllCachedMangaDetails', async () => {
      jest
        .spyOn(AsyncStorage, 'getItem')
        .mockRejectedValueOnce(new Error('Storage error'));

      const cached = await offlineCacheService.getAllCachedMangaDetails();

      expect(cached).toEqual({});
    });

    it('handles AsyncStorage errors gracefully for getBookmarkedMangaDetails', async () => {
      jest
        .spyOn(AsyncStorage, 'getItem')
        .mockRejectedValueOnce(new Error('Storage error'));

      const cached = await offlineCacheService.getBookmarkedMangaDetails();

      expect(cached).toEqual([]);
    });

    it('handles AsyncStorage errors gracefully for getCacheStats', async () => {
      jest
        .spyOn(AsyncStorage, 'getItem')
        .mockRejectedValueOnce(new Error('Storage error'));

      const stats = await offlineCacheService.getCacheStats();

      expect(stats).toEqual({
        mangaCount: 0,
        bookmarkedCount: 0,
        totalSizeEstimate: '2 B',
      });
    });
  });
});
