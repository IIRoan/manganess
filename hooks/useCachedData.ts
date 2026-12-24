import { useAtomInstance } from '@zedux/react';
import { offlineCacheAtom } from '@/atoms/offlineCacheAtom';

/** The saved home page. See `offlineCacheService` for manga and search data. */
export const useCachedData = () => {
  const { homeCacheLoaded, cacheHomeData, getCachedHomeData } =
    useAtomInstance(offlineCacheAtom).exports;

  return { homeCacheLoaded, cacheHomeData, getCachedHomeData };
};
