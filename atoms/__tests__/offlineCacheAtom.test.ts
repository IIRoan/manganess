import AsyncStorage from '@react-native-async-storage/async-storage';
import { networkAtom } from '../networkAtom';
import { offlineCacheAtom } from '../offlineCacheAtom';
import { createTestEcosystem } from '../testUtils';
import type { MangaItem } from '@/types';

const HOUR = 60 * 60 * 1000;
const item: MangaItem = {
  id: 'm1',
  title: 'Saved',
  banner: '',
  imageUrl: '',
  link: '',
  type: 'Manga',
};

describe('offlineCacheAtom', () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    await AsyncStorage.clear();
    jest.clearAllMocks();
  });

  afterEach(() => jest.useRealTimers());

  it('still has the home page when the connection drops hours later', async () => {
    const ecosystem = createTestEcosystem();
    const cache = ecosystem.getInstance(offlineCacheAtom);
    await cache.exports.cacheHomeData([item], [], null);
    await jest.advanceTimersByTimeAsync(3 * HOUR);
    expect(cache.exports.getCachedHomeData()).toBeNull();

    const network = ecosystem.getInstance(networkAtom);
    network.setState({ ...network.getState(), isOffline: true });

    expect(cache.exports.getCachedHomeData()?.mostViewed).toEqual([item]);
    ecosystem.reset();
  });

  it('starts by reading the home page only, and says when that is done', async () => {
    const saved = {
      data: { mostViewed: [item], newReleases: [], featuredManga: null },
      timestamp: Date.now(),
      expiresAt: Date.now() + HOUR,
    };
    await AsyncStorage.setItem('offline_home_cache', JSON.stringify(saved));
    const ecosystem = createTestEcosystem();
    const cache = ecosystem.getInstance(offlineCacheAtom);
    expect(cache.exports.getCachedHomeData()).toBeNull();

    await cache.exports.homeCacheLoaded;

    expect(cache.exports.getCachedHomeData()?.mostViewed).toEqual([item]);
    expect(AsyncStorage.getItem).toHaveBeenCalledTimes(1);
    ecosystem.reset();
  });
});
