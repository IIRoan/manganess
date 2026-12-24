import {
  atom,
  injectAtomInstance,
  injectMemo,
  injectStore,
  api,
} from '@zedux/react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CachedHomeData } from '@/types/atoms';
import { MangaItem } from '@/types';
import { networkAtom } from '@/atoms/networkAtom';
import { logger } from '@/utils/logger';

const OFFLINE_HOME_CACHE_KEY = 'offline_home_cache';
const HOME_CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * Offline Cache Atom
 *
 * Holds the last home page, saved under `offline_home_cache`. It counts as
 * fresh for 1 hour; while offline it is returned however old it is.
 *
 * Manga details, headers and search results live in `offlineCacheService`.
 *
 * @see hooks/useCachedData.ts for React hook access
 */
export const offlineCacheAtom = atom('offlineCache', () => {
  const store = injectStore<{ homeCache: CachedHomeData | null }>({
    homeCache: null,
  });
  // Exports are only set once, so they must read the live network state.
  const network = injectAtomInstance(networkAtom);

  const homeCacheLoaded = injectMemo(async () => {
    try {
      const raw = await AsyncStorage.getItem(OFFLINE_HOME_CACHE_KEY);
      if (raw) {
        store.setState({ homeCache: JSON.parse(raw) });
      }
    } catch (error) {
      logger().error('Storage', 'Failed to load the home cache', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);

  const cacheHomeData = async (
    mostViewed: MangaItem[],
    newReleases: MangaItem[],
    featuredManga: MangaItem | null
  ) => {
    const now = Date.now();
    const homeCache: CachedHomeData = {
      data: { mostViewed, newReleases, featuredManga },
      timestamp: now,
      expiresAt: now + HOME_CACHE_TTL_MS,
    };
    store.setState({ homeCache });
    try {
      await AsyncStorage.setItem(
        OFFLINE_HOME_CACHE_KEY,
        JSON.stringify(homeCache)
      );
    } catch (error) {
      logger().error('Storage', 'Failed to persist home cache', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /** Null when nothing is saved, or when online and it is over an hour old. */
  const getCachedHomeData = (): {
    mostViewed: MangaItem[];
    newReleases: MangaItem[];
    featuredManga: MangaItem | null;
    cachedAt: number;
  } | null => {
    const { homeCache } = store.getState();
    if (
      !homeCache ||
      (!network.getState().isOffline && Date.now() > homeCache.expiresAt)
    ) {
      return null;
    }
    return { ...homeCache.data, cachedAt: homeCache.timestamp };
  };

  return api(store).setExports({
    /** Settles once the saved home page has been read from storage. */
    homeCacheLoaded,
    cacheHomeData,
    getCachedHomeData,
  });
});
