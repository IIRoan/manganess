import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  getReadChapters,
  getLastReadChapter,
  getLastReadChapters,
  markChapterAsRead,
  markChapterAsUnread,
  setLastReadManga,
  getRecentlyReadManga,
  getLastReadManga,
} from '../readChapterService';

jest.mock('../bookmarkService', () => {
  const getMangaData = jest.fn();
  const setMangaData = jest.fn();
  return {
    getMangaData,
    setMangaData,
    // Same read-modify-write contract as the real (queued) implementation.
    updateMangaData: jest.fn(async (id: string, updater: any) => {
      const existing = await getMangaData(id);
      const next = await updater(existing);
      if (!next || next === existing) return existing;
      await setMangaData(next);
      return next;
    }),
  };
});

const {
  getMangaData,
  setMangaData,
  updateMangaData,
} = require('../bookmarkService');

describe('readChapterService', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
  });

  it('returns read chapters array from storage', async () => {
    (getMangaData as jest.Mock).mockResolvedValue({
      readChapters: ['1', '2'],
    });

    const chapters = await getReadChapters('123');
    expect(chapters).toEqual(['1', '2']);
  });

  it('derives last read chapter label', async () => {
    (getMangaData as jest.Mock).mockResolvedValue({ readChapters: [] });
    expect(await getLastReadChapter('1')).toBe('Not started');

    (getMangaData as jest.Mock).mockResolvedValue({ readChapters: ['1', '3'] });
    expect(await getLastReadChapter('1')).toBe('Chapter 3');
  });

  it('bulk-loads last read chapters with one storage request', async () => {
    await AsyncStorage.multiSet([
      ['manga_1', JSON.stringify({ readChapters: ['1', '12'] })],
      ['manga_2', JSON.stringify({ readChapters: [] })],
    ]);
    await expect(getLastReadChapters(['1', '2'])).resolves.toEqual({
      '1': 'Chapter 12',
      '2': 'Not started',
    });
    expect(AsyncStorage.multiGet).toHaveBeenCalledTimes(1);
  });

  it('keeps other last-read badges when one stored record is corrupt', async () => {
    await AsyncStorage.multiSet([
      ['manga_1', JSON.stringify({ readChapters: ['4'] })],
      ['manga_2', '{not-json'],
    ]);

    await expect(getLastReadChapters(['1', '2'])).resolves.toEqual({
      '1': 'Chapter 4',
      '2': null,
    });
  });

  it('marks chapter as read and updates metadata', async () => {
    const manga = { id: 'm1', title: 'Manga', readChapters: ['1'] };
    (getMangaData as jest.Mock).mockResolvedValue(manga);
    (setMangaData as jest.Mock).mockResolvedValue(undefined);
    const updated = await markChapterAsRead('m1', '2', ['1']);

    expect(setMangaData).toHaveBeenCalledWith(
      expect.objectContaining({
        readChapters: ['1', '2'],
        lastReadChapter: '2',
      })
    );
    expect(updated).toEqual(['1', '2']);

    const meta = await AsyncStorage.getItem('last_read_manga');
    expect(meta).not.toBeNull();
    expect(JSON.parse(meta!)).toMatchObject({
      id: 'm1',
      title: 'Manga',
      chapterNumber: '2',
    });
  });

  it('marks chapter as unread and recalculates last read', async () => {
    const manga = { id: 'm1', title: 'Manga', readChapters: ['1', '2'] };
    (getMangaData as jest.Mock).mockResolvedValue(manga);
    (setMangaData as jest.Mock).mockResolvedValue(undefined);

    const result = await markChapterAsUnread('m1', '2', ['1', '2']);

    expect(setMangaData).toHaveBeenCalledWith(
      expect.objectContaining({
        readChapters: ['1'],
        lastReadChapter: '1',
      })
    );
    expect(result).toEqual({
      updatedChapters: ['1'],
      newLastReadChapter: '1',
    });
  });

  it('persists last read manga metadata', async () => {
    await setLastReadManga('m2', 'Title', '5');
    const data = await AsyncStorage.getItem('last_read_manga');
    expect(data).not.toBeNull();
    const parsed = JSON.parse(data!);
    expect(parsed).toMatchObject({
      id: 'm2',
      chapterNumber: '5',
      title: 'Title',
    });
  });

  it('returns recently read manga sorted by lastUpdated', async () => {
    const mangaA = {
      id: 'a',
      bannerImage: 'a.jpg',
      readChapters: ['1'],
      lastUpdated: 200,
    };
    const mangaB = {
      id: 'b',
      bannerImage: 'b.jpg',
      readChapters: ['1', '2'],
      lastUpdated: 500,
    };

    await AsyncStorage.setItem('manga_a', JSON.stringify(mangaA));
    await AsyncStorage.setItem('manga_b', JSON.stringify(mangaB));

    const result = await getRecentlyReadManga();
    expect(result.map((m) => m.id)).toEqual(['b', 'a']);
  });

  it('works out the last read chapter when the record does not store it', async () => {
    await AsyncStorage.setItem(
      'manga_a',
      JSON.stringify({ id: 'a', bannerImage: 'x', readChapters: ['9', '10'] })
    );
    const [recent] = await getRecentlyReadManga();
    expect(recent?.lastReadChapter).toBe('10');
  });

  it('reads last read manga summary', async () => {
    const meta = { id: 'x', title: 'X', chapterNumber: '3', timestamp: 10 };
    await AsyncStorage.setItem('last_read_manga', JSON.stringify(meta));

    const stored = await getLastReadManga();
    expect(stored).toEqual(meta);
  });

  describe('error handling', () => {
    it('returns empty array when getReadChapters throws', async () => {
      (getMangaData as jest.Mock).mockRejectedValue(new Error('Storage error'));

      const chapters = await getReadChapters('123');
      expect(chapters).toEqual([]);
    });

    it('returns empty array when getMangaData returns null', async () => {
      (getMangaData as jest.Mock).mockResolvedValue(null);

      const chapters = await getReadChapters('123');
      expect(chapters).toEqual([]);
    });

    it('returns null when getLastReadChapter throws', async () => {
      (getMangaData as jest.Mock).mockRejectedValue(new Error('Storage error'));

      const lastChapter = await getLastReadChapter('123');
      expect(lastChapter).toBeNull();
    });

    it('returns current chapters when markChapterAsRead throws', async () => {
      (getMangaData as jest.Mock).mockRejectedValue(new Error('Storage error'));

      const result = await markChapterAsRead('m1', '2', ['1']);
      expect(result).toEqual(['1']);
    });

    it('returns current chapters when markChapterAsRead has no manga data', async () => {
      (getMangaData as jest.Mock).mockResolvedValue(null);

      const result = await markChapterAsRead('m1', '2', ['1']);
      expect(result).toEqual(['1']);
    });

    it('returns current chapters when markChapterAsUnread throws', async () => {
      (getMangaData as jest.Mock).mockRejectedValue(new Error('Storage error'));

      const result = await markChapterAsUnread('m1', '2', ['1', '2']);
      expect(result).toEqual({
        updatedChapters: ['1', '2'],
        newLastReadChapter: null,
      });
    });

    it('returns current chapters when markChapterAsUnread has no manga data', async () => {
      (getMangaData as jest.Mock).mockResolvedValue(null);

      const result = await markChapterAsUnread('m1', '2', ['1', '2']);
      expect(result).toEqual({
        updatedChapters: ['1', '2'],
        newLastReadChapter: null,
      });
    });

    it('handles setLastReadManga error gracefully', async () => {
      jest
        .spyOn(AsyncStorage, 'setItem')
        .mockRejectedValueOnce(new Error('Storage error'));

      // Should not throw
      await expect(setLastReadManga('m1', 'Title', '1')).resolves.not.toThrow();
    });

    it('returns empty array when getRecentlyReadManga throws', async () => {
      jest
        .spyOn(AsyncStorage, 'getAllKeys')
        .mockRejectedValueOnce(new Error('Storage error'));

      const result = await getRecentlyReadManga();
      expect(result).toEqual([]);
    });

    it('returns null when getLastReadManga has no data', async () => {
      const result = await getLastReadManga();
      expect(result).toBeNull();
    });

    it('returns null when getLastReadManga throws', async () => {
      jest
        .spyOn(AsyncStorage, 'getItem')
        .mockRejectedValueOnce(new Error('Storage error'));

      const result = await getLastReadManga();
      expect(result).toBeNull();
    });
  });

  describe('markChapterAsUnread edge cases', () => {
    it('rapid unreads with a stale snapshot all stick (real write queue)', async () => {
      const actual = jest.requireActual('../bookmarkService');
      (updateMangaData as jest.Mock)
        .mockImplementationOnce(actual.updateMangaData)
        .mockImplementationOnce(actual.updateMangaData);
      await AsyncStorage.setItem(
        'manga_m1',
        JSON.stringify({
          id: 'm1',
          title: 'Manga',
          readChapters: ['1', '2', '3'],
        })
      );

      // Both taps captured the same list before either save finished.
      const stale = ['1', '2', '3'];
      await Promise.all([
        markChapterAsUnread('m1', '3', stale),
        markChapterAsUnread('m1', '2', stale),
      ]);

      const stored = JSON.parse((await AsyncStorage.getItem('manga_m1'))!);
      expect(stored.readChapters).toEqual(['1']);
      expect(stored.lastReadChapter).toBe('1');
    });

    it('sets lastReadChapter to empty string when all chapters unread', async () => {
      const manga = { id: 'm1', title: 'Manga', readChapters: ['1'] };
      (getMangaData as jest.Mock).mockResolvedValue(manga);
      (setMangaData as jest.Mock).mockResolvedValue(undefined);

      const result = await markChapterAsUnread('m1', '1', ['1']);

      expect(setMangaData).toHaveBeenCalledWith(
        expect.objectContaining({
          readChapters: [],
          lastReadChapter: '',
        })
      );
      expect(result).toEqual({
        updatedChapters: [],
        newLastReadChapter: null,
      });
    });

    it('updates lastReadManga when current chapter is the last read', async () => {
      // Set up last read manga
      await AsyncStorage.setItem(
        'last_read_manga',
        JSON.stringify({
          id: 'm1',
          title: 'Manga',
          chapterNumber: '3',
          timestamp: Date.now(),
        })
      );

      const manga = { id: 'm1', title: 'Manga', readChapters: ['1', '2', '3'] };
      (getMangaData as jest.Mock).mockResolvedValue(manga);
      (setMangaData as jest.Mock).mockResolvedValue(undefined);

      const result = await markChapterAsUnread('m1', '3', ['1', '2', '3']);

      expect(result.newLastReadChapter).toBe('2');

      // Check that last read manga was updated
      const lastReadManga = await AsyncStorage.getItem('last_read_manga');
      expect(JSON.parse(lastReadManga!).chapterNumber).toBe('2');
    });

    it('marks manga as not_started when all chapters unread and is last read', async () => {
      // Set up last read manga
      await AsyncStorage.setItem(
        'last_read_manga',
        JSON.stringify({
          id: 'm1',
          title: 'Manga',
          chapterNumber: '1',
          timestamp: Date.now(),
        })
      );

      const manga = { id: 'm1', title: 'Manga', readChapters: ['1'] };
      (getMangaData as jest.Mock).mockResolvedValue(manga);
      (setMangaData as jest.Mock).mockResolvedValue(undefined);

      await markChapterAsUnread('m1', '1', ['1']);

      // Check that last read manga was updated to not_started
      const lastReadManga = await AsyncStorage.getItem('last_read_manga');
      expect(JSON.parse(lastReadManga!).chapterNumber).toBe('not_started');
    });
  });

  it('never shows or stores NaN for chapters with a name', async () => {
    const named = {
      id: 'named',
      title: 'Named',
      bannerImage: '',
      bookmarkStatus: null,
      readChapters: ['Oneshot', '2', '3'],
      lastUpdated: 1,
    };
    await AsyncStorage.setItem('manga_named', JSON.stringify(named));
    getMangaData.mockResolvedValueOnce(named).mockResolvedValueOnce(named);
    expect(await getLastReadChapter('named')).toBe('Chapter 3');
    expect(await getLastReadChapters(['named'])).toEqual({
      named: 'Chapter 3',
    });
    const { newLastReadChapter } = await markChapterAsUnread('named', '3', []);
    expect(newLastReadChapter).toBe('2');
  });

  describe('getRecentlyReadManga edge cases', () => {
    it('reads a large library in two storage calls', async () => {
      await AsyncStorage.multiSet(
        Array.from({ length: 50 }, (_, index): [string, string] => [
          `manga_m${index}`,
          JSON.stringify({
            id: `m${index}`,
            title: 'T',
            bannerImage: 'x',
            bookmarkStatus: null,
            readChapters: ['1'],
            lastUpdated: index,
          }),
        ])
      );
      await AsyncStorage.multiSet([
        ['manga_mapping_m1', '{"anilistId":1}'],
        ['manga_broken', '{'],
      ]);
      jest.clearAllMocks();

      const recent = await getRecentlyReadManga(3);

      expect(recent.map(({ id }) => id)).toEqual(['m49', 'm48', 'm47']);
      expect(AsyncStorage.getItem).not.toHaveBeenCalled();
      expect(AsyncStorage.multiGet).toHaveBeenCalledTimes(1);
    });

    it('filters out manga without bannerImage', async () => {
      const mangaA = {
        id: 'a',
        bannerImage: 'a.jpg',
        readChapters: ['1'],
        lastUpdated: 200,
      };
      const mangaB = {
        id: 'b',
        bannerImage: null,
        readChapters: ['1'],
        lastUpdated: 500,
      };

      await AsyncStorage.setItem('manga_a', JSON.stringify(mangaA));
      await AsyncStorage.setItem('manga_b', JSON.stringify(mangaB));

      const result = await getRecentlyReadManga();
      expect(result.map((m) => m.id)).toEqual(['a']);
    });

    it('filters out manga without readChapters', async () => {
      const mangaA = {
        id: 'a',
        bannerImage: 'a.jpg',
        readChapters: ['1'],
        lastUpdated: 200,
      };
      const mangaB = {
        id: 'b',
        bannerImage: 'b.jpg',
        readChapters: [],
        lastUpdated: 500,
      };

      await AsyncStorage.setItem('manga_a', JSON.stringify(mangaA));
      await AsyncStorage.setItem('manga_b', JSON.stringify(mangaB));

      const result = await getRecentlyReadManga();
      expect(result.map((m) => m.id)).toEqual(['a']);
    });

    it('respects limit parameter', async () => {
      for (let i = 0; i < 10; i++) {
        const manga = {
          id: `m${i}`,
          bannerImage: `${i}.jpg`,
          readChapters: ['1'],
          lastUpdated: i * 100,
        };
        await AsyncStorage.setItem(`manga_m${i}`, JSON.stringify(manga));
      }

      const result = await getRecentlyReadManga(3);
      expect(result.length).toBe(3);
    });

    it('ignores _read_chapters keys', async () => {
      const manga = {
        id: 'a',
        bannerImage: 'a.jpg',
        readChapters: ['1'],
        lastUpdated: 200,
      };

      await AsyncStorage.setItem('manga_a', JSON.stringify(manga));
      await AsyncStorage.setItem(
        'manga_a_read_chapters',
        JSON.stringify(['1', '2'])
      );

      const result = await getRecentlyReadManga();
      expect(result.length).toBe(1);
      expect(result[0]!.id).toBe('a');
    });
  });
});
