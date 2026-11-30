import { atom, injectStore, injectEffect, api } from '@zedux/react';
import type { DownloadQueueAtomState } from '@/types/atoms';
import type { DownloadQueueItem } from '@/types/download';
import { downloadQueueService } from '@/services/downloadQueue';
import { logger } from '@/utils/logger';

/** Reactive view of the service queue. Only the service executes and persists it. */
export const downloadQueueAtom = atom('downloadQueue', () => {
  const store = injectStore<DownloadQueueAtomState>({
    queue: [],
    activeDownloadIds: new Set<string>(),
    isPaused: false,
    isProcessing: false,
  });

  injectEffect(() => {
    let disposed = false;
    let revision = 0;
    const refresh = async () => {
      const currentRevision = ++revision;
      try {
        const [status, queue, active] = await Promise.all([
          downloadQueueService.getQueueStatus(),
          downloadQueueService.getQueuedItems(),
          downloadQueueService.getActiveDownloads(),
        ]);
        if (disposed || currentRevision !== revision) return;
        store.setState({
          queue,
          activeDownloadIds: new Set(active.map((item) => item.id)),
          isPaused: status.isPaused,
          isProcessing: status.isProcessing,
        });
      } catch (error) {
        logger().error('Service', 'Failed to refresh download queue', {
          error,
        });
      }
    };
    const unsubscribe = downloadQueueService.addStatusListener(() => {
      void refresh();
    });
    void refresh();
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  return api(store).setExports({
    queueDownload: (item: DownloadQueueItem) =>
      downloadQueueService.addToQueue(item),
    removeFromQueue: (mangaId: string, chapterNumber: string) =>
      downloadQueueService.removeFromQueue(mangaId, chapterNumber),
    clearQueue: () => downloadQueueService.clearQueue(),
    pauseQueue: () => downloadQueueService.pauseQueue(),
    resumeQueue: () => downloadQueueService.resumeQueue(),
    processQueue: () => downloadQueueService.processQueue(),
    isInQueue: (mangaId: string, chapterNumber: string) => {
      const state = store.getState();
      return (
        state.activeDownloadIds.has(`${mangaId}_${chapterNumber}`) ||
        state.queue.some(
          (item) =>
            item.mangaId === mangaId && item.chapterNumber === chapterNumber
        )
      );
    },
  });
});
