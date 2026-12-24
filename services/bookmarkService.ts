/**
 * @deprecated FULLY DEPRECATED - Part of Zedux state migration Phase 7 cleanup.
 * This service is no longer maintained and will be removed once all consumers are migrated.
 *
 * Migration status:
 * - Bookmark list management → atoms/bookmarkListAtom.ts + hooks/useBookmarks.ts
 * - Individual manga data → atoms/bookmarkAtomFamily.ts + hooks/useMangaData.ts
 * - Bookmark selectors → atoms/selectors/bookmarkSelectors.ts
 *
 * Functions still in use during migration:
 * - saveBookmark (contains AniList sync + Alert dialog logic)
 * - removeBookmark (contains AniList sync logic)
 * - getBookmarkPopupConfig (pure UI config function)
 * - getChapterLongPressAlertConfig (pure UI config function)
 * - getMangaData / setMangaData (used by readChapterService, mangaFireService, chapter reader)
 * - Download-related functions (updateDownloadStatus, etc.)
 *
 * These remaining functions will be migrated in subsequent phases.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { decode } from 'html-entities';
import { Alert } from 'react-native';
import { offlineCacheService } from './offlineCacheService';
import { logger } from '@/utils/logger';
import { updateBookmarkIndex } from './bookmarkIndex';
import {
  applyHeaderToMangaData,
  extractMangaHeader,
  hasLoadedMangaHeader,
} from '@/utils/mangaHeader';
import type { MangaDetails } from '@/types/manga';
import {
  BookmarkStatus,
  MangaData,
  IconName,
  DownloadProgress,
  DownloadStatus,
} from '@/types';

const MANGA_STORAGE_PREFIX = 'manga_';

const BOOKMARK_CHANGED_KEY = 'bookmarkChanged';

const getNumericChapterValue = (chapter?: string): number | null => {
  if (!chapter) {
    return null;
  }

  const parsed = Number.parseFloat(String(chapter));
  return Number.isFinite(parsed) ? parsed : null;
};

export const resolveLastReadChapter = (
  sourceLastReadChapter?: string,
  targetLastReadChapter?: string,
  readChapters: string[] = []
): string | undefined => {
  const explicitChapters = [
    sourceLastReadChapter,
    targetLastReadChapter,
    // Older versions stored "NaN" for a chapter with a name.
  ].filter((chapter): chapter is string => !!chapter && chapter !== 'NaN');

  const explicitValues = explicitChapters
    .map((chapter) => ({
      chapter,
      value: getNumericChapterValue(chapter),
    }))
    .filter(
      (entry): entry is { chapter: string; value: number } =>
        entry.value !== null
    );

  if (explicitValues.length > 0) {
    explicitValues.sort((left, right) => right.value - left.value);
    return explicitValues[0]?.chapter;
  }

  if (explicitChapters.length > 0) {
    return explicitChapters[0];
  }

  const chapterValues = readChapters
    .map((chapter) => ({
      chapter,
      value: getNumericChapterValue(chapter),
    }))
    .filter(
      (entry): entry is { chapter: string; value: number } =>
        entry.value !== null
    )
    .sort((left, right) => right.value - left.value);

  // A chapter can have a name instead of a number ("Oneshot").
  return chapterValues[0]?.chapter ?? readChapters[0];
};

// TODO: Re-enable AniList sync once the frontend integration is stabilised.
// const updateAniListStatusForBookmark = async (
//   mangaTitle: string,
//   status: 'To Read' | 'Reading' | 'Read',
//   readChapters: string[],
//   totalChapters: number
// ) => {
//   const { updateAniListStatus } = getAniListService();
//   return updateAniListStatus(mangaTitle, status, readChapters, totalChapters);
// };

const inflightMangaData = new Map<string, Promise<MangaData | null>>();
const mangaDataWriteChains = new Map<string, Promise<unknown>>();

function enqueueMangaDataWrite<T>(
  mangaId: string,
  task: () => Promise<T>
): Promise<T> {
  const previous = mangaDataWriteChains.get(mangaId) ?? Promise.resolve();
  const next = previous.then(task, task);
  mangaDataWriteChains.set(
    mangaId,
    next.then(
      () => undefined,
      () => undefined
    )
  );
  return next;
}

/** Rejects when storage cannot be read, so an update never starts from "no record". */
async function readMangaDataRecord(id: string): Promise<MangaData | null> {
  const value = await AsyncStorage.getItem(`${MANGA_STORAGE_PREFIX}${id}`);
  try {
    return value ? JSON.parse(value) : null;
  } catch (e) {
    console.error('Error reading manga data:', e);
    return null;
  }
}

export const getMangaData = async (id: string): Promise<MangaData | null> => {
  const pendingWrite = mangaDataWriteChains.get(id);
  if (pendingWrite) {
    await pendingWrite;
  }

  const existing = inflightMangaData.get(id);
  if (existing) {
    return existing;
  }

  const pending = readMangaDataRecord(id).catch((e) => {
    console.error('Error reading manga data:', e);
    return null;
  });

  inflightMangaData.set(id, pending);
  try {
    return await pending;
  } finally {
    inflightMangaData.delete(id);
  }
};

export async function removeBookmarkKeyFromIndex(
  mangaId: string
): Promise<void> {
  const normalizedId = mangaId.trim();
  if (!normalizedId) {
    return;
  }

  try {
    const bookmarkKey = `bookmark_${normalizedId}`;
    await updateBookmarkIndex((keys) =>
      keys.filter((key) => key !== bookmarkKey)
    );
  } catch (error) {
    logger().warn('Storage', 'Failed to remove bookmark index entry', {
      mangaId: normalizedId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function pruneStaleBookmarkIndexEntries(): Promise<number> {
  try {
    let removed = 0;
    await updateBookmarkIndex(async (bookmarkKeys) => {
      const storedKeys = new Set(await AsyncStorage.getAllKeys());
      const kept = bookmarkKeys.filter((key) =>
        storedKeys.has(key.replace('bookmark_', MANGA_STORAGE_PREFIX))
      );
      removed = bookmarkKeys.length - kept.length;
      return kept;
    });

    return removed;
  } catch (error) {
    logger().warn('Storage', 'Failed to prune stale bookmark index entries', {
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }
}

async function persistMangaDataRecord(data: MangaData): Promise<void> {
  await AsyncStorage.setItem(
    `${MANGA_STORAGE_PREFIX}${data.id}`,
    JSON.stringify(data)
  );
  if (data.bookmarkStatus) {
    await updateBookmarkIndex((keys) => [...keys, `bookmark_${data.id}`]);
  }
  await AsyncStorage.setItem(BOOKMARK_CHANGED_KEY, 'true');
}

/** Rejects when the write fails, so callers never report or delete on a lost save. */
export const setMangaData = (data: MangaData): Promise<void> =>
  enqueueMangaDataWrite(data.id, () => persistMangaDataRecord(data));

export async function updateMangaData(
  id: string,
  updater: (
    existing: MangaData | null
  ) => MangaData | null | Promise<MangaData | null>
): Promise<MangaData | null> {
  return enqueueMangaDataWrite(id, async () => {
    const existing = await readMangaDataRecord(id);
    const next = await updater(existing);
    if (!next || next === existing) {
      return existing;
    }
    await persistMangaDataRecord(next);
    return next;
  });
}

export async function syncMangaDataHeader(
  mangaId: string,
  details: MangaDetails
): Promise<void> {
  try {
    if (!hasLoadedMangaHeader(details)) {
      return;
    }

    await enqueueMangaDataWrite(mangaId, async () => {
      const existing = await readMangaDataRecord(mangaId);
      if (!existing) {
        return;
      }

      const next = applyHeaderToMangaData(
        existing,
        extractMangaHeader(details, mangaId)
      );
      if (
        next.description === existing.description &&
        next.alternativeTitle === existing.alternativeTitle &&
        next.status === existing.status &&
        next.bannerImage === existing.bannerImage &&
        next.totalChapters === existing.totalChapters
      ) {
        return;
      }

      await persistMangaDataRecord(next);
    });
  } catch (error) {
    logger().warn(
      'Storage',
      'Failed to persist manga header onto bookmark data',
      {
        mangaId,
        error,
      }
    );
  }
}

export const fetchBookmarkStatus = async (
  id: string
): Promise<string | null> => {
  const mangaData = await getMangaData(id);
  return mangaData?.bookmarkStatus || null;
};

/** What the caller knows can be older or shorter than what is stored: only add. */
const mergeReadChapters = (
  existing: MangaData | null,
  chapters: string[]
): Pick<MangaData, 'readChapters' | 'lastReadChapter'> => {
  const readChapters = Array.from(
    new Set([...(existing?.readChapters ?? []), ...chapters])
  );
  const lastReadChapter = resolveLastReadChapter(
    undefined,
    undefined,
    readChapters
  );
  return { readChapters, ...(lastReadChapter ? { lastReadChapter } : {}) };
};

/** Creates the record when there is none. Returns every read chapter. */
const addReadChapters = async (
  id: string,
  mangaDetails: any,
  chapters: string[]
): Promise<string[]> => {
  const saved = await updateMangaData(id, (existing) => ({
    id,
    title: decode(mangaDetails?.title || ''),
    bannerImage: mangaDetails?.bannerImage || '',
    bookmarkStatus: null,
    totalChapters: mangaDetails?.chapters?.length ?? 0,
    ...existing,
    ...mergeReadChapters(existing, chapters),
    lastUpdated: Date.now(),
  }));
  return saved?.readChapters ?? chapters;
};

const markAllChaptersAsRead = async (
  id: string,
  mangaDetails: any,
  setReadChapters: (chapters: string[]) => void
) => {
  try {
    if (mangaDetails?.chapters?.length > 0) {
      const allChapterNumbers = mangaDetails.chapters.map(
        (chapter: any) => chapter.number
      );
      setReadChapters(
        await addReadChapters(id, mangaDetails, allChapterNumbers)
      );
    } else {
      console.log('No chapters to mark as read');
    }
  } catch (error) {
    console.error('Error marking all chapters as read:', error);
    Alert.alert(
      'Error',
      'Failed to mark the chapters as read. Please try again.'
    );
  }
};

/** Tells the user about a failure itself, and then resolves to false. */
export const saveBookmark = async (
  id: string,
  status: BookmarkStatus,
  mangaDetails: any,
  readChapters: string[],
  setBookmarkStatus: (status: string | null) => void,
  setIsAlertVisible: (visible: boolean) => void,
  setReadChapters: (chapters: string[]) => void,
  /** For when `mangaDetails` holds only part of a long chapter list. */
  loadAllChapters?: () => Promise<MangaDetails['chapters']>
): Promise<boolean> => {
  // Offline, a title without saved details lists only its downloads. Those have
  // no link, and must not be stored as the whole chapter list.
  const isDownloadsOnly = !!mangaDetails?.chapters?.some(
    (chapter: { url?: string }) => chapter.url === ''
  );
  try {
    await updateMangaData(id, (existing) => {
      const headerSnapshot = extractMangaHeader(
        {
          id,
          title: decode(mangaDetails?.title || existing?.title || ''),
          bannerImage: mangaDetails?.bannerImage || existing?.bannerImage || '',
          alternativeTitle: mangaDetails?.alternativeTitle ?? '',
          status: mangaDetails?.status ?? '',
          description: mangaDetails?.description ?? '',
          author: mangaDetails?.author ?? [],
          published: mangaDetails?.published ?? '',
          genres: mangaDetails?.genres ?? [],
          rating: mangaDetails?.rating ?? '',
          reviewCount: mangaDetails?.reviewCount ?? '',
          totalChapters:
            mangaDetails?.totalChapters ??
            (isDownloadsOnly ? undefined : mangaDetails?.chapters?.length),
          type: mangaDetails?.type,
        },
        id
      );
      const mangaData = applyHeaderToMangaData(
        {
          ...(existing ?? {
            id,
            title: headerSnapshot.title,
            bannerImage: headerSnapshot.bannerImage,
            bookmarkStatus: status,
            readChapters: [],
            lastUpdated: Date.now(),
          }),
          id,
          title: headerSnapshot.title,
          bannerImage: headerSnapshot.bannerImage,
          bookmarkStatus: status,
          lastUpdated: Date.now(),
          ...(typeof headerSnapshot.totalChapters === 'number'
            ? { totalChapters: headerSnapshot.totalChapters }
            : typeof existing?.totalChapters === 'number'
              ? { totalChapters: existing.totalChapters }
              : {}),
        },
        headerSnapshot
      );
      mangaData.bookmarkStatus = status;
      Object.assign(mangaData, mergeReadChapters(existing, readChapters));

      if (status === 'Reading' && mangaDetails?.chapters?.length > 0) {
        mangaData.lastNotifiedChapter = mangaDetails.chapters[0].number;
      }

      return mangaData;
    });

    // Cache manga details for offline access when bookmarked. Cards have no
    // chapter list: caching theirs as fresh would hide the real one.
    const hasChapters = mangaDetails?.chapters?.length > 0;
    if (!hasChapters || isDownloadsOnly) {
      await offlineCacheService.updateMangaBookmarkStatus(id, true);
    } else {
      await offlineCacheService.cacheMangaDetails(
        id,
        { ...mangaDetails, id },
        true
      );
    }

    setBookmarkStatus(status);
    setIsAlertVisible(false);

    if (status === 'Read' && hasChapters) {
      Alert.alert(
        'Mark All Chapters as Read',
        'Do you want to mark all chapters as read?',
        [
          {
            text: 'No',
            style: 'cancel',
            onPress: async () => {
              // Update lastReadChapter to the highest read chapter
              await updateMangaData(
                id,
                (existing) =>
                  existing && {
                    ...existing,
                    ...mergeReadChapters(existing, []),
                  }
              );
              // TODO: AniList sync disabled - re-enable when frontend integration is ready
              // await updateAniListStatusForBookmark(
              //   mangaDetails?.title,
              //   status,
              //   readChapters,
              //   mangaDetails?.chapters.length
              // );
            },
          },
          {
            text: 'Yes',
            onPress: async () => {
              await markAllChaptersAsRead(
                id,
                loadAllChapters
                  ? { ...mangaDetails, chapters: await loadAllChapters() }
                  : mangaDetails,
                setReadChapters
              );
              // TODO: AniList sync disabled - re-enable when frontend integration is ready
              // await updateAniListStatusForBookmark(
              //   mangaDetails?.title,
              //   status,
              //   readChapters,
              //   mangaDetails?.chapters.length
              // );
            },
          },
        ]
      );
    } else if (status !== 'On Hold') {
      // TODO: AniList sync disabled - re-enable when frontend integration is ready
      // await updateAniListStatusForBookmark(
      //   mangaDetails?.title,
      //   status,
      //   readChapters,
      //   mangaDetails?.chapters.length
      // );
    }
    return true;
  } catch (error) {
    console.error('Error saving bookmark:', error);
    Alert.alert('Error', 'Failed to update status. Please try again.');
    return false;
  }
};

/**
 * Takes a manga out of the library. Its record stays, because that also holds
 * the reading progress. Returns the remaining bookmark index.
 */
export async function unbookmarkManga(id: string): Promise<string[]> {
  const keys = await enqueueMangaDataWrite(id, async () => {
    const existing = await readMangaDataRecord(id);
    if (existing) {
      await AsyncStorage.setItem(
        `${MANGA_STORAGE_PREFIX}${id}`,
        JSON.stringify({ ...existing, bookmarkStatus: null })
      );
    }
    return updateBookmarkIndex((current) =>
      current.filter((key) => key !== `bookmark_${id}`)
    );
  });
  await AsyncStorage.setItem(BOOKMARK_CHANGED_KEY, 'true');
  await offlineCacheService.updateMangaBookmarkStatus(id, false);
  return keys;
}

/** Resolves to false when the bookmark is still there. */
export const removeBookmark = async (
  id: string,
  setBookmarkStatus: (status: string | null) => void,
  setIsAlertVisible: (visible: boolean) => void
): Promise<boolean> => {
  try {
    await unbookmarkManga(id);

    setBookmarkStatus(null);
    setIsAlertVisible(false);
    return true;
  } catch (error) {
    console.error('Error removing bookmark:', error);
    return false;
  }
};

export const replaceBookmark = async (
  sourceId: string,
  replacement: {
    id: string;
    title: string;
    bannerImage: string;
    totalChapters?: number;
  }
): Promise<MangaData> => {
  if (!sourceId || !replacement.id) {
    throw new Error('Both source and replacement manga IDs are required');
  }

  const log = logger();
  const normalizedSourceId = sourceId.trim();
  const normalizedTargetId = replacement.id.trim();

  const [sourceManga, targetManga] = await Promise.all([
    getMangaData(normalizedSourceId),
    getMangaData(normalizedTargetId),
  ]);

  if (!sourceManga || sourceManga.bookmarkStatus === null) {
    throw new Error('Original bookmark could not be found');
  }

  const mergedReadChapters = Array.from(
    new Set([
      ...(targetManga?.readChapters ?? []),
      ...(sourceManga.readChapters ?? []),
    ])
  );
  const nextLastReadChapter = resolveLastReadChapter(
    sourceManga.lastReadChapter,
    targetManga?.lastReadChapter,
    mergedReadChapters
  );
  const nextLastNotifiedChapter =
    sourceManga.lastNotifiedChapter ?? targetManga?.lastNotifiedChapter;
  const nextTotalChapters =
    replacement.totalChapters ??
    targetManga?.totalChapters ??
    sourceManga.totalChapters;

  const nextBookmark: MangaData = {
    ...targetManga,
    id: normalizedTargetId,
    title: replacement.title,
    bannerImage:
      replacement.bannerImage ||
      targetManga?.bannerImage ||
      sourceManga.bannerImage ||
      '',
    bookmarkStatus:
      sourceManga.bookmarkStatus ?? targetManga?.bookmarkStatus ?? null,
    readChapters: mergedReadChapters,
    lastUpdated: Date.now(),
    ...(nextLastReadChapter ? { lastReadChapter: nextLastReadChapter } : {}),
    ...(nextLastNotifiedChapter
      ? { lastNotifiedChapter: nextLastNotifiedChapter }
      : {}),
    ...(nextTotalChapters !== undefined
      ? { totalChapters: nextTotalChapters }
      : {}),
  };

  await AsyncStorage.setItem(
    `${MANGA_STORAGE_PREFIX}${normalizedTargetId}`,
    JSON.stringify(nextBookmark)
  );

  if (normalizedSourceId !== normalizedTargetId) {
    await AsyncStorage.removeItem(
      `${MANGA_STORAGE_PREFIX}${normalizedSourceId}`
    );
  }

  await updateBookmarkIndex((existingKeys) => [
    ...existingKeys.filter((key) => key !== `bookmark_${normalizedSourceId}`),
    `bookmark_${normalizedTargetId}`,
  ]);
  await AsyncStorage.setItem(BOOKMARK_CHANGED_KEY, 'true');

  try {
    if (normalizedSourceId !== normalizedTargetId) {
      await offlineCacheService.updateMangaBookmarkStatus(
        normalizedSourceId,
        false
      );
    }
    await offlineCacheService.updateMangaBookmarkStatus(
      normalizedTargetId,
      true
    );
  } catch (error) {
    log.warn(
      'Storage',
      'Failed to sync offline bookmark cache during replacement',
      {
        sourceId: normalizedSourceId,
        targetId: normalizedTargetId,
        error: error instanceof Error ? error.message : String(error),
      }
    );
  }

  return nextBookmark;
};

export const getBookmarkPopupConfig = (
  bookmarkStatus: string | null,
  mangaTitle: string,
  handleSaveBookmark: (status: BookmarkStatus) => void,
  handleRemoveBookmark: () => void
) => {
  const baseOptions = [
    {
      text: 'To Read',
      onPress: () => handleSaveBookmark('To Read'),
      icon: 'book-outline' as IconName,
      isSelected: bookmarkStatus === 'To Read',
    },
    {
      text: 'Reading',
      onPress: () => handleSaveBookmark('Reading'),
      icon: 'book' as IconName,
      isSelected: bookmarkStatus === 'Reading',
    },
    {
      text: 'On Hold',
      onPress: () => handleSaveBookmark('On Hold'),
      icon: 'pause-circle-outline' as IconName,
      isSelected: bookmarkStatus === 'On Hold',
    },
    {
      text: 'Read',
      onPress: () => handleSaveBookmark('Read'),
      icon: 'checkmark-circle-outline' as IconName,
      isSelected: bookmarkStatus === 'Read',
    },
  ];

  return {
    title: mangaTitle,
    options: bookmarkStatus
      ? [
          ...baseOptions,
          {
            text: 'Remove bookmark',
            onPress: handleRemoveBookmark,
            icon: 'trash-outline' as IconName,
            isSelected: false,
            destructive: true,
          },
        ]
      : baseOptions,
  };
};

export const getChapterLongPressAlertConfig = (
  isRead: boolean,
  chapterNumber: string,
  mangaDetails: any,
  id: string,
  readChapters: string[],
  setReadChapters: (chapters: string[]) => void,
  onSuccess?: (markedCount: number, chapterNumber: string) => void,
  onError?: () => void
) => {
  if (!isRead) {
    return {
      type: 'confirm',
      title: 'Mark Chapters as Read',
      message: `Do you want to mark all chapters up to chapter ${chapterNumber} as read?`,
      options: [
        {
          text: 'Cancel',
          onPress: () => {},
        },
        {
          text: 'Yes',
          onPress: async () => {
            try {
              const chaptersToMark =
                mangaDetails?.chapters
                  .filter((ch: any) => {
                    const currentChapter = parseFloat(ch.number);
                    const selectedChapter = parseFloat(chapterNumber);
                    return (
                      ch.number === chapterNumber ||
                      currentChapter <= selectedChapter
                    );
                  })
                  .map((ch: any) => ch.number) || [];

              setReadChapters(
                await addReadChapters(id, mangaDetails, [
                  ...readChapters,
                  ...chaptersToMark,
                ])
              );

              // Call success callback with the count of newly marked chapters
              const newlyMarkedCount = chaptersToMark.filter(
                (ch: string) => !readChapters.includes(ch)
              ).length;
              onSuccess?.(newlyMarkedCount, chapterNumber);
            } catch (error) {
              console.error('Error marking chapters as read:', error);
              onError?.();
            }
          },
        },
      ],
    };
  }
  return null;
};

// Download-related functions for MangaData management

export const updateDownloadStatus = async (
  mangaId: string,
  chapterNumber: string,
  downloadProgress: DownloadProgress
): Promise<void> => {
  try {
    const mangaData = await getMangaData(mangaId);
    if (!mangaData) {
      console.warn(`No manga data found for ID: ${mangaId}`);
      return;
    }

    const updatedData: MangaData = {
      ...mangaData,
      downloadStatus: {
        ...mangaData.downloadStatus,
        [chapterNumber]: downloadProgress,
      },
      lastUpdated: Date.now(),
    };

    // If download is completed, add to downloadedChapters
    if (downloadProgress.status === DownloadStatus.COMPLETED) {
      const downloadedChapters = mangaData.downloadedChapters || [];
      if (!downloadedChapters.includes(chapterNumber)) {
        updatedData.downloadedChapters = [...downloadedChapters, chapterNumber];
      }
    }

    await setMangaData(updatedData);
  } catch (error) {
    console.error('Error updating download status:', error);
  }
};

export const removeDownloadStatus = async (
  mangaId: string,
  chapterNumber: string
): Promise<void> => {
  try {
    const mangaData = await getMangaData(mangaId);
    if (!mangaData) return;

    const updatedDownloadStatus = { ...mangaData.downloadStatus };
    delete updatedDownloadStatus[chapterNumber];

    const downloadedChapters = (mangaData.downloadedChapters || []).filter(
      (ch) => ch !== chapterNumber
    );

    const updatedData: MangaData = {
      ...mangaData,
      downloadStatus: updatedDownloadStatus,
      downloadedChapters,
      lastUpdated: Date.now(),
    };

    await setMangaData(updatedData);
  } catch (error) {
    console.error('Error removing download status:', error);
  }
};

export const updateTotalDownloadSize = async (
  mangaId: string,
  sizeChange: number
): Promise<void> => {
  try {
    const mangaData = await getMangaData(mangaId);
    if (!mangaData) return;

    const currentSize = mangaData.totalDownloadSize || 0;
    const updatedData: MangaData = {
      ...mangaData,
      totalDownloadSize: Math.max(0, currentSize + sizeChange),
      lastUpdated: Date.now(),
    };

    await setMangaData(updatedData);
  } catch (error) {
    console.error('Error updating total download size:', error);
  }
};

export const getDownloadedChapters = async (
  mangaId: string
): Promise<string[]> => {
  try {
    const mangaData = await getMangaData(mangaId);
    return mangaData?.downloadedChapters || [];
  } catch (error) {
    console.error('Error getting downloaded chapters:', error);
    return [];
  }
};

export const getChapterDownloadStatus = async (
  mangaId: string,
  chapterNumber: string
): Promise<DownloadProgress | null> => {
  try {
    const mangaData = await getMangaData(mangaId);
    return mangaData?.downloadStatus?.[chapterNumber] || null;
  } catch (error) {
    console.error('Error getting chapter download status:', error);
    return null;
  }
};

export const isChapterDownloaded = async (
  mangaId: string,
  chapterNumber: string
): Promise<boolean> => {
  try {
    const downloadedChapters = await getDownloadedChapters(mangaId);
    return downloadedChapters.includes(chapterNumber);
  } catch (error) {
    console.error('Error checking if chapter is downloaded:', error);
    return false;
  }
};

export const getAllDownloadedManga = async (): Promise<MangaData[]> => {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const mangaKeys = keys.filter((key) =>
      key.startsWith(MANGA_STORAGE_PREFIX)
    );

    const mangaDataPromises = mangaKeys.map(async (key) => {
      const value = await AsyncStorage.getItem(key);
      return value ? (JSON.parse(value) as MangaData) : null;
    });

    const allMangaData = await Promise.all(mangaDataPromises);

    // Filter to only include manga with downloaded chapters
    return allMangaData.filter(
      (data): data is MangaData =>
        data !== null &&
        data.downloadedChapters !== undefined &&
        data.downloadedChapters.length > 0
    );
  } catch (error) {
    console.error('Error getting all downloaded manga:', error);
    return [];
  }
};

export const getTotalDownloadSize = async (): Promise<number> => {
  try {
    const downloadedManga = await getAllDownloadedManga();
    return downloadedManga.reduce(
      (total, manga) => total + (manga.totalDownloadSize || 0),
      0
    );
  } catch (error) {
    console.error('Error calculating total download size:', error);
    return 0;
  }
};
