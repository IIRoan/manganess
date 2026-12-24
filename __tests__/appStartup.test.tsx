import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, render, waitFor } from '@testing-library/react-native';
import RootLayout from '@/app/_layout';
import { Colors } from '@/constants/Colors';

/** What was on screen each time the splash screen was hidden. */
const mockPaints: { background?: string; tabs: boolean }[] = [];
const mockScreen: { background?: string; tabs: boolean } = { tabs: false };
const mockScreens: Record<string, any> = {};

jest.mock('expo-router', () => {
  const Stack = ({ children, screenOptions }: any) => {
    const TabLayout = require('@/app/(tabs)/_layout').default;
    mockScreen.background = screenOptions.contentStyle.backgroundColor;
    return (
      <>
        {children}
        <TabLayout />
      </>
    );
  };
  Stack.Screen = function Screen(props: any) {
    mockScreens[props.name] = props;
    return null;
  };
  const Tabs = () => {
    mockScreen.tabs = true;
    return null;
  };
  Tabs.Screen = function Screen() {
    return null;
  };
  return {
    Stack,
    Tabs,
    usePathname: () => '/',
    useRouter: () => ({ replace: jest.fn() }),
    useFocusEffect: jest.fn(),
  };
});
jest.mock('expo-router/react-navigation', () => ({
  DarkTheme: {},
  DefaultTheme: {},
  ThemeProvider: ({ children }: any) => children,
}));
jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(),
  hideAsync: jest.fn(async () => {
    mockPaints.push({ ...mockScreen });
  }),
}));
jest.mock('expo-font', () => ({ useFonts: () => [true] }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
jest.mock('@/app/onboarding', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/hooks/useNavigationPerf', () => ({
  useNavigationPerf: jest.fn(),
}));
jest.mock('@/services/anilistService', () => ({}));
jest.mock('@/services/CacheImages', () => ({
  imageCache: { initializeCache: jest.fn() },
}));
jest.mock('@/services/downloadManager', () => ({
  downloadManagerService: {
    restorePausedDownloadsAutomatically: jest.fn(async () => {}),
  },
}));
jest.mock('@/components/BatchDownloadHost', () => () => null);
jest.mock('@/components/MangaFireVrfHost', () => () => null);
jest.mock('@/components/OfflineIndicator', () => ({
  OfflineIndicator: () => null,
}));
jest.mock('@/components/ToastHost', () => ({ ToastHost: () => null }));
jest.mock('@/components/StartupMigrationHost', () => ({
  StartupMigrationHost: () => null,
}));
jest.mock('@/components/AppUpdateHost', () => ({ AppUpdateHost: () => null }));

const settingsReads = () =>
  (AsyncStorage.getItem as jest.Mock).mock.calls.filter(
    ([key]) => key === 'app_settings'
  ).length;

describe('app startup', () => {
  it('keeps the splash until the saved theme and tabs are ready, with one settings read', async () => {
    await AsyncStorage.setItem(
      'app_settings',
      JSON.stringify({
        theme: 'dark',
        accentColor: '#AA00AA',
        onboardingCompleted: true,
      })
    );

    render(<RootLayout />);
    await waitFor(() => expect(mockScreen.tabs).toBe(true));
    await act(async () => {});

    expect(mockPaints).toEqual([{ background: Colors.dark.card, tabs: true }]);
    expect(Colors.dark.primary).toBe('#AA00AA');
    expect(settingsReads()).toBe(1);
  });

  it('keeps one reader screen per manga', () => {
    const { dangerouslySingular } =
      mockScreens['manga/[id]/chapter/[chapterNumber]'];
    expect(dangerouslySingular('reader', { id: 'abc12' })).toBe('reader-abc12');
    expect(dangerouslySingular('reader', {})).toBeUndefined();
  });
});
