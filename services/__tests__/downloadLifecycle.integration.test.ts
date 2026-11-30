import AsyncStorage from '@react-native-async-storage/async-storage';
import { createEcosystem } from '@zedux/react';
import { downloadQueueAtom } from '@/atoms/downloadQueueAtom';
import { downloadQueueService } from '../downloadQueue';
import { downloadManagerService } from '../downloadManager';
import { DownloadStatus, type DownloadResult } from '@/types/download';

jest.mock('../mangaFireService', () => ({
  loadOnlineChapterImages: jest.fn(),
}));
jest.mock('../imageExtractor', () => ({ imageExtractorService: {} }));
jest.mock('../downloadValidationService', () => ({
  downloadValidationService: {},
}));
jest.mock('../downloadErrorHandler', () => ({ downloadErrorHandler: {} }));

jest.mock('../batchDownloadOrchestrator', () => ({
  batchDownloadOrchestrator: { handleDownloadEvent: jest.fn() },
}));

const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

describe('download service and atom integration', () => {
  it('restores a queue, starts a real service operation once, and pauses/cancels without recursion', async () => {
    jest.useFakeTimers();
    await AsyncStorage.clear();
    const item = {
      id: 'example_2',
      mangaId: 'example',
      mangaTitle: 'Example',
      chapterNumber: '2',
      chapterUrl: '/chapter/2',
      priority: 1,
      addedAt: 0,
    };
    const persisted = JSON.stringify({
      items: [item],
      activeDownloads: [],
      isPaused: true,
    });
    await AsyncStorage.setItem('download_queue', persisted);
    let finish!: (result: DownloadResult) => void;
    const download = jest
      .spyOn(downloadManagerService, 'downloadChapter')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      );
    const ecosystem = createEcosystem();
    try {
      const queue = ecosystem.getInstance(downloadQueueAtom);
      await jest.advanceTimersByTimeAsync(0);
      await flush();
      expect(queue.getState().queue).toEqual([item]);
      expect(await AsyncStorage.getItem('download_queue')).toBe(persisted);
      expect(download).not.toHaveBeenCalled();

      await queue.exports.resumeQueue();
      await flush();
      expect(download).toHaveBeenCalledTimes(1);
      expect(download).toHaveBeenCalledWith(
        'example',
        '2',
        '/chapter/2',
        'Example'
      );
      expect(queue.getState().activeDownloadIds.has(item.id)).toBe(true);
      await jest.advanceTimersByTimeAsync(2100);
      const activeRecord = JSON.parse(
        (await AsyncStorage.getItem('download_queue'))!
      );
      expect(activeRecord.activeDownloads).toEqual([
        expect.objectContaining({ id: item.id }),
      ]);
      expect(activeRecord.activeDownloadIds).toBeUndefined();

      await downloadQueueService.pauseDownload(item.id);
      expect(downloadManagerService.isDownloadPaused(item.id)).toBe(true);
      expect(
        (await downloadQueueService.getDownloadById(item.id))?.status
      ).toBe(DownloadStatus.PAUSED);
      await downloadQueueService.cancelDownload(item.id);
      expect(downloadManagerService.isDownloadPaused(item.id)).toBe(false);
      expect(await downloadQueueService.isInQueue('example', '2')).toBe(false);
      finish({ success: true });
      await flush();
    } finally {
      ecosystem.destroy();
      download.mockRestore();
      await downloadQueueService.cleanup();
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
});
