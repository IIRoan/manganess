import { ImageDownloadStatus, type DownloadProgress } from '@/types/download';

/**
 * Runs the real manager, queue, batch orchestrator and error handler together.
 * Only the network, the files on disk and the OS events are simulated.
 */
const mockLoadPages = jest.fn();
jest.mock('../mangaFireService', () => ({
  loadOnlineChapterImages: (...args: unknown[]) => mockLoadPages(...args),
}));
jest.mock('../imageExtractor', () => ({ imageExtractorService: {} }));
jest.mock('@/utils/logger', () => ({
  logger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

const OFFLINE_ERROR = 'Unable to resolve host "cdn.example"';
const MANGA = 'zkz23';

let pagesPerChapter = 10;
let isOnline = true;
/** Chapter -> pages whose file is on disk. */
let savedPages = new Map<string, Set<number>>();
let finishedChapters = new Set<string>();
/** Resolves or rejects one page request. */
let fetchPage: (
  chapter: string,
  page: number,
  signal?: AbortSignal
) => Promise<void>;
let requests: string[] = [];
let runningChapters = new Set<string>();
let mostChaptersAtOnce = 0;

/** Start the app from scratch with whatever the previous run left in storage. */
const startApp = async (
  stored: readonly (readonly [string, string])[] = []
) => {
  jest.resetModules();
  const storage = require('@react-native-async-storage/async-storage');
  await storage.clear();
  for (const [key, value] of stored) await storage.setItem(key, value);

  const NetInfo = require('@react-native-community/netinfo');
  NetInfo.fetch.mockImplementation(async () => ({ isConnected: isOnline }));

  const { chapterStorageService: disk } = require('../chapterStorageService');
  const imagesOf = (chapter: string) =>
    [...(savedPages.get(chapter) ?? [])].map((pageNumber) => ({
      pageNumber,
      originalUrl: '',
      downloadStatus: ImageDownloadStatus.COMPLETED,
    }));
  disk.isChapterDownloaded.mockImplementation(async (_: string, ch: string) =>
    finishedChapters.has(ch)
  );
  disk.getStorageStats.mockImplementation(async () => ({
    totalSize: 0,
    totalChapters: 0,
    availableSpace: 1e12,
  }));
  disk.getChapterImages.mockImplementation(async (_: string, ch: string) =>
    finishedChapters.has(ch) ? imagesOf(ch) : null
  );
  disk.saveChapterImages.mockImplementation(async (_: string, ch: string) => {
    finishedChapters.add(ch);
  });
  disk.deleteChapter.mockImplementation(async (_: string, ch: string) => {
    finishedChapters.delete(ch);
    savedPages.delete(ch);
  });
  disk.downloadAndSaveImage.mockImplementation(
    async (_: string, ch: string, image: any, signal?: AbortSignal) => {
      const pages = savedPages.get(ch) ?? new Set();
      savedPages.set(ch, pages);
      if (!pages.has(image.pageNumber)) {
        requests.push(`${ch}/${image.pageNumber}`);
        runningChapters.add(ch);
        mostChaptersAtOnce = Math.max(mostChaptersAtOnce, runningChapters.size);
        try {
          await fetchPage(ch, image.pageNumber, signal);
        } finally {
          runningChapters.delete(ch);
        }
        pages.add(image.pageNumber);
      }
      return {
        ...image,
        fileSize: 1000,
        downloadStatus: ImageDownloadStatus.COMPLETED,
      };
    }
  );

  const { AppState } = require('react-native');
  AppState.currentState = 'active';
  const emitTo = (mock: jest.Mock, ...args: unknown[]) => {
    for (const call of mock.mock.calls) call[call.length - 1](...args);
  };
  const { downloadManagerService: manager } =
    require('../downloadManager') as typeof import('../downloadManager');
  const { downloadQueueService: queue } =
    require('../downloadQueue') as typeof import('../downloadQueue');
  const { batchDownloadOrchestrator: batches } =
    require('../batchDownloadOrchestrator') as typeof import('../batchDownloadOrchestrator');

  return {
    manager,
    queue,
    batches,
    download: (chapter: string) =>
      manager.downloadChapter(MANGA, chapter, `/chapter/${chapter}`, 'Title'),
    /** The OS ends the process: nothing runs on, only storage survives. */
    kill: async () => {
      const keys = await storage.getAllKeys();
      jest.clearAllTimers();
      return (await storage.multiGet(keys)) as [string, string][];
    },
    setAppState: async (state: string) => {
      AppState.currentState = state;
      emitTo(AppState.addEventListener as jest.Mock, state);
      await wait(0);
    },
    setOnline: async (online: boolean) => {
      isOnline = online;
      emitTo(NetInfo.addEventListener as jest.Mock, { isConnected: online });
      await wait(0);
    },
  };
};

const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);

/** A request that takes a while and stops when the download is paused. */
const slowPage =
  (ms: number) => (_c: string, _p: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });

const chapters = (...numbers: string[]) =>
  numbers.map((number) => ({
    number,
    title: '',
    url: `/chapter/${number}`,
    date: '',
  })) as any[];

describe('download recovery', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    pagesPerChapter = 10;
    isOnline = true;
    savedPages = new Map();
    finishedChapters = new Set();
    requests = [];
    runningChapters = new Set();
    mostChaptersAtOnce = 0;
    fetchPage = async () => {};
    mockLoadPages.mockReset().mockImplementation(async () => {
      if (!isOnline) throw new Error('Network request failed');
      return Array.from({ length: pagesPerChapter }, (_, index) => ({
        pageNumber: index + 1,
        originalUrl: `https://cdn.example/${index + 1}.jpg`,
      }));
    });
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('downloads a chapter once when it is started twice', async () => {
    const app = await startApp();
    fetchPage = slowPage(50);

    const both = Promise.all([app.download('1'), app.download('1')]);
    await wait(1000);

    expect((await both).map((result) => result.success)).toEqual([true, true]);
    expect(mockLoadPages).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(pagesPerChapter);
  });

  it('keeps a pause that is tapped right after the start', async () => {
    const app = await startApp();
    fetchPage = slowPage(50);

    const result = app.download('1');
    await app.manager.pauseDownload(`${MANGA}_1`);
    await wait(1000);

    expect((await result).success).toBe(false);
    expect(app.manager.isDownloadPaused(`${MANGA}_1`)).toBe(true);
    expect(requests).toEqual([]);
  });

  it('finishes after a quick pause and resume', async () => {
    const app = await startApp();
    // The paused request takes a moment to let go.
    fetchPage = (chapter, page, signal) =>
      slowPage(50)(chapter, page, signal).catch(async (error) => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        throw error;
      });
    const updates: string[] = [];
    app.manager.addProgressListener(`${MANGA}_1`, ({ status }) => {
      if (updates[updates.length - 1] !== status) updates.push(status);
    });

    void app.download('1');
    await wait(60);
    await app.manager.pauseDownload(`${MANGA}_1`);
    void app.manager.resumeDownload(`${MANGA}_1`);
    await wait(40);
    expect(app.manager.getDownloadProgress(`${MANGA}_1`)).not.toBeNull();
    await wait(1000);

    expect(finishedChapters.has('1')).toBe(true);
    expect(app.manager.getDownloadProgress(`${MANGA}_1`)).toBeNull();
    expect(updates).toEqual([
      'downloading',
      'paused',
      'downloading',
      'completed',
    ]);
  });

  it('does not finish a chapter whose last pages failed because the connection dropped', async () => {
    const app = await startApp();
    fetchPage = async (_chapter, page) => {
      if (page > 8 && !isOnline) throw new Error(OFFLINE_ERROR);
      if (page === 8) isOnline = false;
    };

    const result = app.download('1');
    await wait(10_000);

    expect(await result).toMatchObject({
      success: false,
      error: { type: 'network_error' },
    });
    expect(finishedChapters.has('1')).toBe(false);

    isOnline = true;
    fetchPage = async () => {};
    void app.manager.resumeDownload(`${MANGA}_1`);
    await wait(1000);
    expect(savedPages.get('1')?.size).toBe(10);
    expect(finishedChapters.has('1')).toBe(true);
  });

  it('skips a page the server keeps refusing, after every retry', async () => {
    const app = await startApp();
    fetchPage = async (_chapter, page) => {
      if (page === 5) throw new Error('response has status: 404');
    };

    const result = app.download('1');
    await wait(10_000);

    expect((await result).success).toBe(true);
    expect(requests.filter((request) => request === '1/5')).toHaveLength(3);
  });

  it('does not finish a chapter that the source refuses mostly', async () => {
    const app = await startApp();
    pagesPerChapter = 60;
    fetchPage = async (_chapter, page) => {
      if (page > 10) throw new Error('response has status 404');
    };

    const result = app.download('1');
    await wait(10_000);

    expect((await result).success).toBe(false);
    expect(finishedChapters.has('1')).toBe(false);
    // Pages 1-10 once, then up to the first batch past 12 failures, three times.
    expect(requests.length).toBeLessThan(60);
  });

  it('never reports more than 100% when a chapter is retried', async () => {
    const app = await startApp();
    fetchPage = async (_chapter, page) => {
      const tries = requests.filter((r) => r === `1/${page}`).length;
      if (page > 5 && page < 10 && tries < 3) throw new Error(OFFLINE_ERROR);
    };
    const updates: DownloadProgress[] = [];
    app.manager.addProgressListener(`${MANGA}_1`, (update) =>
      updates.push(update)
    );

    void app.download('1');
    await wait(10_000);

    expect(finishedChapters.has('1')).toBe(true);
    expect(Math.max(...updates.map((update) => update.progress))).toBe(100);
  });

  it('gives up on the first dead batch instead of trying every page offline', async () => {
    const app = await startApp();
    pagesPerChapter = 60;
    fetchPage = async () => {
      throw new Error(OFFLINE_ERROR);
    };

    void app.download('1');
    await wait(10_000);

    expect(requests).toHaveLength(9);
  });

  it('says what to do when there is no room for more downloads', async () => {
    const app = await startApp();
    const { chapterStorageService } = require('../chapterStorageService');
    chapterStorageService.getStorageStats.mockResolvedValue({
      totalSize: 2 * 1024 ** 3,
      totalChapters: 100,
      availableSpace: 0,
      deviceFreeSpace: 60 * 1024 ** 3,
    });

    const result = await app.download('1');

    expect(result.error).toMatchObject({
      type: 'storage_full',
      message: expect.stringMatching(/2 GB used.*Delete some chapters/),
    });
    expect(requests).toEqual([]);
  });

  it('tells listeners when a download fails', async () => {
    const app = await startApp();
    fetchPage = async () => {
      throw new Error('response has status: 403');
    };
    const updates: string[] = [];
    app.manager.addProgressListener(`${MANGA}_1`, ({ status }) =>
      updates.push(status)
    );

    void app.download('1');
    await wait(10_000);

    expect(updates[updates.length - 1]).toBe('failed');
  });

  it('continues a download after the app was closed halfway', async () => {
    const firstRun = await startApp();
    fetchPage = slowPage(100);
    void firstRun.download('1');
    await wait(150);
    const stored = await firstRun.kill();

    const app = await startApp(stored);
    void app.manager.restorePausedDownloadsAutomatically();
    await wait(5000);

    expect(finishedChapters.has('1')).toBe(true);
  });

  it('starts the saved queue when the app opens', async () => {
    const firstRun = await startApp();
    fetchPage = slowPage(100);
    await firstRun.batches.startBatchDownload(MANGA, chapters('1', '2', '3'));
    await wait(150);
    await firstRun.setAppState('background');
    const stored = await firstRun.kill();

    const app = await startApp(stored);
    void app.manager.restorePausedDownloadsAutomatically();
    await wait(10_000);

    expect([...finishedChapters].sort()).toEqual(['1', '2', '3']);
    expect(mostChaptersAtOnce).toBe(1);
  });

  it('continues a batch in order after the app was in the background', async () => {
    const app = await startApp();
    fetchPage = slowPage(100);
    await app.batches.startBatchDownload(MANGA, chapters('1', '2', '3'));
    await wait(150);

    await app.setAppState('background');
    await wait(5000);
    expect(finishedChapters.size).toBe(0);
    expect(app.batches.getState(MANGA).failedChapters).toEqual([]);

    await app.setAppState('active');
    await wait(10_000);
    expect([...finishedChapters]).toEqual(['1', '2', '3']);
    expect(mostChaptersAtOnce).toBe(1);
  });

  it('stops the running chapter too when a batch is cancelled', async () => {
    const app = await startApp();
    fetchPage = slowPage(50);
    app.batches.updateSessionMetadata(MANGA, 'Title', chapters('1', '2', '3'));
    await app.batches.startBatchDownload(MANGA);
    await wait(60);
    expect(savedPages.get('1')?.size).toBeGreaterThan(0);

    app.batches.cancelBatchDownload(MANGA);
    await wait(10_000);

    expect([...finishedChapters]).toEqual([]);
    // No list shows a half-finished chapter, so its pages must not stay behind.
    expect([...savedPages.keys()]).toEqual([]);
    expect(await app.queue.getQueueStatus()).toMatchObject({ totalItems: 0 });
    // Back to the start, without calling the cancelled chapter a failure.
    expect(app.batches.getState(MANGA)).toMatchObject({
      status: 'idle',
      failedChapters: [],
    });
  });

  it('does not bring a batch back that was cancelled while offline', async () => {
    const app = await startApp();
    fetchPage = async () => {
      if (!isOnline) throw new Error(OFFLINE_ERROR);
      await slowPage(100)('', 0);
    };
    const updates: string[] = [];
    app.manager.addProgressListener(`${MANGA}_1`, ({ status }) => {
      updates.push(status);
    });
    app.batches.updateSessionMetadata(MANGA, 'Title', chapters('1', '2'));
    await app.batches.startBatchDownload(MANGA);
    await wait(150);
    await app.setOnline(false);
    await wait(30_000);
    expect(updates.pop()).toBe('paused');

    app.batches.cancelBatchDownload(MANGA);
    await wait(5000);
    expect(updates.pop()).toBe('cancelled');
    await app.setOnline(true);
    await app.setAppState('background');
    await app.setAppState('active');
    await wait(30_000);

    expect([...finishedChapters]).toEqual([]);
    expect([...savedPages.keys()]).toEqual([]);
  });

  it('does not bring back a chapter that failed before its batch was cancelled', async () => {
    const app = await startApp();
    let isBroken = true;
    fetchPage = async (chapter) => {
      if (chapter === '1' && isBroken) throw new Error('Network timeout');
      await slowPage(5000)('', 0);
    };
    app.batches.updateSessionMetadata(MANGA, 'Title', chapters('1', '2'));
    await app.batches.startBatchDownload(MANGA);
    await wait(20_000);
    expect(app.batches.getState(MANGA).failedChapters).toHaveLength(1);

    app.batches.cancelBatchDownload(MANGA);
    await wait(5000);
    isBroken = false;
    await app.setAppState('background');
    await app.setAppState('active');
    await wait(60_000);

    expect([...finishedChapters]).toEqual([]);
  });

  it('does not count a cancelled chapter against the next batch', async () => {
    const app = await startApp();
    const loadPages = mockLoadPages.getMockImplementation()!;
    mockLoadPages.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return loadPages();
    });
    app.batches.updateSessionMetadata(MANGA, 'Title', chapters('1', '2'));
    await app.batches.startBatchDownload(MANGA);
    await wait(500);
    app.batches.cancelBatchDownload(MANGA);
    await wait(500);

    await app.batches.startBatchDownload(MANGA);
    await wait(6000);
    expect(app.batches.getState(MANGA).failedChapters).toEqual([]);
    await wait(10_000);
    expect([...finishedChapters].sort()).toEqual(['1', '2']);
  });

  it('starts over cleanly when a cancelled chapter is started again at once', async () => {
    const app = await startApp();
    let writing = 0;
    let mostWriting = 0;
    // The cancelled request takes a moment to let go of its file.
    fetchPage = async (chapter, page, signal) => {
      mostWriting = Math.max(mostWriting, ++writing);
      await slowPage(50)(chapter, page, signal).catch(async (error) => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        writing--;
        throw error;
      });
      writing--;
    };
    const first = app.download('1');
    await wait(60);
    const atOnce = mostWriting;
    await app.manager.cancelDownload(`${MANGA}_1`);
    const second = app.download('1');
    await wait(5000);

    expect((await first).success).toBe(false);
    expect((await second).success).toBe(true);
    expect(savedPages.get('1')?.size).toBe(pagesPerChapter);
    expect(mostWriting).toBe(atOnce);
  });

  it('continues a single chapter once the connection is back', async () => {
    const app = await startApp();
    fetchPage = async () => {
      if (!isOnline) throw new Error(OFFLINE_ERROR);
      await slowPage(100)('', 0);
    };
    void app.download('1');
    await wait(150);
    await app.setOnline(false);
    await wait(30_000);
    expect([...finishedChapters]).toEqual([]);

    await app.setOnline(true);
    await wait(10_000);
    expect([...finishedChapters]).toEqual(['1']);
  });

  it('waits for a page behind a short server fault instead of leaving it out', async () => {
    const app = await startApp();
    let isFaulty = true;
    fetchPage = async (_chapter, page) => {
      if (page === 3 && isFaulty) throw new Error('response has status: 502');
    };
    void app.download('1');
    await wait(30_000);
    expect([...finishedChapters]).toEqual([]);

    isFaulty = false;
    await app.setAppState('background');
    await app.setAppState('active');
    await wait(10_000);
    expect([...finishedChapters]).toEqual(['1']);
    expect(savedPages.get('1')?.size).toBe(pagesPerChapter);
  });

  it('stops when the room left is less than a chapter needs', async () => {
    const app = await startApp();
    const { chapterStorageService: disk } = require('../chapterStorageService');
    disk.getStorageStats.mockImplementation(async () => ({
      totalSize: 1e9,
      totalChapters: 5,
      availableSpace: 6 * 1024 * 1024,
    }));
    disk.cleanupOldDownloads = jest.fn(async () => {});

    const result = app.download('1');
    await wait(30_000);

    expect((await result).success).toBe(false);
    expect([...finishedChapters]).toEqual([]);
  });

  it('keeps a finished chapter when its queued copy is cancelled', async () => {
    const app = await startApp();
    finishedChapters.add('1');
    savedPages.set('1', new Set([1]));

    await app.queue.removeFromQueue(MANGA, '1');

    expect([...finishedChapters]).toEqual(['1']);
    expect(savedPages.get('1')?.size).toBe(1);
  });

  it('holds a batch while offline and continues once connected', async () => {
    const app = await startApp();
    fetchPage = async () => {
      if (!isOnline) throw new Error(OFFLINE_ERROR);
      await slowPage(100)('', 0);
    };
    await app.batches.startBatchDownload(MANGA, chapters('1', '2', '3'));
    await wait(150);

    await app.setOnline(false);
    await wait(60_000);
    expect(app.batches.getState(MANGA).failedChapters).toEqual([]);

    await app.setOnline(true);
    await wait(10_000);
    expect([...finishedChapters]).toEqual(['1', '2', '3']);
    expect(mostChaptersAtOnce).toBe(1);
  });

  it('does not refresh queue listeners for page progress', async () => {
    const app = await startApp();
    pagesPerChapter = 60;
    const listener = jest.fn();
    app.queue.addStatusListener(listener);

    await app.queue.addToQueue({
      id: `${MANGA}_1`,
      mangaId: MANGA,
      mangaTitle: 'Title',
      chapterNumber: '1',
      chapterUrl: '/chapter/1',
      priority: 1,
      addedAt: 0,
    });
    await wait(5000);

    expect(finishedChapters.has('1')).toBe(true);
    // Added, started, saved and removed from the queue.
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it('tells queue listeners when a download outside the queue finishes or fails', async () => {
    const app = await startApp();
    const seen: boolean[] = [];
    app.queue.addStatusListener(() => seen.push(finishedChapters.has('1')));

    void app.download('1');
    await wait(5000);
    expect(seen).toEqual([true]);

    fetchPage = async () => {
      throw new Error('response has status: 404');
    };
    void app.download('2');
    await wait(30_000);
    expect(seen).toHaveLength(2);
  });
});
