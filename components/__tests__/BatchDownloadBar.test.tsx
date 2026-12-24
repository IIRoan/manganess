import { render } from '@testing-library/react-native';

const mockShowToast = jest.fn();
let mockState: any;

jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark', systemTheme: 'dark' }),
}));
jest.mock('@/hooks/useToast', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));
jest.mock('@/hooks/useBatchDownload', () => ({
  useBatchDownload: () => ({ state: mockState, remainingChapters: 0 }),
}));
jest.mock('@/components/BatchDownloadPlannerModal', () => ({
  __esModule: true,
  default: () => null,
}));

import BatchDownloadBar from '@/components/BatchDownloadBar';

const bar = () => (
  <BatchDownloadBar
    mangaId="zkz23"
    mangaTitle="Title"
    chapters={[]}
    downloadedChapters={[]}
  >
    {({ progressBanner }) => progressBanner}
  </BatchDownloadBar>
);

describe('BatchDownloadBar', () => {
  it('says why chapters of a batch failed', () => {
    mockState = { status: 'downloading', failedChapters: [], progress: 0 };
    const { rerender } = render(bar());

    mockState = {
      status: 'error',
      progress: 50,
      failedChapters: [
        { chapter: { number: '2', url: '' }, error: 'No room for downloads.' },
      ],
    };
    rerender(bar());

    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Downloaded with 1 failure. No room for downloads.',
      })
    );
  });
});
