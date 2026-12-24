import NetInfo from '@react-native-community/netinfo';
import { networkAtom } from '../networkAtom';
import { createTestEcosystem } from '../testUtils';

const mockInfo = jest.fn();
jest.mock('@/utils/logger', () => ({ logger: () => ({ info: mockInfo }) }));

const wifi = { type: 'wifi', isConnected: true, isInternetReachable: true };
const none = { type: 'none', isConnected: false, isInternetReachable: false };

describe('networkAtom', () => {
  let emit: (state: typeof wifi) => void;

  beforeEach(() => {
    jest.useFakeTimers();
    mockInfo.mockClear();
    (NetInfo.fetch as jest.Mock).mockResolvedValue(wifi);
    (NetInfo.addEventListener as jest.Mock).mockImplementation((listener) => {
      emit = listener;
      return jest.fn();
    });
  });

  afterEach(() => jest.useRealTimers());

  it('stays quiet when NetInfo repeats a state that did not change', async () => {
    const ecosystem = createTestEcosystem();
    const instance = ecosystem.getInstance(networkAtom);
    const onChange = jest.fn();
    instance.store.subscribe(onChange);
    await jest.advanceTimersByTimeAsync(0);

    emit(wifi);
    emit(wifi);
    emit(wifi);
    emit(wifi);
    await jest.advanceTimersByTimeAsync(10_000);

    expect(instance.getState()).toMatchObject({
      isOffline: false,
      networkType: 'wifi',
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(mockInfo).not.toHaveBeenCalled();
    ecosystem.reset();
  });

  it('reports a real drop and return once each', async () => {
    const ecosystem = createTestEcosystem();
    const instance = ecosystem.getInstance(networkAtom);
    await jest.advanceTimersByTimeAsync(0);

    emit(none);
    emit(none);
    await jest.advanceTimersByTimeAsync(4000);
    expect(instance.getState().isOffline).toBe(false);
    await jest.advanceTimersByTimeAsync(2000);
    expect(instance.getState()).toMatchObject({
      isOffline: true,
      showOfflineIndicator: true,
    });

    // The pill covers the page title, so it must not stay for good.
    await jest.advanceTimersByTimeAsync(4000);
    emit(none);
    await jest.advanceTimersByTimeAsync(5000);
    expect(instance.getState()).toMatchObject({
      isOffline: true,
      showOfflineIndicator: false,
    });

    emit(wifi);
    emit(wifi);
    expect(instance.getState()).toMatchObject({
      isOffline: false,
      showOfflineIndicator: true,
    });
    await jest.advanceTimersByTimeAsync(2000);
    expect(instance.getState().showOfflineIndicator).toBe(false);
    expect(mockInfo.mock.calls.map((call) => call[1])).toEqual([
      'Device went offline (after debounce)',
      'Device came online',
    ]);
    ecosystem.reset();
  });
});
