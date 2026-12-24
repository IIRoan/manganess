import { act, renderHook } from '@testing-library/react-native';
import { useImageCache, useMangaImageCache } from '../CacheImages';

/** Survives `restart()`, like the disk does. */
const mockDisk = new Map<string, number>();
const mockStorage = new Map<string, string>();
const mockDownload = jest.fn();

jest.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    exists = true;
    constructor(parent: string | Directory, name: string) {
      this.uri = `${typeof parent === 'string' ? parent : parent.uri}/${name}`;
    }
    create() {}
    list() {
      return [...mockDisk.keys()]
        .filter((uri) => uri.startsWith(`${this.uri}/`))
        .map((uri) => new File(uri));
    }
  }
  class File {
    uri: string;
    constructor(parent: string | Directory, name?: string) {
      this.uri = name ? `${(parent as Directory).uri}/${name}` : `${parent}`;
    }
    get name() {
      return this.uri.split('/').pop();
    }
    get exists() {
      return mockDisk.has(this.uri);
    }
    info() {
      return { exists: this.exists, size: mockDisk.get(this.uri) };
    }
    delete() {
      mockDisk.delete(this.uri);
    }
    static downloadFileAsync = (url: string, file: File) =>
      mockDownload(url, file);
  }
  return { Directory, File, Paths: { cache: 'file:///app/cache' } };
});

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => mockStorage.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockStorage.set(key, value);
    }),
  },
}));

const COVERS = 'file:///app/cache/image_cache/manga_covers';
const MEDIUM = 'https://img.test/medium.jpg';
const LARGE = 'https://img.test/large.jpg';

function start() {
  jest.resetModules();
  const storage = require('@react-native-async-storage/async-storage').default;
  return {
    imageCache: require('../CacheImages')
      .imageCache as typeof import('../CacheImages').imageCache,
    getItem: storage.getItem as jest.Mock,
    setItem: storage.setItem as jest.Mock,
  };
}

describe('cover cache', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockDisk.clear();
    mockStorage.clear();
    mockDownload.mockReset();
    mockDownload.mockImplementation(async (_url: string, file: any) => {
      mockDisk.set(file.uri, 1000);
      return file;
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('keeps both sizes of a cover instead of downloading them in turns', async () => {
    const { imageCache } = start();
    const onHome = await imageCache.validateAndUpdateCache('m1', MEDIUM);
    await imageCache.validateAndUpdateCache('m1', LARGE);
    await imageCache.validateAndUpdateCache('m1', MEDIUM);
    await imageCache.validateAndUpdateCache('m1', LARGE);

    expect(mockDownload).toHaveBeenCalledTimes(2);
    expect(mockDisk.has(onHome)).toBe(true);
  });

  it('shows the exact cover offline when it has it, else any cover', async () => {
    const { imageCache } = start();
    const medium = await imageCache.validateAndUpdateCache('m1', MEDIUM);
    const large = await imageCache.validateAndUpdateCache('m1', LARGE);

    expect(await imageCache.getCachedMangaImagePath('m1', LARGE)).toBe(large);
    expect(await imageCache.getCachedMangaImagePath('m1', 'new.jpg')).toBe(
      medium
    );
  });

  it('reuses a preloaded bookmark cover for the card that shows it', async () => {
    const { imageCache } = start();
    await Promise.all([
      imageCache.getCachedImagePath(MEDIUM, 'bookmark'),
      imageCache.validateAndUpdateCache('m1', MEDIUM),
    ]);
    const path = await imageCache.validateAndUpdateCache('m1', MEDIUM);

    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(await imageCache.getCachedMangaImagePath('m1', 'new.jpg')).toBe(
      path
    );
  });

  it('reads the index once when many covers mount together', async () => {
    const { imageCache, getItem } = start();
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        imageCache.validateAndUpdateCache(`m${i}`, `https://img.test/${i}.jpg`)
      )
    );
    expect(getItem).toHaveBeenCalledTimes(1);
  });

  it('does not rewrite the whole index because covers were shown', async () => {
    const first = start();
    await first.imageCache.validateAndUpdateCache('m1', MEDIUM);
    await jest.advanceTimersByTimeAsync(3000);

    const { imageCache, setItem } = start();
    await imageCache.validateAndUpdateCache('m1', MEDIUM);
    await jest.advanceTimersByTimeAsync(3000);
    expect(setItem).not.toHaveBeenCalled();

    // Expiry and eviction still need to know the cover is in use.
    await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    await imageCache.validateAndUpdateCache('m1', MEDIUM);
    await jest.advanceTimersByTimeAsync(3000);
    expect(setItem).toHaveBeenCalledTimes(1);
  });

  it.each(['search', 'manga'] as const)(
    'never keeps half a %s cover after a failed download',
    async (context) => {
      mockDownload.mockImplementation(async (_url: string, file: any) => {
        mockDisk.set(file.uri, 10);
        throw new Error('connection reset');
      });
      const { imageCache } = start();
      const pending = imageCache.getCachedImagePath(MEDIUM, context, 'm1');
      await jest.advanceTimersByTimeAsync(20_000);

      expect(await pending).toBe(MEDIUM);
      expect(mockDisk.size).toBe(0);
    }
  );

  it('removes covers the index lost track of', async () => {
    mockDisk.set(`${COVERS}/m9_abc_123.jpg`, 1000);
    const { imageCache } = start();
    const path = await imageCache.validateAndUpdateCache('m1', MEDIUM);
    await jest.advanceTimersByTimeAsync(20_000);

    expect([...mockDisk.keys()]).toEqual([path]);
  });

  it('finds its covers after an iOS update moved the app folder', async () => {
    const first = start();
    const path = await first.imageCache.validateAndUpdateCache('m1', MEDIUM);
    await jest.advanceTimersByTimeAsync(3000);
    mockStorage.set(
      'image_cache_metadata',
      mockStorage
        .get('image_cache_metadata')!
        .replace('file:///app/', 'file:///old-app/')
    );

    const { imageCache } = start();
    expect(await imageCache.getCachedMangaImagePath('m1', MEDIUM)).toBe(path);
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });

  it('does not show the previous cover on a recycled card', async () => {
    jest.useRealTimers();
    for (const useCover of [
      (id: string, url: string) => useMangaImageCache(id, url),
      (id: string, url: string) => useImageCache(url, 'manga', id),
    ]) {
      const { result, rerender } = renderHook(
        ({ id, url }: { id: string; url: string }) => useCover(id, url),
        { initialProps: { id: 'm1', url: MEDIUM } }
      );
      await act(async () => {});
      expect(result.current).toContain(COVERS);

      mockDownload.mockReturnValue(new Promise(() => {}));
      rerender({ id: 'm2', url: LARGE });
      expect(result.current).toBe(LARGE);
    }
  });
});
