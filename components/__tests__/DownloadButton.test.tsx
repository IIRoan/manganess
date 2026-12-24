import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { DownloadErrorType, DownloadStatus } from '@/types/download';

const mockDownloadChapter = jest.fn();
const mockResumeDownload = jest.fn();
const mockIsDownloadPaused = jest.fn();
const mockGetChapterDownloadStatus = jest.fn();
const mockShowToast = jest.fn();
const mockAddProgressListener = jest.fn();

jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: 'dark',
    systemTheme: 'dark',
    actualTheme: 'dark',
  }),
}));

jest.mock('@/utils/haptics', () => ({
  useHapticFeedback: () => ({
    onPress: jest.fn(),
  }),
}));

jest.mock('@/hooks/useToast', () => ({
  useToast: () => ({
    showToast: mockShowToast,
  }),
}));

jest.mock('@zedux/react', () => ({
  useAtomValue: () => ({
    activeDownloads: new Map(),
    pausedDownloads: new Map(),
  }),
}));

jest.mock('@/atoms/downloadManagerAtom', () => ({
  downloadManagerAtom: {},
}));

jest.mock('@/services/downloadManager', () => ({
  downloadManagerService: {
    downloadChapter: (...args: unknown[]) => mockDownloadChapter(...args),
    downloadChapterFromInterceptedRequest: jest.fn(),
    addProgressListener: (...args: unknown[]) =>
      mockAddProgressListener(...args),
    pauseDownload: jest.fn(),
    resumeDownload: (...args: unknown[]) => mockResumeDownload(...args),
    isDownloadPaused: (...args: unknown[]) => mockIsDownloadPaused(...args),
  },
}));

jest.mock('@/services/downloadStatusService', () => ({
  downloadStatusService: {
    getChapterDownloadStatus: (...args: unknown[]) =>
      mockGetChapterDownloadStatus(...args),
  },
}));

jest.mock('@/components/HiddenChapterWebView', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: () => <Text testID="hidden-chapter-webview">webview</Text>,
  };
});

jest.mock('@/utils/logger', () => ({
  logger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

jest.mock('@/constants/env', () => ({
  isDebugEnabled: jest.fn(() => false),
}));

import DownloadButton from '@/components/DownloadButton';

describe('DownloadButton', () => {
  beforeEach(() => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.clearAllMocks();
    mockAddProgressListener.mockReturnValue(jest.fn());
    mockIsDownloadPaused.mockReturnValue(false);
    mockGetChapterDownloadStatus.mockResolvedValue({
      status: DownloadStatus.QUEUED,
      progress: 0,
      estimatedTimeRemaining: undefined,
    });
    mockDownloadChapter.mockResolvedValue({
      success: true,
      downloadId: 'zkz23_40',
      chapterImages: [{ pageNumber: 1 }],
    });
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('starts downloads through downloadChapter without mounting a chapter WebView', async () => {
    const { getByRole, queryByTestId, unmount } = render(
      <DownloadButton
        mangaId="zkz23"
        chapterNumber="40"
        chapterUrl="/chapter/9333700"
        variant="icon"
      />
    );

    await waitFor(() => {
      expect(mockGetChapterDownloadStatus).toHaveBeenCalled();
    });

    fireEvent.press(getByRole('button'));

    await waitFor(() => {
      expect(mockDownloadChapter).toHaveBeenCalledWith(
        'zkz23',
        '40',
        '/chapter/9333700',
        undefined
      );
    });

    expect(queryByTestId('hidden-chapter-webview')).toBeNull();
    unmount();
  });

  const renderButton = (onDownloadError = jest.fn()) =>
    render(
      <DownloadButton
        mangaId="zkz23"
        chapterNumber="40"
        chapterUrl="/chapter/9333700"
        variant="text"
        onDownloadError={onDownloadError}
      />
    );

  it('shows the outcome of a resumed download', async () => {
    mockGetChapterDownloadStatus.mockResolvedValue({
      status: DownloadStatus.PAUSED,
      progress: 40,
    });
    let finish!: () => void;
    mockResumeDownload.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    const { getByRole, findByText, unmount } = renderButton();
    await findByText(/Paused/);

    fireEvent.press(getByRole('button'));
    // Resuming takes as long as the download itself.
    await findByText('40%');
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/Resuming/) })
    );

    mockGetChapterDownloadStatus.mockResolvedValue({
      status: DownloadStatus.COMPLETED,
      progress: 100,
    });
    finish();
    await findByText('Downloaded');
    unmount();
  });

  it('tells the row when a download stops because the connection dropped', async () => {
    mockIsDownloadPaused.mockReturnValue(true);
    mockDownloadChapter.mockResolvedValue({
      success: false,
      error: { type: DownloadErrorType.NETWORK_ERROR, message: 'offline' },
    });
    const onDownloadError = jest.fn();
    const { getByRole, findByText, unmount } = renderButton(onDownloadError);
    await findByText('Download');

    fireEvent.press(getByRole('button'));

    await findByText(/Paused/);
    expect(onDownloadError).toHaveBeenCalled();
    unmount();
  });

  it('says why a download failed', async () => {
    mockDownloadChapter.mockResolvedValue({
      success: false,
      error: {
        type: DownloadErrorType.STORAGE_FULL,
        message: 'No room for more downloads',
      },
    });
    const { getByRole, findByText, unmount } = renderButton();
    await findByText('Download');

    fireEvent.press(getByRole('button'));

    await findByText('Failed');
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining('No room for more downloads'),
      })
    );
    unmount();
  });

  it('follows a download that was started elsewhere', async () => {
    const onDownloadError = jest.fn();
    const { getByRole, findByText, getByText, getAllByText, unmount } =
      renderButton(onDownloadError);
    await findByText('Download');
    const report = (status: DownloadStatus, progress: number) =>
      act(async () =>
        mockAddProgressListener.mock.calls.at(-1)![1]({ status, progress })
      );

    await report(DownloadStatus.DOWNLOADING, 30);
    expect(getAllByText('30%')).not.toHaveLength(0);
    expect(onDownloadError).not.toHaveBeenCalled();

    // Cancelled from the batch bar: the button must be usable again.
    await report(DownloadStatus.CANCELLED, 30);
    expect(getByText('Download')).toBeTruthy();
    expect(onDownloadError).toHaveBeenCalledTimes(1);
    fireEvent.press(getByRole('button'));
    await waitFor(() => expect(mockDownloadChapter).toHaveBeenCalledTimes(1));

    await report(DownloadStatus.COMPLETED, 100);
    expect(getByText('Downloaded')).toBeTruthy();
    expect(onDownloadError).toHaveBeenCalledTimes(1);
    unmount();
  });
});
