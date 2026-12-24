import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { AppState, AppStateStatus } from 'react-native';
import {
  DownloadQueueItem,
  QueueStatus,
  DownloadStatus,
  DownloadItem,
  DownloadErrorType,
  DownloadResult,
} from '@/types/download';
import { DownloadQueue } from '@/types/downloadInterfaces';
import { isDebugEnabled } from '@/constants/env';
import { chapterStorageService } from './chapterStorageService';

// Lazy import to avoid circular dependency with batchDownloadOrchestrator
const getOrchestrator = () =>
  require('./batchDownloadOrchestrator').batchDownloadOrchestrator;

// Queue configuration
const QUEUE_STORAGE_KEY = 'download_queue';

interface QueueState {
  items: DownloadQueueItem[];
  activeDownloads: Map<string, DownloadItem>;
  isPaused: boolean;
  isProcessing: boolean;
}

interface PersistedQueueData {
  items: DownloadQueueItem[];
  activeDownloads: DownloadItem[];
  isPaused: boolean;
  lastProcessed: number;
}

export interface ActiveWebViewRequest {
  id: string; // Download ID
  mangaId: string;
  chapterNumber: string;
  url: string;
  attempt: number;
}

class DownloadQueueService implements DownloadQueue {
  private static instance: DownloadQueueService;
  private state: QueueState;
  private initialized: boolean = false;
  private initializing: Promise<void> | null = null;
  private saveTimer: any = null;
  private static readonly SAVE_DEBOUNCE_MS = 2000;

  // WebView Coordination
  private activeWebViewRequest: ActiveWebViewRequest | null = null;
  private webViewListeners: Set<
    (request: ActiveWebViewRequest | null) => void
  > = new Set();
  private currentDownloadResolver:
    ((data: { chapterId: string; vrfToken: string }) => void) | null = null;
  private currentDownloadRejecter: ((error: Error) => void) | null = null;

  // Event listeners for queue updates
  private listeners: Set<(status: QueueStatus) => void> = new Set();

  private getDownloadManagerService() {
    const { downloadManagerService } =
      require('./downloadManager') as typeof import('./downloadManager');
    return downloadManagerService;
  }

  private constructor() {
    this.state = {
      items: [],
      activeDownloads: new Map(),
      isPaused: false,
      isProcessing: false,
    };
  }

  static getInstance(): DownloadQueueService {
    if (!DownloadQueueService.instance) {
      DownloadQueueService.instance = new DownloadQueueService();
    }
    return DownloadQueueService.instance;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.initializing) return this.initializing;
    this.initializing = this.initializeQueue().finally(() => {
      this.initializing = null;
    });
    return this.initializing;
  }

  private async initializeQueue(): Promise<void> {
    try {
      await this.loadQueueFromStorage();
      await this.setupAppStateHandling();
      this.initialized = true;

      if (isDebugEnabled()) {
        console.log('Download queue service initialized');
      }

      // Auto-resume: Start processing if we have items
      setTimeout(() => {
        if (!this.state.isPaused && this.state.items.length > 0) {
          this.processQueue();
        }
      }, 500);
    } catch (error) {
      this.initialized = false;
      console.error('Failed to initialize download queue:', error);
      throw error;
    }
  }

  private async setupAppStateHandling(): Promise<void> {
    AppState.addEventListener('change', this.handleAppStateChange.bind(this));
    NetInfo.addEventListener(({ isConnected }) => {
      if (isConnected) void this.processQueue();
    });
  }

  private async handleAppStateChange(
    nextAppState: AppStateStatus
  ): Promise<void> {
    if (nextAppState === 'background') {
      // The app may be closed before the save timer fires.
      await this.saveQueueToStorage();
    } else if (nextAppState === 'active') {
      void this.processQueue();
    }
  }

  private async isOffline(): Promise<boolean> {
    try {
      return (await NetInfo.fetch()).isConnected === false;
    } catch {
      return false;
    }
  }

  private async loadQueueFromStorage(): Promise<void> {
    try {
      const stored = await AsyncStorage.getItem(QUEUE_STORAGE_KEY);
      if (stored) {
        const data: PersistedQueueData = JSON.parse(stored);

        // Start with stored items
        const restoredItems = data.items || [];

        // CRITICAL: Any "active" downloads from the previous session are now technically "interrupted".
        // We must put them back into the QUEUE to be restarted.
        if (data.activeDownloads && data.activeDownloads.length > 0) {
          const activeAsQueueItems: DownloadQueueItem[] =
            data.activeDownloads.map((download) => ({
              id: download.id,
              mangaId: download.mangaId,
              mangaTitle: download.mangaTitle,
              chapterNumber: download.chapterNumber,
              chapterUrl: download.chapterUrl,
              priority: 2, // High priority for interrupted
              addedAt: download.createdAt,
            }));

          for (const item of activeAsQueueItems) {
            if (!restoredItems.some((existing) => existing.id === item.id)) {
              restoredItems.push(item);
            }
          }
        }

        this.state.items = restoredItems;
        this.state.activeDownloads.clear(); // Clear active, they are now in queue
        this.state.isPaused = data.isPaused || false;

        this.sortQueueByPriority();

        if (isDebugEnabled()) {
          console.log(
            `Loaded ${this.state.items.length} items from queue storage`
          );
        }
      }
    } catch (error) {
      console.error('Failed to load queue from storage:', error);
      this.state.items = [];
      this.state.isPaused = false;
    }
  }

  private async saveQueueToStorage(): Promise<void> {
    try {
      // When saving, if we have an active download, we should save it as 'active'
      // so we know what was running.
      const data: PersistedQueueData = {
        items: this.state.items,
        activeDownloads: Array.from(this.state.activeDownloads.values()),
        isPaused: this.state.isPaused,
        lastProcessed: Date.now(),
      };

      await AsyncStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(data));
    } catch (error) {
      console.error('Failed to save queue to storage:', error);
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;

    this.saveTimer = setTimeout(async () => {
      this.saveTimer = null;
      try {
        await this.saveQueueToStorage();
      } catch (error) {
        console.error('Error in scheduled queue save:', error);
      }
    }, DownloadQueueService.SAVE_DEBOUNCE_MS);
  }

  private notifyListeners(): void {
    const status = this.getQueueStatusSync();
    this.listeners.forEach((listener) => {
      try {
        listener(status);
      } catch (error) {
        console.error('Error in queue status listener:', error);
      }
    });
  }

  private getQueueStatusSync(): QueueStatus {
    return {
      totalItems: this.state.items.length + this.state.activeDownloads.size,
      activeDownloads: this.state.activeDownloads.size,
      queuedItems: this.state.items.length,
      isPaused: this.state.isPaused,
      isProcessing: this.state.isProcessing,
    };
  }

  async addToQueue(item: DownloadQueueItem): Promise<void> {
    await this.initialize();

    // Check if item already exists
    const exists =
      this.state.items.some((queueItem) => queueItem.id === item.id) ||
      this.state.activeDownloads.has(item.id);

    if (exists) {
      if (isDebugEnabled())
        console.log(`Item ${item.id} already in queue/active`);
      return;
    }

    this.state.items.push(item);
    this.sortQueueByPriority();

    this.scheduleSave();
    this.notifyListeners();

    if (!this.state.isPaused) {
      this.processQueue();
    }
  }

  private sortQueueByPriority(): void {
    this.state.items.sort((a, b) => {
      if (a.priority !== b.priority) {
        return b.priority - a.priority;
      }
      return a.addedAt - b.addedAt;
    });
  }

  async removeFromQueue(
    mangaId: string,
    chapterNumber: string
  ): Promise<boolean> {
    await this.initialize();

    const initialLength = this.state.items.length;
    this.state.items = this.state.items.filter(
      (item) =>
        !(item.mangaId === mangaId && item.chapterNumber === chapterNumber)
    );

    // The manager also keeps chapters that wait for a connection, and would
    // continue them by itself.
    const targetId = `${mangaId}_${chapterNumber}`;
    this.state.activeDownloads.delete(targetId);
    await this.getDownloadManagerService().cancelDownload(targetId);

    const removed = this.state.items.length < initialLength;
    this.scheduleSave();
    this.notifyListeners();

    // No list shows a half-finished chapter, so its pages would stay for good.
    try {
      if (
        !(await chapterStorageService.isChapterDownloaded(
          mangaId,
          chapterNumber
        ))
      ) {
        await chapterStorageService.deleteChapter(mangaId, chapterNumber);
      }
    } catch (error) {
      console.warn('Failed to delete the pages of a cancelled chapter:', error);
    }
    return removed;
  }

  /** Safe to call at any time: starts the next chapter only when it can run. */
  async processQueue(): Promise<void> {
    await this.initialize();
    if (
      this.state.isPaused ||
      this.state.isProcessing ||
      this.state.items.length === 0 ||
      AppState.currentState === 'background'
    ) {
      return;
    }

    // Held until the chapter is done, so chapters run strictly one at a time.
    this.state.isProcessing = true;
    const item = (await this.isOffline())
      ? undefined
      : this.state.items.shift();
    if (!item) {
      this.state.isProcessing = false;
      return;
    }

    // Move to active
    const downloadItem: DownloadItem = {
      id: item.id,
      mangaId: item.mangaId,
      mangaTitle: item.mangaTitle,
      chapterNumber: item.chapterNumber,
      chapterUrl: item.chapterUrl,
      status: DownloadStatus.DOWNLOADING,
      progress: 0,
      totalImages: 0,
      downloadedImages: 0,
      createdAt: item.addedAt,
      updatedAt: Date.now(),
    };

    this.state.activeDownloads.set(item.id, downloadItem);
    this.scheduleSave();
    this.notifyListeners();

    try {
      const result = await this.executeDownload(item);
      const isInterrupted = await this.wasInterrupted(result);
      // Cancelled: not a failure, and a new batch may have started since.
      if (!result.success && !this.state.activeDownloads.has(item.id)) return;
      if (isInterrupted) {
        // Not the chapter's fault: it goes first once downloads can run again.
        this.state.items.unshift(item);
        return;
      }
      if (!result.success) {
        throw new Error(result.error?.message || 'Download failed');
      }

      // Notify batch orchestrator of successful download
      getOrchestrator().handleDownloadEvent({
        type: 'download_completed',
        mangaId: item.mangaId,
        chapterNumber: item.chapterNumber,
      });
    } catch (error) {
      console.error(`Download failed for ${item.id}`, error);

      // Notify batch orchestrator of failed download
      getOrchestrator().handleDownloadEvent({
        type: 'download_failed',
        mangaId: item.mangaId,
        chapterNumber: item.chapterNumber,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.state.activeDownloads.delete(item.id);
      this.state.isProcessing = false;
      this.scheduleSave();
      this.notifyListeners();

      // Small delay to let UI breathe and cleanup
      setTimeout(() => this.processQueue(), 500);
    }
  }

  /** Stopped by the app going to the background or losing its connection. */
  private async wasInterrupted({ error }: DownloadResult): Promise<boolean> {
    if (error?.type === DownloadErrorType.CANCELLED) return error.retryable;
    return (
      error?.type === DownloadErrorType.NETWORK_ERROR &&
      (await this.isOffline())
    );
  }

  private executeDownload(item: DownloadQueueItem): Promise<DownloadResult> {
    const downloadManagerService = this.getDownloadManagerService();

    // Use the shared online-reader API path (MangaFireVrfHost). No per-chapter
    // WebView intercept is required — that path was unreliable and remounted.
    return downloadManagerService.downloadChapter(
      item.mangaId,
      item.chapterNumber,
      item.chapterUrl,
      item.mangaTitle
    );
  }

  // --- WebView Coordination Logic (legacy host APIs kept for BatchDownloadHost) ---

  // Called by Host (UI)
  subscribeWebView(
    listener: (request: ActiveWebViewRequest | null) => void
  ): () => void {
    this.webViewListeners.add(listener);
    listener(this.activeWebViewRequest);
    return () => this.webViewListeners.delete(listener);
  }

  getActiveWebViewRequest(): ActiveWebViewRequest | null {
    return this.activeWebViewRequest;
  }

  // Called by Host (UI) when WebView succeeds
  handleWebViewIntercepted(chapterId: string, vrfToken: string) {
    this.setActiveWebViewRequest(null); // Hide WebView
    if (this.currentDownloadResolver) {
      this.currentDownloadResolver({ chapterId, vrfToken });
      this.currentDownloadResolver = null;
      this.currentDownloadRejecter = null;
    }
  }

  // Called by Host (UI) when WebView fails
  handleWebViewError(error: string) {
    this.setActiveWebViewRequest(null);
    if (this.currentDownloadRejecter) {
      this.currentDownloadRejecter(new Error(error));
      this.currentDownloadResolver = null;
      this.currentDownloadRejecter = null;
    }
  }

  private setActiveWebViewRequest(request: ActiveWebViewRequest | null) {
    this.activeWebViewRequest = request;
    this.webViewListeners.forEach((l) => l(request));
  }

  // --- Standard Public API ---

  /** Manager notifications update bookkeeping without calling the manager again. */
  async updateDownloadState(
    downloadId: string,
    status: DownloadStatus
  ): Promise<void> {
    await this.initialize();
    const active = this.state.activeDownloads.get(downloadId);
    if (status === DownloadStatus.CANCELLED) {
      this.state.items = this.state.items.filter(
        (item) => item.id !== downloadId
      );
      this.state.activeDownloads.delete(downloadId);
    } else if (active) {
      active.status = status;
      active.updatedAt = Date.now();
    }
    this.scheduleSave();
    this.notifyListeners();
  }

  async pauseQueue(): Promise<void> {
    await this.initialize();
    this.state.isPaused = true;
    this.scheduleSave();
    this.notifyListeners();
  }

  async resumeQueue(): Promise<void> {
    await this.initialize();
    this.state.isPaused = false;
    this.scheduleSave();
    this.notifyListeners();
    this.processQueue();
  }

  async pauseDownload(downloadId: string): Promise<void> {
    // For now, "pausing" a specific download in a strict queue means
    // maybe cancelling it and leaving it in queue?
    // Or just pausing the whole queue.
    // Current implementation in Manager pauses logic, but here we just update state.
    // Simplest:
    const downloadManagerService = this.getDownloadManagerService();
    await downloadManagerService.pauseDownload(downloadId);
  }

  async resumeDownload(downloadId: string): Promise<void> {
    const downloadManagerService = this.getDownloadManagerService();
    await downloadManagerService.resumeDownload(downloadId);
  }

  async cancelDownload(downloadId: string): Promise<void> {
    const downloadManagerService = this.getDownloadManagerService();
    await downloadManagerService.cancelDownload(downloadId);
  }

  async getQueueStatus(): Promise<QueueStatus> {
    await this.initialize();
    return this.getQueueStatusSync();
  }

  async getActiveDownloads(): Promise<DownloadItem[]> {
    await this.initialize();
    return Array.from(this.state.activeDownloads.values());
  }

  async getQueuedItems(): Promise<DownloadQueueItem[]> {
    await this.initialize();
    return [...this.state.items];
  }

  async getDownloadById(id: string): Promise<DownloadItem | null> {
    await this.initialize();
    return this.state.activeDownloads.get(id) || null;
  }

  async clearQueue(): Promise<void> {
    await this.initialize();
    this.state.items = [];
    this.scheduleSave();
    this.notifyListeners();
  }

  async clearCompleted(): Promise<void> {
    // No-op in new architecture, active downloads are cleared automatically
  }

  async clearCompletedDownloads(): Promise<void> {
    // No-op
  }

  async isInQueue(mangaId: string, chapterNumber: string): Promise<boolean> {
    await this.initialize();
    return (
      this.state.items.some(
        (i) => i.mangaId === mangaId && i.chapterNumber === chapterNumber
      ) ||
      Array.from(this.state.activeDownloads.values()).some(
        (i) => i.mangaId === mangaId && i.chapterNumber === chapterNumber
      )
    );
  }

  // Helpers for Manager to call back (Backward compat)
  async updateDownloadProgress(
    id: string,
    progress: number,
    dl: number,
    total: number
  ) {
    const item = this.state.activeDownloads.get(id);
    if (item) {
      item.progress = progress;
      item.downloadedImages = dl;
      item.totalImages = total;
    }
  }

  // Also called for downloads that never entered the queue (started from a row).
  async completeDownload(_id: string) {
    this.notifyListeners();
  }

  async failDownload(_id: string, _error: string) {
    this.notifyListeners();
  }

  async processQueueInBackground(): Promise<boolean> {
    await this.processQueue();
    // Return true if we have active downloads or items in queue
    return this.state.activeDownloads.size > 0 || this.state.items.length > 0;
  }

  async recoverFromAppRestart(): Promise<void> {
    await this.initialize();
  }

  async saveRecoveryData(): Promise<void> {
    await this.saveQueueToStorage();
  }

  async cleanup(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.listeners.clear();
  }

  addStatusListener(listener: (status: QueueStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  removeStatusListener(listener: (status: QueueStatus) => void): void {
    this.listeners.delete(listener);
  }
}

export const downloadQueueService = DownloadQueueService.getInstance();
