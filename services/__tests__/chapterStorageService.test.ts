import AsyncStorage from '@react-native-async-storage/async-storage';
import { ImageDownloadStatus } from '@/types/download';
import { MANGA_IMAGE_REQUEST_HEADERS } from '@/utils/mangaImageHeaders';

jest.unmock('@/services/chapterStorageService');

const mockFileStore = new Map<
  string,
  { exists: boolean; size: number; content?: string }
>();
const mockDirStore = new Set<string>();
const mockDownloadFileAsync = jest.fn();
let mockDiskFull = false;

jest.mock('expo-file-system', () => {
  const mockNormalizePath = (parts: any[]): string =>
    parts
      .map((part) => {
        if (part == null) return '';
        if (typeof part === 'string') return part;
        if (typeof part.path === 'string') return part.path;
        if (typeof part.uri === 'string') {
          return part.uri.replace(/^file:\/\//, '');
        }
        return String(part);
      })
      .filter(Boolean)
      .join('/');

  function MockFile(...args: any[]) {
    // @ts-expect-error constructor function mock
    const self = this as any;
    self.path = mockNormalizePath(args);
    self.uri = `file://${self.path}`;
    Object.defineProperty(self, 'exists', {
      get: () => mockFileStore.get(self.path)?.exists === true,
    });
    self.info = () => {
      const entry = mockFileStore.get(self.path);
      return {
        exists: entry?.exists === true,
        size: entry?.size ?? 0,
        uri: self.uri,
      };
    };
    self.delete = () => {
      mockFileStore.delete(self.path);
    };
    self.name = self.path.split('/').pop();
    self.write = (content: string) => {
      if (mockDiskFull) {
        mockFileStore.set(self.path, { exists: true, size: 0 });
        throw new Error('write failed: ENOSPC (No space left on device)');
      }
      mockFileStore.set(self.path, {
        exists: true,
        size: content.length,
        content,
      });
    };
    self.text = async () => mockFileStore.get(self.path)?.content ?? '';
    self.move = async (destination: any) => {
      mockFileStore.set(destination.path, mockFileStore.get(self.path)!);
      mockFileStore.delete(self.path);
      self.path = destination.path;
      self.uri = destination.uri;
    };
    self.open = () => ({
      readBytes: (length: number) =>
        new TextEncoder().encode(
          (mockFileStore.get(self.path)?.content ?? '').slice(0, length)
        ),
      close: () => {},
    });
  }

  (MockFile as any).downloadFileAsync = (...args: any[]) =>
    mockDownloadFileAsync(...args);

  function MockDirectory(...args: any[]) {
    // @ts-expect-error constructor function mock
    const self = this as any;
    self.path = mockNormalizePath(args);
    self.uri = `file://${self.path}`;
    self.name = self.path.split('/').pop();
    if (args[0] && typeof args[0] === 'object' && args[0].path) {
      self.parentDirectory = args[0];
    }
    Object.defineProperty(self, 'exists', {
      get: () => mockDirStore.has(self.path),
    });
    self.create = async () => {
      mockDirStore.add(self.path);
    };
    self.delete = () => {
      mockDirStore.delete(self.path);
      for (const store of [mockFileStore, mockDirStore]) {
        for (const key of Array.from(store.keys())) {
          if (key.startsWith(`${self.path}/`)) store.delete(key);
        }
      }
    };
    self.move = async (destination: any) => {
      // Native moves settle later than the call that started them.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const rename = (key: string) =>
        key.replace(self.path, () => destination.path);
      for (const key of Array.from(mockDirStore)) {
        if (key === self.path || key.startsWith(`${self.path}/`)) {
          mockDirStore.delete(key);
          mockDirStore.add(rename(key));
        }
      }
      for (const [key, value] of Array.from(mockFileStore)) {
        if (key.startsWith(`${self.path}/`)) {
          mockFileStore.delete(key);
          mockFileStore.set(rename(key), value);
        }
      }
    };
    self.list = () => {
      const prefix = `${self.path}/`;
      const names = new Set<string>();

      for (const dirPath of mockDirStore) {
        if (dirPath.startsWith(prefix)) {
          const rest = dirPath.slice(prefix.length);
          const name = rest.split('/')[0];
          if (name) names.add(name);
        }
      }

      for (const filePath of mockFileStore.keys()) {
        if (filePath.startsWith(prefix)) {
          const rest = filePath.slice(prefix.length);
          const name = rest.split('/')[0];
          if (name) names.add(name);
        }
      }

      return Array.from(names).map((name) =>
        mockDirStore.has(`${prefix}${name}`)
          ? new (MockDirectory as any)(self, name)
          : new (MockFile as any)(self, name)
      );
    };
  }

  return {
    File: MockFile,
    Directory: MockDirectory,
    Paths: {
      cache: 'mock-cache',
      document: 'mock-docs',
      availableDiskSpace: 10 * 1024 * 1024 * 1024,
      totalDiskSpace: 64 * 1024 * 1024 * 1024,
    },
  };
});

jest.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: jest.fn(() => null),
}));

jest.mock('@/constants/env', () => ({
  isDebugEnabled: jest.fn(() => false),
}));

jest.mock('@/utils/logger', () => ({
  logger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

import { chapterStorageService } from '../chapterStorageService';

describe('chapterStorageService', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockDiskFull = false;
    mockFileStore.clear();
    mockDirStore.clear();
    await AsyncStorage.clear();

    // Reset singleton init state between tests
    (chapterStorageService as any).initialized = false;
    (chapterStorageService as any).metadataLoaded = false;
    (chapterStorageService as any).metadata = {};
    (chapterStorageService as any).settings = null;
    (chapterStorageService as any).usageStats = null;

    mockDownloadFileAsync.mockImplementation(
      async (url: string, destFile: any) => {
        mockFileStore.set(destFile.path, {
          exists: true,
          size: 2048,
          content: `bytes-from:${url}`,
        });
        return destFile;
      }
    );
  });

  it('downloads chapter images with MangaFire CDN headers', async () => {
    const images = [
      {
        pageNumber: 1,
        originalUrl: 'https://mfcdn.example/page1.jpg',
        downloadStatus: ImageDownloadStatus.PENDING,
      },
      {
        pageNumber: 2,
        originalUrl: 'https://mfcdn.example/page2.jpg',
        downloadStatus: ImageDownloadStatus.PENDING,
      },
    ];

    await chapterStorageService.saveChapterImages('manga-1', '12', images);

    expect(mockDownloadFileAsync).toHaveBeenCalledTimes(2);
    expect(mockDownloadFileAsync).toHaveBeenCalledWith(
      'https://mfcdn.example/page1.jpg',
      expect.objectContaining({
        path: expect.stringContaining('page_001.jpg'),
      }),
      { headers: MANGA_IMAGE_REQUEST_HEADERS }
    );

    const downloaded = await chapterStorageService.isChapterDownloaded(
      'manga-1',
      '12'
    );
    expect(downloaded).toBe(true);

    const saved = await chapterStorageService.getChapterImages('manga-1', '12');
    expect(saved).toHaveLength(2);
    expect(saved?.[0]?.localPath).toContain('page_001.jpg');
  });

  it('fails the chapter save when too many image downloads fail', async () => {
    mockDownloadFileAsync.mockRejectedValue(new Error('HTTP 403'));

    await expect(
      chapterStorageService.saveChapterImages('manga-1', '3', [
        {
          pageNumber: 1,
          originalUrl: 'https://mfcdn.example/page1.jpg',
          downloadStatus: ImageDownloadStatus.PENDING,
        },
        {
          pageNumber: 2,
          originalUrl: 'https://mfcdn.example/page2.jpg',
          downloadStatus: ImageDownloadStatus.PENDING,
        },
      ])
    ).rejects.toThrow(/Failed to save enough chapter images/);

    expect(
      await chapterStorageService.isChapterDownloaded('manga-1', '3')
    ).toBe(false);
  });

  it('treats metadata-only chapters without files as not downloaded', async () => {
    (chapterStorageService as any).initialized = true;
    (chapterStorageService as any).metadataLoaded = true;
    (chapterStorageService as any).metadata = {
      'manga-1': {
        '9': {
          mangaId: 'manga-1',
          chapterNumber: '9',
          downloadedAt: Date.now(),
          totalImages: 10,
          totalSize: 1000,
          version: '1.0',
        },
      },
    };

    expect(
      await chapterStorageService.isChapterDownloaded('manga-1', '9')
    ).toBe(false);
  });

  it('downloadAndSaveImage writes a page file with headers', async () => {
    const saved = await chapterStorageService.downloadAndSaveImage(
      'manga-1',
      '5',
      {
        pageNumber: 1,
        originalUrl: 'https://mfcdn.example/page1.jpg',
        downloadStatus: ImageDownloadStatus.PENDING,
      }
    );

    expect(saved.localPath).toContain('page_001.jpg');
    expect(saved.fileSize).toBe(2048);
    expect(saved.downloadStatus).toBe(ImageDownloadStatus.COMPLETED);
    expect(mockDownloadFileAsync).toHaveBeenCalledWith(
      'https://mfcdn.example/page1.jpg',
      expect.any(Object),
      { headers: MANGA_IMAGE_REQUEST_HEADERS }
    );
  });

  const page = (pageNumber: number) => ({
    pageNumber,
    originalUrl: `https://mfcdn.example/page${pageNumber}.jpg`,
    downloadStatus: ImageDownloadStatus.PENDING,
  });

  /** Put a finished chapter on disk, the way an earlier app session left it. */
  const seedChapter = (
    mangaId: string,
    chapterNumber: string,
    { totalSize = 2048, root = 'mock-docs' } = {}
  ) => {
    const mangaDir = `${root}/downloads/manga_${mangaId}`;
    const chapterDir = `${mangaDir}/chapter_${chapterNumber}`;
    const metadata = {
      mangaId,
      chapterNumber,
      downloadedAt: Number(chapterNumber),
      totalImages: 1,
      totalSize,
      version: '1.0',
    };
    for (const dir of [`${root}/downloads`, mangaDir, chapterDir]) {
      mockDirStore.add(dir);
    }
    mockFileStore.set(`${chapterDir}/page_001.jpg`, {
      exists: true,
      size: 2048,
    });
    const content = JSON.stringify(metadata);
    mockFileStore.set(`${chapterDir}/metadata.json`, {
      exists: true,
      size: content.length,
      content,
    });
    return metadata;
  };

  it('waits for the stored index when several callers start it at once', async () => {
    await AsyncStorage.setItem(
      'chapter_downloads_metadata',
      JSON.stringify({
        a: { '1': seedChapter('a', '1') },
        b: { '1': seedChapter('b', '1') },
      })
    );

    // The offline bookmarks tab asks for every bookmark in parallel.
    await expect(
      Promise.all([
        chapterStorageService.getDownloadedChapters('a'),
        chapterStorageService.getDownloadedChapters('b'),
      ])
    ).resolves.toEqual([['1'], ['1']]);
  });

  it('does not keep a page that was cut off mid-download', async () => {
    mockDownloadFileAsync.mockImplementationOnce(
      async (_url: string, destFile: any) => {
        // Android streams into the destination and leaves it behind on failure.
        mockFileStore.set(destFile.path, { exists: true, size: 700 });
        throw new Error('unexpected end of stream');
      }
    );

    await expect(
      chapterStorageService.downloadAndSaveImage('manga-1', '5', page(1))
    ).rejects.toThrow('unexpected end of stream');

    const saved = await chapterStorageService.downloadAndSaveImage(
      'manga-1',
      '5',
      page(1)
    );
    expect(mockDownloadFileAsync).toHaveBeenCalledTimes(2);
    expect(saved.fileSize).toBe(2048);
  });

  it('rejects an HTML page served with status 200 instead of an image', async () => {
    mockDownloadFileAsync.mockImplementation(
      async (_url: string, destFile: any) => {
        mockFileStore.set(destFile.path, {
          exists: true,
          size: 4096,
          content: '\n<!DOCTYPE html><html>Checking your browser</html>',
        });
        return destFile;
      }
    );

    await expect(
      chapterStorageService.downloadAndSaveImage('manga-1', '5', page(1))
    ).rejects.toThrow('not an image');
    expect(
      Array.from(mockFileStore.keys()).filter((key) => key.includes('page_'))
    ).toEqual([]);
  });

  it('keeps page numbers and the last page when a middle page is missing', async () => {
    await chapterStorageService.saveChapterImages(
      'manga-1',
      '6',
      [1, 2, 4, 5].map(page)
    );

    const images = await chapterStorageService.getChapterImages('manga-1', '6');
    expect(
      images?.map((image) => [image.pageNumber, image.downloadStatus])
    ).toEqual([
      [1, ImageDownloadStatus.COMPLETED],
      [2, ImageDownloadStatus.COMPLETED],
      [3, ImageDownloadStatus.FAILED],
      [4, ImageDownloadStatus.COMPLETED],
      [5, ImageDownloadStatus.COMPLETED],
    ]);
    expect(images?.[4]?.localPath).toContain('page_005.jpg');
  });

  it('never deletes downloads by itself while automatic cleanup is off', async () => {
    const MB = 1024 * 1024;
    const chapters = Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => {
        const number = String(index + 1);
        return [number, seedChapter('big', number, { totalSize: 180 * MB })];
      })
    );
    await AsyncStorage.setItem(
      'chapter_downloads_metadata',
      JSON.stringify({ big: chapters })
    );
    await chapterStorageService.getDownloadSettings();

    // 1.8 GB of the 2 GB limit is above the 85% cleanup threshold.
    await chapterStorageService.saveChapterImages('other', '1', [page(1)]);
    await chapterStorageService.cleanupOldDownloads();

    expect(
      await chapterStorageService.getDownloadedChapters('big')
    ).toHaveLength(10);
    expect(await chapterStorageService.getDownloadedChapters('other')).toEqual([
      '1',
    ]);
  });

  it('keeps the pages of a running download when the only finished chapter is deleted', async () => {
    await chapterStorageService.saveChapterImages('manga-1', '1', [page(1)]);
    const partial = await chapterStorageService.downloadAndSaveImage(
      'manga-1',
      '2',
      page(1)
    );

    await chapterStorageService.deleteChapter('manga-1', '1');

    expect(mockFileStore.has(partial.localPath!.replace('file://', ''))).toBe(
      true
    );
  });

  it('stores the index as soon as a chapter is finished', async () => {
    await chapterStorageService.saveChapterImages('manga-1', '1', [page(1)]);

    const stored = await AsyncStorage.getItem('chapter_downloads_metadata');
    expect(JSON.parse(stored!)['manga-1']['1'].totalImages).toBe(1);
  });

  it.each([
    ['missing', null],
    ['corrupt', '{"manga-1":{"1":{"mang'],
  ])('rebuilds a %s index from the files on disk', async (_case, stored) => {
    seedChapter('manga-1', '1');
    seedChapter('manga-1', '2');
    // A half-finished chapter has pages but no metadata file.
    mockDirStore.add('mock-docs/downloads/manga_manga-1/chapter_3');
    if (stored) {
      await AsyncStorage.setItem('chapter_downloads_metadata', stored);
    }

    expect(
      await chapterStorageService.getDownloadedChapters('manga-1')
    ).toEqual(['1', '2']);
    expect((await chapterStorageService.getStorageStats()).totalSize).toBe(
      4096
    );
  });

  it('fails the chapter when the disk is too full to finish it', async () => {
    await chapterStorageService.downloadAndSaveImage('manga-1', '7', page(1));
    mockDiskFull = true;

    await expect(
      chapterStorageService.saveChapterImages('manga-1', '7', [page(1)])
    ).rejects.toThrow('No space left on device');
    expect(
      await chapterStorageService.isChapterDownloaded('manga-1', '7')
    ).toBe(false);
  });

  it('finishes moving legacy downloads before anything reads them', async () => {
    seedChapter('old', '1', { root: 'mock-cache' });

    const images = await chapterStorageService.getChapterImages('old', '1');

    expect(images?.[0]?.localPath).toContain('mock-docs/');
  });

  it('keeps legacy chapters when the manga also has new downloads', async () => {
    seedChapter('old', '1', { root: 'mock-cache' });
    seedChapter('old', '2');

    expect(await chapterStorageService.isChapterDownloaded('old', '1')).toBe(
      true
    );
  });

  it('lists chapters in reading order', async () => {
    for (const number of ['10', '9', '1', '9.5']) {
      await chapterStorageService.saveChapterImages('manga-1', number, [
        page(1),
      ]);
    }

    expect(
      await chapterStorageService.getDownloadedChapters('manga-1')
    ).toEqual(['1', '9', '9.5', '10']);
  });
});
