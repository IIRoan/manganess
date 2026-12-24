import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as Reanimated from 'react-native-reanimated';
import SettingsScreen from '../settings';
import * as AniListOAuth from '@/services/anilistOAuth';
import { syncAllMangaWithAniList } from '@/services/anilistService';

const mockShowToast = jest.fn();

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: jest.fn() }),
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: 'dark',
    setTheme: jest.fn(),
    accentColor: undefined,
    setAccentColor: jest.fn(),
  }),
}));
jest.mock('@/hooks/useToast', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));
jest.mock('@/components/CustomColorPicker', () => () => null);
jest.mock('@/services/sources', () => ({
  getSources: () => [],
  getDisabledSourceIds: jest.fn().mockResolvedValue([]),
  setSourceEnabled: jest.fn(),
}));
jest.mock('@/services/updateService', () => ({
  areUpdatesAvailable: () => false,
}));
jest.mock('@/services/anilistOAuth', () => ({
  getAuthData: jest.fn(),
  getCurrentUser: jest.fn(),
}));
jest.mock('@/services/anilistService', () => ({
  syncAllMangaWithAniList: jest.fn(),
}));

describe('settings screen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (AniListOAuth.getAuthData as jest.Mock).mockResolvedValue({
      accessToken: 't',
    });
    (AniListOAuth.getCurrentUser as jest.Mock).mockResolvedValue({
      data: { Viewer: { name: 'Reader', avatar: { large: 'a.jpg' } } },
    });
  });

  it.each([
    ['Sync completed: 0 succeeded, 3 failed', 'warning'],
    ['No bookmarked manga found', 'warning'],
    ['Sync completed: 3 succeeded, 0 failed', 'success'],
  ])('reports what the AniList sync did: %s', async (summary, type) => {
    (syncAllMangaWithAniList as jest.Mock).mockResolvedValue([
      summary,
      'Manga not found on AniList: X',
    ]);
    const { findByText } = render(<SettingsScreen />);
    fireEvent.press(await findByText('Sync All Manga with AniList'));
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: summary, type })
      )
    );
  });

  it('tells screen readers which theme and layout are chosen', async () => {
    const { getByRole } = render(<SettingsScreen />);
    await act(async () => {});
    expect(getByRole('button', { name: 'Dark', selected: true })).toBeTruthy();
    expect(
      getByRole('button', { name: 'Light', selected: false })
    ).toBeTruthy();
    expect(getByRole('button', { name: 'List', selected: true })).toBeTruthy();
    expect(getByRole('button', { name: 'Grid', selected: false })).toBeTruthy();
    expect(getByRole('button', { name: 'Accent Color' })).toBeTruthy();
  });

  it('only tells React about the reader tab when the tab changes', async () => {
    const frames: (() => void)[] = [];
    jest
      .spyOn(Reanimated, 'useDerivedValue')
      .mockImplementation((update: any) => {
        frames.push(update);
        return { value: undefined } as any;
      });
    jest
      .spyOn(Reanimated, 'useAnimatedReaction')
      .mockImplementation((prepare: any, react: any) => {
        let previous: any = null;
        frames.push(() => {
          const next = prepare();
          react(next, previous);
          previous = next;
        });
      });
    const toReact = jest.spyOn(Reanimated, 'runOnJS');
    const { root } = render(<SettingsScreen />);
    await act(async () => {});
    // The shared value mock starts over on each render: keep this render's.
    const frame = frames.at(-1)!;
    act(() => {
      for (const node of root.findAll((n) => Boolean(n.props.onLayout))) {
        node.props.onLayout({
          nativeEvent: { layout: { width: 300, height: 100 } },
        });
      }
    });
    act(() => frame());
    toReact.mockClear();
    act(() => {
      for (let i = 0; i < 15; i += 1) frame();
    });
    expect(toReact).not.toHaveBeenCalled();
  });
});
