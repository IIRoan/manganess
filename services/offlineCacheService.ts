/**
 * Saved manga details and headers. The home page is saved by
 * `atoms/offlineCacheAtom.ts`.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MangaDetails } from '@/types';
import { RECENT_MANGA_HEADER_CACHE_LIMIT } from '@/constants/mangaCache';
import { getErrorMessage } from '@/utils/httpErrors';
import { logger } from '@/utils/logger';
import { imageCache } from '@/services/CacheImages';
import { chapterStorageService } from '@/services/chapterStorageService';
import { mergeMangaDetailsRefresh } from '@/utils/mangaDetailsMerge';
import {
  areCachedMangaHeadersEquivalent,
  extractMangaHeader,
  hasLoadedMangaHeader,
  pruneMangaHeaderCache,
  type CachedMangaHeader,
} from '@/utils/mangaHeader';
import { isChapterListCacheComplete } from '@/utils/chapterListPagination';

const OFFLINE_MANGA_CACHE_KEY = 'offline_manga_cache';
const OFFLINE_MANGA_HEADER_CACHE_KEY = 'offline_manga_header_cache';
/** Written by older versions and never read. */
const OFFLINE_SEARCH_CACHE_KEY = 'offline_search_cache';
const OFFLINE_HOME_CACHE_KEY = 'offline_home_cache';

/**
 * Android cannot read a row over 2 MB back, which loses every saved manga.
 * ponytail: all manga share one row. Give each its own if this drops too many.
 */
const MAX_DETAILS_BLOB_LENGTH = 1.5 * 1024 * 1024;

/**
 * What the platform says about a row it can never read back: over 2 MB on
 * Android 9+, the same on older Android, and a damaged file on iOS.
 */
const UNREADABLE_ROW =
  /row too big|couldn't read row|incorrect encoding of storage file/i;

/**
 * Read everything saved under a key. Rejects when that fails for now (such as a
 * locked database): saving on top of an empty result would lose what is there.
 * A row that can never be read again counts as empty, so saving still works.
 */
async function readSavedManga<T>(key: string): Promise<Record<string, T>> {
  let saved: string | null = null;
  try {
    saved = await AsyncStorage.getItem(key);
  } catch (error) {
    const lost = UNREADABLE_ROW.test(getErrorMessage(error));
    logger().error('Storage', 'Failed to read saved manga', {
      key,
      lost,
      error,
    });
    if (!lost) throw error;
  }

  try {
    const parsed: unknown = JSON.parse(saved ?? '{}');
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, T>;
    }
  } catch (error) {
    logger().error('Storage', 'Saved manga are corrupt', { key, error });
  }
  return {};
}

export interface CachedMangaDetails extends MangaDetails {
  cachedAt: number;
  isBookmarked: boolean;
  bookmarkStatus?: string;
  chapterPagination?: {
    nextPage: number;
    hasMore: boolean;
    lastPage?: number;
  };
}

class OfflineCacheService {
  private static instance: OfflineCacheService;
  private memoryCache: Record<string, CachedMangaDetails> | null = null;
  private headerMemoryCache: Record<string, CachedMangaHeader> | null = null;
  private detailsLoad: Promise<Record<string, CachedMangaDetails>> | null =
    null;
  private headerLoad: Promise<Record<string, CachedMangaHeader>> | null = null;
  private detailsLoadGeneration = 0;
  private headerLoadGeneration = 0;

  private constructor() {}

  static getInstance(): OfflineCacheService {
    if (!OfflineCacheService.instance) {
      OfflineCacheService.instance = new OfflineCacheService();
    }
    return OfflineCacheService.instance;
  }

  // Manga Details Caching
  async cacheMangaDetails(
    mangaId: string,
    details: MangaDetails & {
      chapterPagination?: CachedMangaDetails['chapterPagination'];
    },
    isBookmarked: boolean = false
  ): Promise<void> {
    try {
      const existingCache = await this.loadDetails();
      const existing = existingCache[mangaId];
      const mergedDetails = mergeMangaDetailsRefresh(
        existing ?? null,
        details,
        mangaId
      );
      // Never let a page-1 refresh mark a durable full list incomplete again — but only trust seals that actually reach the series start (not 40–90).
      const incomingPagination = details.chapterPagination;
      const existingPagination = existing?.chapterPagination;
      const existingIsTrustedComplete =
        existingPagination?.hasMore === false &&
        isChapterListCacheComplete(existing);
      const nextPagination =
        existingIsTrustedComplete && incomingPagination?.hasMore === true
          ? existingPagination
          : (incomingPagination ?? existingPagination);
      const cachedDetails: CachedMangaDetails = {
        ...mergedDetails,
        cachedAt: Date.now(),
        isBookmarked: isBookmarked || existing?.isBookmarked === true,
        ...(nextPagination ? { chapterPagination: nextPagination } : {}),
      };

      if (this.areCachedDetailsEquivalent(existing, cachedDetails)) {
        // Only the time changed: not worth writing every saved manga again.
        existingCache[mangaId] = cachedDetails;
        this.memoryCache = existingCache;
        await this.cacheMangaHeader(mangaId, cachedDetails, {
          isBookmarked: cachedDetails.isBookmarked,
        });
        return;
      }

      existingCache[mangaId] = cachedDetails;
      await this.persistDetails(existingCache, mangaId);

      await this.cacheMangaHeader(mangaId, cachedDetails, {
        isBookmarked: cachedDetails.isBookmarked,
      });

      // Cache the banner image permanently for offline access
      if (cachedDetails.bannerImage) {
        try {
          await imageCache.getCachedImagePath(
            cachedDetails.bannerImage,
            'manga',
            mangaId
          );
        } catch (imageError) {
          logger().warn('Storage', 'Failed to cache manga banner image', {
            error: imageError,
            mangaId,
            bannerUrl: cachedDetails.bannerImage,
          });
        }
      }

      logger().debug('Storage', 'Cached manga details', {
        mangaId,
        title: cachedDetails.title,
        isBookmarked: cachedDetails.isBookmarked,
      });
    } catch (error) {
      logger().error('Storage', 'Failed to cache manga details', {
        error,
        mangaId,
      });
    }
  }

  async getCachedMangaDetails(
    mangaId: string
  ): Promise<CachedMangaDetails | null> {
    try {
      const cache = await this.getAllCachedMangaDetails();
      return cache[mangaId] || null;
    } catch (error) {
      logger().error('Storage', 'Failed to get cached manga details', {
        error,
        mangaId,
      });
      return null;
    }
  }

  /** Replace a chapter's MangaFire API id in the offline details cache. Used after stale-ID recovery so the next open does not 404 again. */
  async patchCachedChapterApiId(
    mangaId: string,
    chapterNumber: string,
    chapterApiId: string
  ): Promise<boolean> {
    const normalizedMangaId = mangaId.trim();
    const normalizedChapter = String(chapterNumber ?? '').trim();
    const normalizedApiId = String(chapterApiId ?? '').trim();
    if (!normalizedMangaId || !normalizedChapter || !normalizedApiId) {
      return false;
    }

    try {
      const cache = await this.getAllCachedMangaDetails();
      const existing = cache[normalizedMangaId];
      if (!existing?.chapters?.length) {
        return false;
      }

      const nextUrl = `/chapter/${normalizedApiId}`;
      let changed = false;
      const chapters = existing.chapters.map((chapter) => {
        if (String(chapter.number).trim() !== normalizedChapter) {
          return chapter;
        }
        if (chapter.url === nextUrl) {
          return chapter;
        }
        changed = true;
        return { ...chapter, url: nextUrl };
      });

      if (!changed) {
        return false;
      }

      cache[normalizedMangaId] = {
        ...existing,
        chapters,
        cachedAt: Date.now(),
      };
      await this.persistDetails(cache, mangaId);

      logger().info('Storage', 'Patched cached chapter API id after recovery', {
        mangaId: normalizedMangaId,
        chapterNumber: normalizedChapter,
        chapterApiId: normalizedApiId,
      });
      return true;
    } catch (error) {
      logger().warn('Storage', 'Failed to patch cached chapter API id', {
        error,
        mangaId: normalizedMangaId,
        chapterNumber: normalizedChapter,
        chapterApiId: normalizedApiId,
      });
      return false;
    }
  }

  /** For reading only: empty when storage cannot be read right now. */
  async getAllCachedMangaDetails(): Promise<
    Record<string, CachedMangaDetails>
  > {
    return this.loadDetails().catch(() => ({}));
  }

  private async loadDetails(): Promise<Record<string, CachedMangaDetails>> {
    if (this.memoryCache !== null) {
      return this.memoryCache;
    }

    if (!this.detailsLoad) {
      const generation = this.detailsLoadGeneration;
      this.detailsLoad = readSavedManga<CachedMangaDetails>(
        OFFLINE_MANGA_CACHE_KEY
      )
        .then((parsed) => {
          if (generation === this.detailsLoadGeneration) {
            this.memoryCache = parsed;
          }
          return this.memoryCache ?? parsed;
        })
        .finally(() => {
          if (generation === this.detailsLoadGeneration) {
            this.detailsLoad = null;
          }
        });
    }

    return this.detailsLoad;
  }

  private async idsWithDownloads(
    cache: Record<string, CachedMangaDetails>
  ): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const id of Object.keys(cache)) {
      if (await chapterStorageService.getDownloadedChaptersCount(id)) {
        ids.add(id);
      }
    }
    return ids;
  }

  private async persistDetails(
    cache: Record<string, CachedMangaDetails>,
    currentId: string
  ): Promise<void> {
    this.memoryCache = cache;
    let blob = JSON.stringify(cache);
    if (blob.length > MAX_DETAILS_BLOB_LENGTH) {
      // Downloaded chapters can only be opened offline through their details.
      const downloaded = await this.idsWithDownloads(cache);
      if (this.memoryCache !== cache) return; // Cleared or replaced meanwhile.

      const droppable = Object.entries(cache)
        .filter(([id]) => id !== currentId && !downloaded.has(id))
        .sort(
          ([, a], [, b]) =>
            Number(a.isBookmarked) - Number(b.isBookmarked) ||
            a.cachedAt - b.cachedAt
        );
      // Free some extra room, so this doesn't run again on the next save.
      let excess = JSON.stringify(cache).length - MAX_DETAILS_BLOB_LENGTH * 0.8;
      const dropped: typeof cache = {};
      for (const [id, entry] of droppable) {
        if (excess <= 0) break;
        excess -= JSON.stringify(entry).length;
        dropped[id] = entry;
        delete cache[id];
      }

      blob = JSON.stringify(cache);
      if (blob.length > MAX_DETAILS_BLOB_LENGTH) {
        // Downloads alone fill the row. Keep the last one that can be read.
        Object.assign(cache, dropped);
        logger().warn('Storage', 'Too many downloaded manga to save details', {
          mangaId: currentId,
          downloaded: downloaded.size,
        });
        return;
      }
    }
    await AsyncStorage.setItem(OFFLINE_MANGA_CACHE_KEY, blob);
  }

  invalidateMemoryCache(): void {
    this.detailsLoadGeneration += 1;
    this.headerLoadGeneration += 1;
    this.memoryCache = null;
    this.headerMemoryCache = null;
    this.detailsLoad = null;
    this.headerLoad = null;
  }

  /** For reading only: empty when storage cannot be read right now. */
  async getAllCachedMangaHeaders(): Promise<Record<string, CachedMangaHeader>> {
    return this.loadHeaders().catch(() => ({}));
  }

  private async loadHeaders(): Promise<Record<string, CachedMangaHeader>> {
    if (this.headerMemoryCache !== null) {
      return this.headerMemoryCache;
    }

    if (!this.headerLoad) {
      const generation = this.headerLoadGeneration;
      this.headerLoad = readSavedManga<CachedMangaHeader>(
        OFFLINE_MANGA_HEADER_CACHE_KEY
      )
        .then((parsed) => {
          if (generation === this.headerLoadGeneration) {
            this.headerMemoryCache = parsed;
          }
          return this.headerMemoryCache ?? parsed;
        })
        .finally(() => {
          if (generation === this.headerLoadGeneration) {
            this.headerLoad = null;
          }
        });
    }

    return this.headerLoad;
  }

  private chapterListIdentity(
    chapters: CachedMangaDetails['chapters'] | undefined
  ): string {
    if (!chapters?.length) {
      return '';
    }

    return chapters
      .map((chapter) => `${chapter.number}\0${chapter.url ?? ''}`)
      .join('\n');
  }

  private areCachedDetailsEquivalent(
    existing: CachedMangaDetails | undefined,
    next: CachedMangaDetails
  ): boolean {
    if (!existing) {
      return false;
    }

    return (
      existing.title === next.title &&
      existing.alternativeTitle === next.alternativeTitle &&
      existing.status === next.status &&
      existing.description === next.description &&
      existing.published === next.published &&
      existing.rating === next.rating &&
      existing.reviewCount === next.reviewCount &&
      existing.bannerImage === next.bannerImage &&
      existing.totalChapters === next.totalChapters &&
      existing.isBookmarked === next.isBookmarked &&
      this.chapterListIdentity(existing.chapters) ===
        this.chapterListIdentity(next.chapters) &&
      existing.chapterPagination?.hasMore === next.chapterPagination?.hasMore &&
      existing.chapterPagination?.nextPage ===
        next.chapterPagination?.nextPage &&
      existing.chapterPagination?.lastPage ===
        next.chapterPagination?.lastPage &&
      (existing.author?.join('\0') ?? '') === (next.author?.join('\0') ?? '') &&
      (existing.genres?.join('\0') ?? '') === (next.genres?.join('\0') ?? '')
    );
  }

  private async persistHeaderCache(
    cache: Record<string, CachedMangaHeader>
  ): Promise<void> {
    const pruned = pruneMangaHeaderCache(
      cache,
      RECENT_MANGA_HEADER_CACHE_LIMIT
    );
    this.headerMemoryCache = pruned;
    await AsyncStorage.setItem(
      OFFLINE_MANGA_HEADER_CACHE_KEY,
      JSON.stringify(pruned)
    );
  }

  async cacheMangaHeader(
    mangaId: string,
    details: MangaDetails,
    options?: { isBookmarked?: boolean; opened?: boolean }
  ): Promise<void> {
    try {
      const cache = await this.loadHeaders();
      const existing = cache[mangaId];
      const now = Date.now();
      const incomingHeader = extractMangaHeader(details, mangaId);
      const shouldReplaceDescription = hasLoadedMangaHeader(incomingHeader);
      const resolvedTotalChapters = Math.max(
        incomingHeader.totalChapters && incomingHeader.totalChapters > 0
          ? incomingHeader.totalChapters
          : 0,
        existing?.totalChapters && existing.totalChapters > 0
          ? existing.totalChapters
          : 0
      );

      const nextHeader: CachedMangaHeader = {
        ...(existing ?? incomingHeader),
        ...incomingHeader,
        description: shouldReplaceDescription
          ? incomingHeader.description
          : (existing?.description ?? incomingHeader.description),
        alternativeTitle:
          incomingHeader.alternativeTitle.trim() ||
          existing?.alternativeTitle ||
          '',
        status: incomingHeader.status.trim() || existing?.status || '',
        author:
          incomingHeader.author.length > 0
            ? incomingHeader.author
            : (existing?.author ?? []),
        published: incomingHeader.published.trim() || existing?.published || '',
        genres:
          incomingHeader.genres.length > 0
            ? incomingHeader.genres
            : (existing?.genres ?? []),
        rating: incomingHeader.rating.trim() || existing?.rating || '',
        reviewCount:
          incomingHeader.reviewCount.trim() || existing?.reviewCount || '',
        bannerImage:
          incomingHeader.bannerImage.trim() || existing?.bannerImage || '',
        ...(resolvedTotalChapters > 0
          ? { totalChapters: resolvedTotalChapters }
          : {}),
        cachedAt: now,
        lastOpenedAt: options?.opened ? now : (existing?.lastOpenedAt ?? now),
        isBookmarked: options?.isBookmarked ?? existing?.isBookmarked ?? false,
      };

      cache[mangaId] = nextHeader;
      if (existing && areCachedMangaHeadersEquivalent(existing, nextHeader)) {
        if (!options?.opened) {
          cache[mangaId] = existing;
          this.headerMemoryCache = cache;
          return;
        }

        cache[mangaId] = { ...existing, lastOpenedAt: now };
        await this.persistHeaderCache(cache);
        return;
      }

      await this.persistHeaderCache(cache);

      logger().debug('Storage', 'Cached manga header', {
        mangaId,
        title: nextHeader.title,
        isBookmarked: nextHeader.isBookmarked,
      });
    } catch (error) {
      logger().error('Storage', 'Failed to cache manga header', {
        error,
        mangaId,
      });
    }
  }

  async getCachedMangaHeader(
    mangaId: string
  ): Promise<CachedMangaHeader | null> {
    try {
      const cache = await this.getAllCachedMangaHeaders();
      if (cache[mangaId]) {
        return cache[mangaId];
      }

      const details = await this.getCachedMangaDetails(mangaId);
      if (!details || !hasLoadedMangaHeader(details)) {
        return null;
      }

      return {
        ...extractMangaHeader(details, mangaId),
        cachedAt: details.cachedAt,
        lastOpenedAt: details.cachedAt,
        isBookmarked: details.isBookmarked,
      };
    } catch (error) {
      logger().error('Storage', 'Failed to get cached manga header', {
        error,
        mangaId,
      });
      return null;
    }
  }

  async getBookmarkedMangaDetails(): Promise<CachedMangaDetails[]> {
    try {
      const allCached = await this.getAllCachedMangaDetails();
      return Object.values(allCached).filter((manga) => manga.isBookmarked);
    } catch (error) {
      logger().error('Storage', 'Failed to get bookmarked manga details', {
        error,
      });
      return [];
    }
  }

  async removeMangaFromCache(mangaId: string): Promise<void> {
    try {
      const cache = await this.loadDetails();
      delete cache[mangaId];
      await this.persistDetails(cache, mangaId);

      logger().debug('Storage', 'Removed manga from cache', { mangaId });
    } catch (error) {
      logger().error('Storage', 'Failed to remove manga from cache', {
        error,
        mangaId,
      });
    }
  }

  async updateMangaBookmarkStatus(
    mangaId: string,
    isBookmarked: boolean
  ): Promise<void> {
    try {
      const cache = await this.getAllCachedMangaDetails();
      if (cache[mangaId]) {
        cache[mangaId].isBookmarked = isBookmarked;
        await this.persistDetails(cache, mangaId);

        logger().debug('Storage', 'Updated manga bookmark status', {
          mangaId,
          isBookmarked,
        });
      }

      const headers = await this.getAllCachedMangaHeaders();
      if (headers[mangaId]) {
        headers[mangaId] = {
          ...headers[mangaId],
          isBookmarked,
        };
        await this.persistHeaderCache(headers);
      }
    } catch (error) {
      logger().error('Storage', 'Failed to update manga bookmark status', {
        error,
        mangaId,
      });
    }
  }

  /**
   * Keeps the details of titles with downloads, which cannot be opened offline
   * without them. Rejects when storage fails.
   */
  async clearAllCache(): Promise<void> {
    const cache = await this.loadDetails();
    const downloaded = await this.idsWithDownloads(cache);
    const kept = Object.fromEntries(
      Object.entries(cache).filter(([id]) => downloaded.has(id))
    );

    this.invalidateMemoryCache();
    await AsyncStorage.multiRemove([
      ...(downloaded.size > 0 ? [] : [OFFLINE_MANGA_CACHE_KEY]),
      OFFLINE_MANGA_HEADER_CACHE_KEY,
      OFFLINE_SEARCH_CACHE_KEY,
      OFFLINE_HOME_CACHE_KEY,
    ]);
    if (downloaded.size > 0) {
      await AsyncStorage.setItem(OFFLINE_MANGA_CACHE_KEY, JSON.stringify(kept));
    }

    logger().info('Storage', 'Cleared the offline cache', {
      kept: downloaded.size,
    });
  }

  async getCacheStats(): Promise<{
    mangaCount: number;
    bookmarkedCount: number;
    totalSizeEstimate: string;
  }> {
    const cache = await this.getAllCachedMangaDetails();
    const home = await AsyncStorage.getItem(OFFLINE_HOME_CACHE_KEY).catch(
      () => null
    );

    return {
      mangaCount: Object.keys(cache).length,
      bookmarkedCount: Object.values(cache).filter((m) => m.isBookmarked)
        .length,
      totalSizeEstimate: this.formatBytes(
        JSON.stringify(cache).length + (home?.length ?? 0)
      ),
    };
  }

  private formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }
}

export const offlineCacheService = OfflineCacheService.getInstance();
