import {
  DownloadItem,
  DownloadResult,
  DownloadStatus,
  DownloadError,
  DownloadErrorType,
  ChapterImage,
  ImageDownloadStatus,
  DownloadProgress as DownloadProgressType,
} from '@/types/download';
import { DownloadManager } from '@/types/downloadInterfaces';
import { imageExtractorService } from './imageExtractor';
import { chapterStorageService } from './chapterStorageService';
import { downloadQueueService } from './downloadQueue';
import {
  downloadErrorHandler,
  StorageErrorContext,
} from './downloadErrorHandler';
import { downloadValidationService } from './downloadValidationService';
// import { downloadNotificationService } from './downloadNotificationService'; // Reserved for future use
import { logger } from '@/utils/logger';
import { isDebugEnabled } from '@/constants/env';
import {
  AppState,
  AppStateStatus,
  NativeEventSubscription,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { loadOnlineChapterImages } from './mangaFireService';

// Download configuration
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_DELAY_BASE = 1000; // Base delay in milliseconds
const RETRY_DELAY_MULTIPLIER = 2; // Exponential backoff multiplier
const CONCURRENT_IMAGE_DOWNLOADS = 3; // Max concurrent image downloads per chapter
const MAX_SKIPPED_PAGES_RATE = 0.2; // Pages the server refuses for good
const PAUSED_DOWNLOAD_STORAGE_KEY = 'download_manager_paused_contexts';

interface RetryConfig {
  attempt: number;
  maxAttempts: number;
  baseDelay: number;
  multiplier: number;
}

interface DownloadProgress {
  downloadId: string;
  mangaId: string;
  mangaTitle: string;
  chapterNumber: string;
  totalImages: number;
  downloadedImages: number;
  failedImages: number;
  progress: number;
  startTime: number;
  lastUpdateTime: number;
  estimatedTimeRemaining?: number;
  downloadSpeed?: number; // bytes per second
  totalBytes: number;
  downloadedBytes: number;
}

interface ProgressUpdateListener {
  (progress: DownloadProgressType): void;
}

interface DownloadContext {
  mangaId: string;
  mangaTitle?: string;
  chapterNumber: string;
  chapterId?: string;
  vrfToken?: string;
  refererUrl?: string;
  chapterUrl?: string;
}

type PauseReason = 'user' | 'app_state' | 'error';

interface PausedDownloadInfo {
  reason: PauseReason;
  timestamp: number;
}

interface StoredPausedDownload {
  downloadId: string;
  reason: PauseReason;
  timestamp: number;
  context: DownloadContext;
}

/**
 * The source answered, but not with a page. Overload (408/429/503) and gateway
 * faults (502/504/52x) will pass.
 */
const isPageRefused = (error: Error): boolean =>
  /status:? (?!408|429|50[234]|52\d)[45]\d\d|not an image|file is empty|has no url/i.test(
    error.message
  );

class DownloadManagerService implements DownloadManager {
  private static instance: DownloadManagerService;
  private log = logger();
  private activeDownloads: Map<string, DownloadProgress> = new Map();
  /** Every run, including a paused or cancelled one that is still unwinding. */
  private inFlight: Map<string, Promise<DownloadResult>> = new Map();
  private downloadAbortControllers: Map<string, AbortController> = new Map();
  private progressListeners: Map<string, Set<ProgressUpdateListener>> =
    new Map();
  private downloadContexts: Map<string, DownloadContext> = new Map();
  private pausedDownloads: Map<string, PausedDownloadInfo> = new Map();
  private appStateSubscription: NativeEventSubscription | null = null;
  private unsubscribeNetInfo: (() => void) | null = null;
  private wasOffline = false;
  private pausedRestoreAttempted = false;

  private constructor() {}

  static getInstance(): DownloadManagerService {
    if (!DownloadManagerService.instance) {
      DownloadManagerService.instance = new DownloadManagerService();
    }
    return DownloadManagerService.instance;
  }

  private ensureAppStateSubscription(): void {
    if (this.appStateSubscription) {
      return;
    }

    this.appStateSubscription = AppState.addEventListener(
      'change',
      this.handleAppStateChange
    );
    this.unsubscribeNetInfo = NetInfo.addEventListener(({ isConnected }) => {
      if (isConnected === false) {
        this.wasOffline = true;
      } else if (isConnected && this.wasOffline) {
        this.wasOffline = false;
        void this.resumePausedDownloads('error');
      }
    });
  }

  private handleAppStateChange = (nextAppState: AppStateStatus): void => {
    if (isDebugEnabled()) {
      this.log.info('Service', 'App state changed for downloads', {
        nextAppState,
      });
    }

    if (nextAppState === 'background') {
      void this.pauseAllActiveDownloads('app_state');
    } else if (nextAppState === 'active') {
      void this.resumePausedDownloads('app_state');
      void this.resumePausedDownloads('error');
    }
  };

  private async pauseAllActiveDownloads(reason: PauseReason): Promise<void> {
    const downloadIds = Array.from(this.activeDownloads.keys()).filter(
      (downloadId) => !this.pausedDownloads.has(downloadId)
    );

    await Promise.all(
      downloadIds.map(async (downloadId) => {
        try {
          await this.pauseDownload(downloadId, reason);
        } catch (error) {
          this.log.warn(
            'Service',
            'Failed to pause download during lifecycle event',
            {
              downloadId,
              error,
            }
          );
        }
      })
    );
  }

  private async resumePausedDownloads(origin: PauseReason): Promise<void> {
    for (const [downloadId, info] of Array.from(this.pausedDownloads)) {
      if (info.reason !== origin) continue;

      try {
        const context = this.downloadContexts.get(downloadId);
        await this.inFlight.get(downloadId);
        // The queue runs its own chapters again, one at a time.
        if (
          context &&
          (await downloadQueueService.isInQueue(
            context.mangaId,
            context.chapterNumber
          ))
        ) {
          continue;
        }
        if (this.pausedDownloads.get(downloadId) === info) {
          await this.resumeDownload(downloadId);
        }
      } catch (error) {
        this.log.error('Service', 'Failed to resume paused download', {
          downloadId,
          origin,
          error,
        });
      }
    }
  }

  /**
   * Download a chapter using intercepted WebView request data
   * This is the preferred method for mobile as it uses the VRF token and chapter ID
   * captured from the WebView's AJAX request
   */
  async downloadChapterFromInterceptedRequest(
    mangaId: string,
    chapterNumber: string,
    chapterId: string,
    vrfToken: string,
    refererUrl?: string,
    mangaTitle?: string
  ): Promise<DownloadResult> {
    const downloadId = this.generateDownloadId(mangaId, chapterNumber);

    if (isDebugEnabled()) {
      this.log.info(
        'Service',
        'Starting chapter download from intercepted request',
        {
          mangaId,
          mangaTitle,
          chapterNumber,
          chapterId,
          downloadId,
          vrfTokenPreview: vrfToken.substring(0, 30) + '...',
        }
      );
    }

    try {
      // Quick check if already downloaded
      const isAlreadyDownloaded =
        await chapterStorageService.isChapterDownloaded(mangaId, chapterNumber);

      if (isAlreadyDownloaded) {
        if (isDebugEnabled()) {
          this.log.info('Service', 'Chapter already downloaded', {
            downloadId,
          });
        }

        const existingImages = await chapterStorageService.getChapterImages(
          mangaId,
          chapterNumber
        );

        return {
          success: true,
          downloadId,
          chapterImages: existingImages || [],
        };
      }

      const context: DownloadContext = {
        mangaId,
        chapterNumber,
        chapterId,
        vrfToken,
      };

      if (mangaTitle !== undefined) {
        context.mangaTitle = mangaTitle;
      }

      if (refererUrl !== undefined) {
        context.refererUrl = refererUrl;
        context.chapterUrl = refererUrl;
      }

      const abortController = this.initializeActiveDownload(
        downloadId,
        context
      );

      // Perform download using intercepted data
      if (isDebugEnabled()) {
        this.log.info('Service', 'Starting download with retry logic', {
          downloadId,
          maxAttempts: MAX_RETRY_ATTEMPTS,
        });
      }

      const result = await this.performDownloadFromInterceptedRequest(
        mangaId,
        chapterNumber,
        chapterId,
        vrfToken,
        downloadId,
        abortController.signal,
        refererUrl,
        {
          attempt: 1,
          maxAttempts: MAX_RETRY_ATTEMPTS,
          baseDelay: RETRY_DELAY_BASE,
          multiplier: RETRY_DELAY_MULTIPLIER,
        }
      );

      return this.handleDownloadResult(downloadId, context, result);
    } catch (error) {
      // Clean up on error
      this.activeDownloads.delete(downloadId);
      this.downloadAbortControllers.delete(downloadId);
      this.downloadContexts.delete(downloadId);
      this.pausedDownloads.delete(downloadId);

      const downloadError: DownloadError = {
        type: DownloadErrorType.UNKNOWN,
        message: error instanceof Error ? error.message : 'Unknown error',
        retryable: true,
        chapter: chapterNumber,
        mangaId,
      };

      await downloadQueueService.failDownload(
        downloadId,
        downloadError.message
      );

      this.log.error('Service', 'Download failed with exception', {
        downloadId,
        error,
      });

      return {
        success: false,
        error: downloadError,
      };
    }
  }

  /**
   * Download a chapter using the same MangaFire API + VRF host path as online reading.
   * No per-chapter WebView intercept is required.
   */
  async downloadChapter(
    mangaId: string,
    chapterNumber: string,
    chapterUrl: string,
    mangaTitle?: string
  ): Promise<DownloadResult> {
    const downloadId = this.generateDownloadId(mangaId, chapterNumber);

    let running = this.inFlight.get(downloadId);
    while (running) {
      // The button and the queue may start the same chapter: share the run.
      if (this.downloadAbortControllers.has(downloadId)) return running;
      // Paused or cancelled: let it stop writing before starting over.
      await running;
      running = this.inFlight.get(downloadId);
    }

    const run = this.runDownload(downloadId, {
      mangaId,
      chapterNumber,
      chapterUrl,
      ...(mangaTitle !== undefined ? { mangaTitle } : {}),
    }).finally(() => this.inFlight.delete(downloadId));
    this.inFlight.set(downloadId, run);
    return run;
  }

  private async runDownload(
    downloadId: string,
    context: DownloadContext
  ): Promise<DownloadResult> {
    const { mangaId, chapterNumber } = context;
    // Registered before the first await, so a pause right after the tap counts.
    const { signal } = this.initializeActiveDownload(downloadId, context);
    let result: DownloadResult;

    try {
      if (
        await chapterStorageService.isChapterDownloaded(mangaId, chapterNumber)
      ) {
        this.log.info(
          'Service',
          `Chapter ${chapterNumber} already downloaded`,
          { mangaId, chapterNumber }
        );
        const existingImages = await chapterStorageService.getChapterImages(
          mangaId,
          chapterNumber
        );
        result = {
          success: true,
          downloadId,
          chapterImages: existingImages || [],
        };
      } else {
        result = await this.performModernChapterDownload(
          mangaId,
          chapterNumber,
          downloadId,
          signal,
          {
            attempt: 1,
            maxAttempts: MAX_RETRY_ATTEMPTS,
            baseDelay: RETRY_DELAY_BASE,
            multiplier: RETRY_DELAY_MULTIPLIER,
          }
        );
      }
    } catch (error) {
      this.log.error('Service', 'Download failed with exception', {
        downloadId,
        error,
      });
      result = {
        success: false,
        error: {
          type: DownloadErrorType.UNKNOWN,
          message: error instanceof Error ? error.message : 'Unknown error',
          retryable: false,
          chapter: chapterNumber,
          mangaId,
        },
      };
    }

    return this.handleDownloadResult(downloadId, context, result);
  }

  private initializeActiveDownload(
    downloadId: string,
    context: DownloadContext
  ): AbortController {
    this.ensureAppStateSubscription();

    // Persist context for potential resume
    this.downloadContexts.set(downloadId, context);

    const abortController = new AbortController();
    this.downloadAbortControllers.set(downloadId, abortController);

    this.activeDownloads.set(downloadId, {
      downloadId,
      mangaId: context.mangaId,
      mangaTitle: context.mangaTitle || `Manga ${context.mangaId}`,
      chapterNumber: context.chapterNumber,
      totalImages: 0,
      downloadedImages: 0,
      failedImages: 0,
      progress: 0,
      startTime: Date.now(),
      lastUpdateTime: Date.now(),
      totalBytes: 0,
      downloadedBytes: 0,
    });
    this.pausedDownloads.delete(downloadId);

    this.notifyProgressListeners(downloadId, {
      status: DownloadStatus.DOWNLOADING,
      progress: 0,
    });
    void this.persistPausedDownloads();

    return abortController;
  }

  private async handleDownloadResult(
    downloadId: string,
    context: DownloadContext,
    result: DownloadResult
  ): Promise<DownloadResult> {
    const pausedInfo = this.pausedDownloads.get(downloadId);
    const progress = this.activeDownloads.get(downloadId)?.progress ?? 0;

    // Cleanup common resources
    this.activeDownloads.delete(downloadId);
    this.downloadAbortControllers.delete(downloadId);

    if (pausedInfo && !result.success) {
      if (isDebugEnabled()) {
        this.log.info('Service', 'Download paused explicitly', {
          downloadId,
          reason: pausedInfo.reason,
        });
      }

      this.notifyProgressListeners(downloadId, {
        status: DownloadStatus.PAUSED,
        progress,
      });
      void this.persistPausedDownloads();

      return {
        success: false,
        error: {
          type: DownloadErrorType.CANCELLED,
          message: 'Download paused',
          // Paused by the app, not the reader: whoever started it may continue.
          retryable: pausedInfo.reason !== 'user',
          chapter: context.chapterNumber,
          mangaId: context.mangaId,
        },
      };
    }

    if (result.success) {
      this.pausedDownloads.delete(downloadId);
      this.downloadContexts.delete(downloadId);

      // Notify listeners that this download is complete so UI can refresh
      this.notifyProgressListeners(downloadId, {
        status: DownloadStatus.COMPLETED,
        progress: 100,
      });

      try {
        await downloadQueueService.completeDownload(downloadId);
      } catch (error) {
        this.log.error('Service', 'Failed to mark download complete', {
          downloadId,
          error,
        });
      }

      void this.persistPausedDownloads();

      return result;
    }

    if (this.shouldPauseOnError(result.error)) {
      this.pausedDownloads.set(downloadId, {
        reason: 'error',
        timestamp: Date.now(),
      });
      this.notifyProgressListeners(downloadId, {
        status: DownloadStatus.PAUSED,
        progress,
      });

      try {
        await downloadQueueService.updateDownloadState(
          downloadId,
          DownloadStatus.PAUSED
        );
      } catch (error) {
        this.log.error('Service', 'Failed to pause queue item after error', {
          downloadId,
          error,
        });
      }

      if (isDebugEnabled()) {
        this.log.warn('Service', 'Download paused due to recoverable error', {
          downloadId,
          errorType: result.error?.type,
          message: result.error?.message,
        });
      }

      void this.persistPausedDownloads();

      return {
        success: false,
        error: {
          type: result.error?.type ?? DownloadErrorType.UNKNOWN,
          message:
            result.error?.message ??
            'Download paused due to connectivity issues',
          retryable: true,
          chapter: context.chapterNumber,
          mangaId: context.mangaId,
        },
      };
    }

    this.downloadContexts.delete(downloadId);
    this.pausedDownloads.delete(downloadId);
    this.notifyProgressListeners(downloadId, {
      status:
        result.error?.type === DownloadErrorType.CANCELLED
          ? DownloadStatus.CANCELLED
          : DownloadStatus.FAILED,
      progress: 0,
    });

    try {
      await downloadQueueService.failDownload(
        downloadId,
        result.error?.message || 'Unknown error'
      );
    } catch (error) {
      this.log.error('Service', 'Failed to flag download as failed', {
        downloadId,
        error,
      });
    }

    void this.persistPausedDownloads();

    return {
      success: false,
      error: {
        type: result.error?.type ?? DownloadErrorType.UNKNOWN,
        message: result.error?.message || 'Download failed',
        retryable: result.error?.retryable ?? false,
        chapter: context.chapterNumber,
        mangaId: context.mangaId,
      },
    };
  }

  private shouldPauseOnError(error?: DownloadError): boolean {
    if (!error) {
      return false;
    }

    if (error.type === DownloadErrorType.NETWORK_ERROR) {
      return true;
    }

    if (error.type === DownloadErrorType.UNKNOWN && error.retryable !== false) {
      return true;
    }

    return false;
  }

  private async persistPausedDownloads(): Promise<void> {
    try {
      const stored: StoredPausedDownload[] = [];

      for (const [downloadId, info] of this.pausedDownloads.entries()) {
        if (info.reason === 'user') {
          continue;
        }

        const context = this.downloadContexts.get(downloadId);
        if (!context) {
          continue;
        }

        stored.push({
          downloadId,
          reason: info.reason,
          timestamp: info.timestamp,
          context,
        });
      }

      const now = Date.now();
      for (const downloadId of this.activeDownloads.keys()) {
        if (this.pausedDownloads.has(downloadId)) {
          continue;
        }

        const context = this.downloadContexts.get(downloadId);
        if (!context) {
          continue;
        }

        stored.push({
          downloadId,
          reason: 'error',
          timestamp: now,
          context,
        });
      }

      if (stored.length === 0) {
        await AsyncStorage.removeItem(PAUSED_DOWNLOAD_STORAGE_KEY);
        return;
      }

      await AsyncStorage.setItem(
        PAUSED_DOWNLOAD_STORAGE_KEY,
        JSON.stringify(stored)
      );
    } catch (error) {
      this.log.error('Service', 'Failed to persist paused downloads', {
        error,
      });
    }
  }

  private async loadPausedDownloadsFromStorage(): Promise<
    StoredPausedDownload[]
  > {
    try {
      const raw = await AsyncStorage.getItem(PAUSED_DOWNLOAD_STORAGE_KEY);
      if (!raw) {
        return [];
      }

      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return [];
      }

      const sanitized: StoredPausedDownload[] = [];

      for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') {
          continue;
        }

        const { downloadId, reason, timestamp, context } =
          entry as Partial<StoredPausedDownload>;

        if (
          typeof downloadId !== 'string' ||
          (reason !== 'user' && reason !== 'app_state' && reason !== 'error') ||
          typeof timestamp !== 'number' ||
          !context ||
          typeof context !== 'object'
        ) {
          continue;
        }

        if (
          typeof context.mangaId !== 'string' ||
          typeof context.chapterNumber !== 'string'
        ) {
          continue;
        }

        const restoredContext: DownloadContext = {
          mangaId: context.mangaId,
          chapterNumber: context.chapterNumber,
        };

        if (typeof context.mangaTitle === 'string') {
          restoredContext.mangaTitle = context.mangaTitle;
        }

        if (typeof context.chapterUrl === 'string') {
          restoredContext.chapterUrl = context.chapterUrl;
        }

        sanitized.push({
          downloadId,
          reason,
          timestamp,
          context: restoredContext,
        });
      }

      return sanitized;
    } catch (error) {
      this.log.error('Service', 'Failed to load paused downloads', {
        error,
      });
      return [];
    }
  }

  async restorePausedDownloadsAutomatically(): Promise<void> {
    if (this.pausedRestoreAttempted) {
      return;
    }

    this.pausedRestoreAttempted = true;

    // Also starts the chapters the queue still had to do.
    await downloadQueueService.initialize();

    for (const {
      downloadId,
      reason,
      timestamp,
      context,
    } of await this.loadPausedDownloadsFromStorage()) {
      // Started again before this ran.
      if (this.activeDownloads.has(downloadId)) continue;
      this.downloadContexts.set(downloadId, context);
      this.pausedDownloads.set(downloadId, { reason, timestamp });
    }

    await this.resumePausedDownloads('app_state');
    await this.resumePausedDownloads('error');
  }

  /**
   * Resolve pages via the shared online reader API (MangaFireVrfHost),
   * then persist images with the normal download pipeline.
   */
  private async performModernChapterDownload(
    mangaId: string,
    chapterNumber: string,
    downloadId: string,
    signal: AbortSignal,
    retryConfig: RetryConfig
  ): Promise<DownloadResult> {
    try {
      if (signal.aborted) {
        throw new Error('Download cancelled');
      }

      if (isDebugEnabled()) {
        this.log.info(
          'Service',
          `Modern download attempt ${retryConfig.attempt}/${retryConfig.maxAttempts}`,
          {
            downloadId,
            mangaId,
            chapterNumber,
            attempt: retryConfig.attempt,
          }
        );
      }

      const storageStats = await chapterStorageService.getStorageStats();
      const estimatedSize = 10 * 1024 * 1024;
      if (storageStats.availableSpace < estimatedSize) {
        const storageContext: StorageErrorContext = {
          availableSpace: storageStats.availableSpace,
          requiredSpace: estimatedSize,
          totalUsage: storageStats.totalSize,
          maxStorage: storageStats.totalSize + storageStats.availableSpace,
          canCleanup: storageStats.totalChapters > 0,
        };

        const recoveryResult = await downloadErrorHandler.handleStorageError(
          new Error('Insufficient storage space'),
          downloadId,
          storageContext,
          { mangaId, chapterNumber }
        );

        if (!recoveryResult.shouldRetry) {
          return {
            success: false,
            error: {
              type: DownloadErrorType.STORAGE_FULL,
              message: recoveryResult.message,
              retryable: false,
              chapter: chapterNumber,
              mangaId,
            },
          };
        }

        if (recoveryResult.delay) {
          await this.delay(recoveryResult.delay);
        }
      }

      if (isDebugEnabled()) {
        this.log.info('Service', 'Resolving chapter pages via MangaFire API', {
          downloadId,
          mangaId,
          chapterNumber,
        });
      }

      const resolvedImages = await loadOnlineChapterImages(
        mangaId,
        chapterNumber
      );
      const images: ChapterImage[] = resolvedImages
        .map((image) => ({
          pageNumber: image.pageNumber,
          originalUrl: image.originalUrl || image.localPath || '',
          downloadStatus: ImageDownloadStatus.PENDING,
        }))
        .filter((image) => image.originalUrl.trim() !== '');

      if (!images.length) {
        throw new Error('No images found in chapter');
      }

      const progress = this.activeDownloads.get(downloadId);
      if (progress) {
        progress.totalImages = images.length;
        await downloadQueueService.updateDownloadProgress(
          downloadId,
          0,
          0,
          images.length
        );
      }

      if (signal.aborted) {
        throw new Error('Download cancelled');
      }

      const downloadedImages = await this.downloadImages(
        images,
        downloadId,
        signal,
        mangaId,
        chapterNumber,
        retryConfig.attempt >= retryConfig.maxAttempts
      );

      if (signal.aborted) {
        throw new Error('Download cancelled');
      }

      const completedImages = downloadedImages.filter(
        (img) => img.downloadStatus === ImageDownloadStatus.COMPLETED
      );
      await chapterStorageService.saveChapterImages(
        mangaId,
        chapterNumber,
        completedImages
      );

      const persistedImages = await chapterStorageService.getChapterImages(
        mangaId,
        chapterNumber
      );
      const persistedCount =
        persistedImages?.filter(
          (img) => img.downloadStatus === ImageDownloadStatus.COMPLETED
        ).length ?? 0;
      const requiredCount = Math.ceil(images.length * 0.8);
      if (persistedCount < requiredCount) {
        throw new Error(
          `Chapter files missing after download: found ${persistedCount}, expected at least ${requiredCount}`
        );
      }

      // Skip full-file scans when every page landed on disk — saves seconds.
      if (persistedCount < images.length) {
        const validationResult =
          await downloadValidationService.validateChapterIntegrity(
            mangaId,
            chapterNumber,
            {
              validateFileSize: true,
              validateFormat: false,
              validateContent: false,
              checkDimensions: false,
              deepScan: false,
              repairCorrupted: false,
            }
          );

        if (
          !validationResult.isValid &&
          validationResult.integrityScore < 30 &&
          validationResult.recommendedAction === 'redownload_corrupted' &&
          retryConfig.attempt < retryConfig.maxAttempts
        ) {
          await chapterStorageService.deleteChapter(mangaId, chapterNumber);
          await this.delay(2000);
          return this.performModernChapterDownload(
            mangaId,
            chapterNumber,
            downloadId,
            signal,
            { ...retryConfig, attempt: retryConfig.attempt + 1 }
          );
        }

        if (
          !validationResult.isValid &&
          validationResult.integrityScore < 30 &&
          persistedCount === 0
        ) {
          throw new Error(
            `Chapter validation failed: integrity score ${validationResult.integrityScore}%`
          );
        }
      }

      this.log.info(
        'Service',
        `Downloaded chapter ${chapterNumber} (${persistedCount} pages)`,
        {
          mangaId,
          chapterNumber,
          pages: persistedCount,
        }
      );

      return {
        success: true,
        downloadId,
        chapterImages: persistedImages || downloadedImages,
      };
    } catch (error) {
      if (signal.aborted) {
        return {
          success: false,
          error: {
            type: DownloadErrorType.CANCELLED,
            message: 'Download was cancelled',
            retryable: false,
            chapter: chapterNumber,
            mangaId,
          },
        };
      }

      const recoveryResult = await downloadErrorHandler.handleDownloadError(
        error instanceof Error ? error : new Error('Unknown error'),
        downloadId,
        {
          mangaId,
          chapterNumber,
          attemptNumber: retryConfig.attempt,
        }
      );

      if (
        recoveryResult.shouldRetry &&
        retryConfig.attempt < retryConfig.maxAttempts
      ) {
        const isNowComplete = await chapterStorageService.isChapterDownloaded(
          mangaId,
          chapterNumber
        );
        if (isNowComplete) {
          const existingImages = await chapterStorageService.getChapterImages(
            mangaId,
            chapterNumber
          );
          return {
            success: true,
            downloadId,
            chapterImages: existingImages || [],
          };
        }

        if (recoveryResult.delay) {
          await this.delay(recoveryResult.delay);
        }

        return this.performModernChapterDownload(
          mangaId,
          chapterNumber,
          downloadId,
          signal,
          { ...retryConfig, attempt: retryConfig.attempt + 1 }
        );
      }

      return {
        success: false,
        error: {
          type: this.categorizeError(error),
          message:
            recoveryResult.message ||
            (error instanceof Error ? error.message : 'Unknown error'),
          retryable: recoveryResult.shouldRetry,
          chapter: chapterNumber,
          mangaId,
        },
      };
    }
  }

  /**
   * Perform download using intercepted WebView request data
   * This bypasses the need to fetch and parse HTML
   */
  private async performDownloadFromInterceptedRequest(
    mangaId: string,
    chapterNumber: string,
    chapterId: string,
    vrfToken: string,
    downloadId: string,
    signal: AbortSignal,
    refererUrl: string | undefined,
    retryConfig: RetryConfig
  ): Promise<DownloadResult> {
    try {
      if (signal.aborted) {
        throw new Error('Download cancelled');
      }

      if (isDebugEnabled()) {
        this.log.info(
          'Service',
          `Download attempt ${retryConfig.attempt}/${retryConfig.maxAttempts}`,
          {
            downloadId,
            chapterId,
            attempt: retryConfig.attempt,
            maxAttempts: retryConfig.maxAttempts,
          }
        );
      }

      // Step 1: Check storage space
      if (isDebugEnabled()) {
        this.log.info('Service', 'Step 1: Checking storage space', {
          downloadId,
        });
      }

      const storageStats = await chapterStorageService.getStorageStats();
      const estimatedSize = 10 * 1024 * 1024; // Estimate 10MB per chapter

      if (storageStats.availableSpace < estimatedSize) {
        const storageContext: StorageErrorContext = {
          availableSpace: storageStats.availableSpace,
          requiredSpace: estimatedSize,
          totalUsage: storageStats.totalSize,
          maxStorage: storageStats.totalSize + storageStats.availableSpace,
          canCleanup: storageStats.totalChapters > 0,
        };

        const recoveryResult = await downloadErrorHandler.handleStorageError(
          new Error('Insufficient storage space'),
          downloadId,
          storageContext,
          { mangaId, chapterNumber }
        );

        if (!recoveryResult.shouldRetry) {
          return {
            success: false,
            error: {
              type: DownloadErrorType.STORAGE_FULL,
              message: recoveryResult.message,
              retryable: false,
              chapter: chapterNumber,
              mangaId,
            },
          };
        }

        if (recoveryResult.delay) {
          await this.delay(recoveryResult.delay);
        }
      }

      if (isDebugEnabled()) {
        this.log.info('Service', 'Storage check passed', {
          downloadId,
          availableSpace: storageStats.availableSpace,
        });
      }

      // Step 2: Extract images using intercepted data (no HTML fetching needed!)
      if (isDebugEnabled()) {
        this.log.info('Service', 'Step 2: Extracting images from AJAX API', {
          downloadId,
          chapterId,
          vrfTokenPreview: vrfToken.substring(0, 30) + '...',
        });
      }

      const images =
        await imageExtractorService.extractImagesFromInterceptedRequest(
          chapterId,
          vrfToken,
          refererUrl
        );

      if (!images || images.length === 0) {
        throw new Error('No images found in chapter');
      }

      if (isDebugEnabled()) {
        this.log.info('Service', `Found ${images.length} images`, {
          downloadId,
          imageCount: images.length,
          sampleUrls: images.slice(0, 3).map((img) => img.originalUrl),
        });
      }

      // Update progress with total image count
      const progress = this.activeDownloads.get(downloadId);
      if (progress) {
        progress.totalImages = images.length;
        await downloadQueueService.updateDownloadProgress(
          downloadId,
          0,
          0,
          images.length
        );
      }

      if (signal.aborted) {
        throw new Error('Download cancelled');
      }

      // Step 3: Download images
      if (isDebugEnabled()) {
        this.log.info('Service', 'Step 3: Downloading images', {
          downloadId,
          totalImages: images.length,
          concurrentDownloads: CONCURRENT_IMAGE_DOWNLOADS,
        });
      }

      const downloadedImages = await this.downloadImages(
        images,
        downloadId,
        signal,
        mangaId,
        chapterNumber,
        retryConfig.attempt >= retryConfig.maxAttempts
      );

      if (signal.aborted) {
        throw new Error('Download cancelled');
      }

      if (isDebugEnabled()) {
        this.log.info('Service', 'All images downloaded', {
          downloadId,
          successCount: downloadedImages.filter(
            (img) => img.downloadStatus === ImageDownloadStatus.COMPLETED
          ).length,
          failedCount: downloadedImages.filter(
            (img) => img.downloadStatus === ImageDownloadStatus.FAILED
          ).length,
        });
      }

      // Step 4: Finalize chapter metadata for images already on disk
      if (isDebugEnabled()) {
        this.log.info('Service', 'Step 4: Saving to storage', {
          downloadId,
        });
      }

      try {
        const completedImages = downloadedImages.filter(
          (img) => img.downloadStatus === ImageDownloadStatus.COMPLETED
        );
        await chapterStorageService.saveChapterImages(
          mangaId,
          chapterNumber,
          completedImages
        );

        if (isDebugEnabled()) {
          this.log.info('Service', 'Saved to storage', {
            downloadId,
          });
        }
      } catch (storageError) {
        const errorMessage =
          storageError instanceof Error
            ? storageError.message
            : String(storageError);

        // Check if it's just "already exists" errors - this means we already have the files
        if (
          errorMessage.includes('already exists') ||
          errorMessage.includes('Destination already exists')
        ) {
          if (isDebugEnabled()) {
            this.log.info(
              'Service',
              'Files already exist in storage (previous download)',
              {
                downloadId,
              }
            );
          }
          // This is not actually an error - the chapter is already downloaded
        } else {
          // This is a real storage error
          throw storageError;
        }
      }

      // Verify files are actually readable before claiming success
      const persistedImages = await chapterStorageService.getChapterImages(
        mangaId,
        chapterNumber
      );
      const persistedCount = persistedImages?.length ?? 0;
      const requiredCount = Math.ceil(downloadedImages.length * 0.8);

      if (persistedCount < requiredCount) {
        throw new Error(
          `Chapter files missing after download: found ${persistedCount}, expected at least ${requiredCount}`
        );
      }

      // Step 5: Validate chapter integrity
      if (isDebugEnabled()) {
        this.log.info('Service', 'Step 5: Validating chapter integrity', {
          downloadId,
        });
      }

      const validationResult =
        await downloadValidationService.validateChapterIntegrity(
          mangaId,
          chapterNumber,
          {
            validateFileSize: true,
            validateFormat: false,
            validateContent: false,
            checkDimensions: false,
            deepScan: false,
            repairCorrupted: false,
          }
        );

      if (isDebugEnabled()) {
        this.log.info('Service', 'Validation complete', {
          downloadId,
          isValid: validationResult.isValid,
          integrityScore: validationResult.integrityScore,
        });
      }

      // Handle validation failures - require real on-disk images
      if (!validationResult.isValid && validationResult.integrityScore < 30) {
        if (
          validationResult.recommendedAction === 'redownload_corrupted' &&
          retryConfig.attempt < retryConfig.maxAttempts
        ) {
          this.log.warn('Service', 'Chapter validation failed, retrying', {
            downloadId,
            integrityScore: validationResult.integrityScore,
            attempt: retryConfig.attempt,
          });

          await chapterStorageService.deleteChapter(mangaId, chapterNumber);
          await this.delay(2000);

          return this.performDownloadFromInterceptedRequest(
            mangaId,
            chapterNumber,
            chapterId,
            vrfToken,
            downloadId,
            signal,
            refererUrl,
            { ...retryConfig, attempt: retryConfig.attempt + 1 }
          );
        }

        if (validationResult.integrityScore >= 50) {
          this.log.warn('Service', 'Chapter partially corrupted but keeping', {
            downloadId,
            integrityScore: validationResult.integrityScore,
          });
        } else if (
          persistedCount > 0 &&
          validationResult.integrityScore >= 30
        ) {
          this.log.warn(
            'Service',
            'Validation soft-failed but chapter files exist, continuing',
            {
              downloadId,
              integrityScore: validationResult.integrityScore,
              persistedCount,
            }
          );
        } else {
          throw new Error(
            `Chapter validation failed: integrity score ${validationResult.integrityScore}%`
          );
        }
      }

      // Download completion is now tracked via downloadManagerAtom

      this.log.info(
        'Service',
        `Downloaded chapter ${chapterNumber} (${persistedCount} pages)`,
        {
          mangaId,
          chapterNumber,
          pages: persistedCount,
        }
      );

      return {
        success: true,
        downloadId,
        chapterImages: persistedImages || downloadedImages,
      };
    } catch (error) {
      if (signal.aborted) {
        return {
          success: false,
          error: {
            type: DownloadErrorType.CANCELLED,
            message: 'Download was cancelled',
            retryable: false,
            chapter: chapterNumber,
            mangaId,
          },
        };
      }

      // Use error handler for recovery
      const recoveryResult = await downloadErrorHandler.handleDownloadError(
        error instanceof Error ? error : new Error('Unknown error'),
        downloadId,
        {
          mangaId,
          chapterNumber,
          attemptNumber: retryConfig.attempt,
        }
      );

      if (
        recoveryResult.shouldRetry &&
        retryConfig.attempt < retryConfig.maxAttempts
      ) {
        // Before retrying, check if the chapter is actually already complete
        // This prevents unnecessary retries when storage errors occur but files exist
        const isNowComplete = await chapterStorageService.isChapterDownloaded(
          mangaId,
          chapterNumber
        );

        if (isNowComplete) {
          if (isDebugEnabled()) {
            this.log.info(
              'Service',
              'Chapter completed during error handling, not retrying',
              {
                downloadId,
                attempt: retryConfig.attempt,
              }
            );
          }

          const existingImages = await chapterStorageService.getChapterImages(
            mangaId,
            chapterNumber
          );

          return {
            success: true,
            downloadId,
            chapterImages: existingImages || [],
          };
        }

        if (recoveryResult.delay) {
          await this.delay(recoveryResult.delay);
        }

        return this.performDownloadFromInterceptedRequest(
          mangaId,
          chapterNumber,
          chapterId,
          vrfToken,
          downloadId,
          signal,
          refererUrl,
          { ...retryConfig, attempt: retryConfig.attempt + 1 }
        );
      }

      // Create final error result
      const downloadError: DownloadError = {
        type: this.categorizeError(error),
        message: recoveryResult.message,
        retryable: recoveryResult.shouldRetry,
        chapter: chapterNumber,
        mangaId,
      };

      this.log.error('Service', 'Download failed permanently', {
        downloadId,
        attempts: retryConfig.attempt,
        error: downloadError,
      });

      return {
        success: false,
        error: downloadError,
      };
    }
  }

  /**
   * Download images with concurrent processing and progress tracking.
   * Throws while a retry may still fetch a missing page; pages already on disk
   * are reused by the next attempt.
   */
  private async downloadImages(
    images: ChapterImage[],
    downloadId: string,
    signal: AbortSignal,
    mangaId: string,
    chapterNumber: string,
    isLastAttempt: boolean
  ): Promise<ChapterImage[]> {
    const downloadedImages: ChapterImage[] = [];
    const failures: Error[] = [];
    const progress = this.activeDownloads.get(downloadId);

    if (!progress) {
      throw new Error('Download progress not found');
    }
    // A retry starts counting again.
    progress.downloadedImages = 0;
    progress.failedImages = 0;
    progress.downloadedBytes = 0;
    progress.totalBytes = 0;

    const totalBatches = Math.ceil(images.length / CONCURRENT_IMAGE_DOWNLOADS);
    const mangaLabel = progress.mangaTitle || mangaId;
    let lastLoggedPercent = -1;

    this.log.info(
      'Service',
      `Downloading ${mangaLabel} ch. ${chapterNumber} (${images.length} pages)`,
      {
        mangaId,
        chapterNumber,
        pages: images.length,
        batches: totalBatches,
      }
    );

    // Process images in batches to limit concurrent downloads
    for (let i = 0; i < images.length; i += CONCURRENT_IMAGE_DOWNLOADS) {
      if (signal.aborted) {
        throw new Error('Download cancelled');
      }

      const batch = images.slice(i, i + CONCURRENT_IMAGE_DOWNLOADS);
      const batchNumber = Math.floor(i / CONCURRENT_IMAGE_DOWNLOADS) + 1;

      const batchPromises = batch.map((image) =>
        this.downloadSingleImage(
          image,
          downloadId,
          signal,
          mangaId,
          chapterNumber
        )
      );

      try {
        const batchResults = await Promise.allSettled(batchPromises);

        for (let j = 0; j < batchResults.length; j++) {
          const result = batchResults[j];
          const originalImage = batch[j];

          if (!originalImage || !result) continue;

          if (result.status === 'fulfilled') {
            downloadedImages.push(result.value);
            progress.downloadedImages++;
          } else {
            failures.push(
              result.reason instanceof Error
                ? result.reason
                : new Error(String(result.reason))
            );
            progress.failedImages++;
            downloadedImages.push({
              pageNumber: originalImage.pageNumber,
              originalUrl: originalImage.originalUrl,
              downloadStatus: ImageDownloadStatus.FAILED,
            });
          }
        }

        if (signal.aborted) {
          throw new Error('Download cancelled');
        }

        progress.progress = Math.round(
          (progress.downloadedImages / progress.totalImages) * 100
        );
        progress.lastUpdateTime = Date.now();
        this.updateProgressMetrics(progress);

        await downloadQueueService.updateDownloadProgress(
          downloadId,
          progress.progress,
          progress.downloadedImages,
          progress.totalImages
        );

        this.notifyProgressListeners(
          downloadId,
          this.createProgressUpdate(progress)
        );

        // Milestone logs (~25% steps) — not per page / per batch.
        const milestone =
          progress.progress === 100 ||
          Math.floor(progress.progress / 25) >
            Math.floor(lastLoggedPercent / 25);
        if (milestone && progress.progress !== lastLoggedPercent) {
          lastLoggedPercent = progress.progress;
          this.log.info(
            'Service',
            `${mangaLabel} ch. ${chapterNumber}: ${progress.downloadedImages}/${progress.totalImages} pages (${progress.progress}%)`,
            {
              mangaId,
              chapterNumber,
              downloaded: progress.downloadedImages,
              total: progress.totalImages,
              failed: progress.failedImages,
              batch: `${batchNumber}/${totalBatches}`,
            }
          );
        }

        // This attempt cannot succeed any more: without a connection the
        // remaining pages would only fail one by one.
        if (
          failures.length > images.length * MAX_SKIPPED_PAGES_RATE ||
          batchResults.every(
            (result) =>
              result.status === 'rejected' && !isPageRefused(result.reason)
          )
        ) {
          break;
        }
      } catch (error) {
        this.log.error('Service', 'Batch download error', {
          downloadId,
          batchNumber,
          batchStart: i,
          error,
        });
        throw error;
      }
    }

    if (failures.length > 0) {
      const storageError = failures.find((error) =>
        /space|disk|ENOSPC/i.test(error.message)
      );
      if (storageError) throw storageError;

      // Only pages the source refuses for good may be left out.
      const onlyRefused = failures.every(isPageRefused);
      if (!onlyRefused) {
        throw new Error(
          `Network error: ${failures.length} of ${images.length} pages could not be downloaded`
        );
      }
      if (
        !isLastAttempt ||
        failures.length > images.length * MAX_SKIPPED_PAGES_RATE
      ) {
        throw new Error(
          `The source refused ${failures.length} of ${images.length} pages`
        );
      }
    }

    return downloadedImages;
  }

  /**
   * Download a single image to durable chapter storage with retry-friendly errors.
   */
  private async downloadSingleImage(
    image: ChapterImage,
    downloadId: string,
    signal: AbortSignal,
    mangaId: string,
    chapterNumber: string
  ): Promise<ChapterImage> {
    try {
      const savedImage = await chapterStorageService.downloadAndSaveImage(
        mangaId,
        chapterNumber,
        image,
        signal
      );

      const fileSize = savedImage.fileSize || 0;

      // Update downloaded bytes for progress tracking
      const progress = this.activeDownloads.get(downloadId);
      if (progress) {
        progress.downloadedBytes += fileSize;
        progress.totalBytes += fileSize;
      }

      return savedImage;
    } catch (error) {
      if (!signal.aborted) {
        this.log.warn('Service', `Image ${image.pageNumber} download failed`, {
          downloadId,
          pageNumber: image.pageNumber,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
      throw error;
    }
  }

  /**
   * Get download status for a specific chapter
   */
  async getDownloadStatus(
    mangaId: string,
    chapterNumber: string
  ): Promise<DownloadStatus> {
    const downloadId = this.generateDownloadId(mangaId, chapterNumber);

    // Check if currently downloading
    if (this.activeDownloads.has(downloadId)) {
      return DownloadStatus.DOWNLOADING;
    }

    // Check queue status
    const queueItem = await downloadQueueService.getDownloadById(downloadId);
    if (queueItem) {
      return queueItem.status;
    }

    // Check if already downloaded
    const isDownloaded = await chapterStorageService.isChapterDownloaded(
      mangaId,
      chapterNumber
    );

    return isDownloaded ? DownloadStatus.COMPLETED : DownloadStatus.QUEUED;
  }

  /**
   * Pause an active download
   */
  async pauseDownload(
    downloadId: string,
    reason: PauseReason = 'user'
  ): Promise<void> {
    const context = this.downloadContexts.get(downloadId);

    this.pausedDownloads.set(downloadId, {
      reason,
      timestamp: Date.now(),
    });

    const abortController = this.downloadAbortControllers.get(downloadId);
    if (abortController) {
      this.downloadAbortControllers.delete(downloadId);
      abortController.abort();
    }

    try {
      await downloadQueueService.updateDownloadState(
        downloadId,
        DownloadStatus.PAUSED
      );
    } catch (error) {
      this.log.error('Service', 'Failed to pause queue item', {
        downloadId,
        error,
      });
    }

    if (context) {
      // Pause state is now tracked via downloadManagerAtom
    }

    void this.persistPausedDownloads();

    if (isDebugEnabled()) {
      this.log.info('Service', 'Download paused', {
        downloadId,
        reason,
      });
    }
  }

  /**
   * Resume a paused download
   */
  async resumeDownload(downloadId: string): Promise<void> {
    const pausedInfo = this.pausedDownloads.get(downloadId);
    const context = this.downloadContexts.get(downloadId);

    if (!pausedInfo || !context) {
      if (isDebugEnabled()) {
        this.log.warn('Service', 'No paused download to resume', {
          downloadId,
        });
      }
      return;
    }

    await this.inFlight.get(downloadId);
    // Paused again, cancelled or resumed elsewhere while the old run stopped.
    if (this.pausedDownloads.get(downloadId) !== pausedInfo) return;

    await this.downloadChapter(
      context.mangaId,
      context.chapterNumber,
      context.chapterUrl ?? '',
      context.mangaTitle
    );
  }

  /**
   * Cancel an active download
   */
  async cancelDownload(downloadId: string): Promise<void> {
    const abortController = this.downloadAbortControllers.get(downloadId);
    if (abortController) {
      abortController.abort();
      this.downloadAbortControllers.delete(downloadId);
    }

    this.activeDownloads.delete(downloadId);
    const wasPaused = this.pausedDownloads.delete(downloadId);
    this.downloadContexts.delete(downloadId);
    if (wasPaused) {
      // No run is left to report it, and the row would stay paused for good.
      this.notifyProgressListeners(downloadId, {
        status: DownloadStatus.CANCELLED,
        progress: 0,
      });
    }

    await downloadQueueService.updateDownloadState(
      downloadId,
      DownloadStatus.CANCELLED
    );

    void this.persistPausedDownloads();

    if (isDebugEnabled()) {
      this.log.info('Service', 'Download cancelled', { downloadId });
    }
  }

  /**
   * Get all active downloads
   */
  async getActiveDownloads(): Promise<DownloadItem[]> {
    return downloadQueueService.getActiveDownloads();
  }

  // Progress tracking methods

  /**
   * Add a progress listener for a specific download
   */
  addProgressListener(
    downloadId: string,
    listener: ProgressUpdateListener
  ): () => void {
    if (!this.progressListeners.has(downloadId)) {
      this.progressListeners.set(downloadId, new Set());
    }

    this.progressListeners.get(downloadId)!.add(listener);

    // Return unsubscribe function
    return () => {
      const listeners = this.progressListeners.get(downloadId);
      if (listeners) {
        listeners.delete(listener);
        if (listeners.size === 0) {
          this.progressListeners.delete(downloadId);
        }
      }
    };
  }

  /**
   * Remove a progress listener
   */
  removeProgressListener(
    downloadId: string,
    listener: ProgressUpdateListener
  ): void {
    const listeners = this.progressListeners.get(downloadId);
    if (listeners) {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.progressListeners.delete(downloadId);
      }
    }
  }

  /**
   * Get current progress for a download
   */
  getDownloadProgress(downloadId: string): DownloadProgressType | null {
    const progress = this.activeDownloads.get(downloadId);
    if (!progress) return null;

    return this.createProgressUpdate(progress);
  }

  isDownloadPaused(downloadId: string): boolean {
    return this.pausedDownloads.has(downloadId);
  }

  /**
   * Get progress for all active downloads
   */
  getAllDownloadProgress(): DownloadProgressType[] {
    const progressList: DownloadProgressType[] = [];

    for (const progress of this.activeDownloads.values()) {
      progressList.push(this.createProgressUpdate(progress));
    }

    return progressList;
  }

  /**
   * Update progress metrics (speed, ETA)
   */
  private updateProgressMetrics(progress: DownloadProgress): void {
    const now = Date.now();
    const elapsedTime = now - progress.startTime;

    if (elapsedTime > 0 && progress.downloadedBytes > 0) {
      // Calculate download speed (bytes per second)
      progress.downloadSpeed = progress.downloadedBytes / (elapsedTime / 1000);

      // Estimate remaining time based on current speed and remaining work
      if (progress.downloadSpeed > 0 && progress.totalImages > 0) {
        const remainingImages =
          progress.totalImages - progress.downloadedImages;
        const avgBytesPerImage =
          progress.downloadedBytes / Math.max(progress.downloadedImages, 1);
        const remainingBytes = remainingImages * avgBytesPerImage;

        progress.estimatedTimeRemaining = Math.round(
          remainingBytes / progress.downloadSpeed
        );
      }
    }
  }

  /**
   * Create a progress update object
   */
  private createProgressUpdate(
    progress: DownloadProgress
  ): DownloadProgressType {
    const result: DownloadProgressType = {
      status: DownloadStatus.DOWNLOADING,
      progress: progress.progress,
    };

    if (progress.estimatedTimeRemaining !== undefined) {
      result.estimatedTimeRemaining = progress.estimatedTimeRemaining;
    }

    if (progress.downloadSpeed !== undefined) {
      result.downloadSpeed = progress.downloadSpeed;
    }

    return result;
  }

  /**
   * Notify all progress listeners for a download
   */
  private notifyProgressListeners(
    downloadId: string,
    progressUpdate: DownloadProgressType
  ): void {
    const listeners = this.progressListeners.get(downloadId);
    if (!listeners) return;

    listeners.forEach((listener) => {
      try {
        listener(progressUpdate);
      } catch (error) {
        this.log.error('Service', 'Progress listener error', {
          downloadId,
          error,
        });
      }
    });
  }

  // Utility methods

  private generateDownloadId(mangaId: string, chapterNumber: string): string {
    return `${mangaId}_${chapterNumber}`;
  }

  /*
  private isRetryableError(error: any): boolean { // Reserved for future use
    if (!error) return false;

    const message = error.message?.toLowerCase() || '';

    // Network-related errors are generally retryable
    const retryablePatterns = [
      'network',
      'timeout',
      'connection',
      'fetch',
      'http 5', // 5xx server errors
      'temporary',
      'unavailable',
    ];

    // Non-retryable errors
    const nonRetryablePatterns = [
      'cancelled',
      'abort',
      'http 4', // 4xx client errors (except 429)
      'not found',
      'forbidden',
      'unauthorized',
    ];

    // Check for non-retryable patterns first
    for (const pattern of nonRetryablePatterns) {
      if (message.includes(pattern)) {
        return false;
      }
    }

    // Check for retryable patterns
    for (const pattern of retryablePatterns) {
      if (message.includes(pattern)) {
        return true;
      }
    }

    // Default to retryable for unknown errors
    return true;
  }
  */

  private categorizeError(error: any): DownloadErrorType {
    if (!error) return DownloadErrorType.UNKNOWN;

    const message = error.message?.toLowerCase() || '';

    if (message.includes('cancelled') || message.includes('abort')) {
      return DownloadErrorType.CANCELLED;
    }

    if (
      message.includes('network') ||
      message.includes('fetch') ||
      message.includes('timeout')
    ) {
      return DownloadErrorType.NETWORK_ERROR;
    }

    if (
      message.includes('storage') ||
      message.includes('space') ||
      message.includes('disk')
    ) {
      return DownloadErrorType.STORAGE_FULL;
    }

    if (
      message.includes('parse') ||
      message.includes('extract') ||
      message.includes('images')
    ) {
      return DownloadErrorType.PARSING_ERROR;
    }

    return DownloadErrorType.UNKNOWN;
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Clean up resources and stop all active downloads
   */
  async cleanup(): Promise<void> {
    // Cancel all active downloads
    for (const [
      downloadId,
      abortController,
    ] of this.downloadAbortControllers.entries()) {
      try {
        abortController.abort();
      } catch (error) {
        this.log.warn('Service', 'Error aborting download during cleanup', {
          downloadId,
          error,
        });
      }
    }

    // Clear all data structures
    this.activeDownloads.clear();
    this.downloadAbortControllers.clear();
    this.progressListeners.clear();
    this.downloadContexts.clear();
    this.pausedDownloads.clear();

    try {
      await AsyncStorage.removeItem(PAUSED_DOWNLOAD_STORAGE_KEY);
    } catch (error) {
      this.log.error('Service', 'Failed to clear paused download storage', {
        error,
      });
    }

    if (this.appStateSubscription) {
      this.appStateSubscription.remove();
      this.appStateSubscription = null;
    }
    this.unsubscribeNetInfo?.();
    this.unsubscribeNetInfo = null;

    if (isDebugEnabled()) {
      this.log.info('Service', 'Cleanup completed');
    }
  }
}

// Export singleton instance
export const downloadManagerService = DownloadManagerService.getInstance();
