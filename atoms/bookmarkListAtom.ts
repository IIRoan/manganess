import { atom, injectStore, injectEffect, api } from '@zedux/react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { BookmarkListAtomState } from '@/types/atoms';
import { MangaData } from '@/types/manga';
import { logger } from '@/utils/logger';
import { offlineCacheService } from '@/services/offlineCacheService';
import { updateBookmarkIndex } from '@/services/bookmarkIndex';
import { unbookmarkManga } from '@/services/bookmarkService';

const MANGA_STORAGE_PREFIX = 'manga_';
const BOOKMARK_KEYS_KEY = 'bookmarkKeys';
const BOOKMARK_CHANGED_KEY = 'bookmarkChanged';

/**
 * Bookmark List Atom
 *
 * Manages the list of all bookmarked manga. Loads all bookmarks from AsyncStorage
 * on initialization by reading the `bookmarkKeys` index and fetching each entry.
 *
 * Key behaviors:
 * - Maintains `bookmarkKeys` array for backwards compatibility with legacy code
 * - Sets `bookmarkChanged` flag in AsyncStorage on every mutation
 * - Triggers offline cache update when bookmarks change
 * - `addBookmark` is idempotent — updates in-place if manga already bookmarked
 *
 * Dependencies: offlineCacheService (for cache updates, non-critical)
 * Persistence: AsyncStorage keys `bookmarkKeys` + `manga_${id}` per bookmark
 *
 * @see hooks/useBookmarks.ts for React hook access
 * @see atoms/bookmarkAtomFamily.ts for per-manga atom instances
 * @see atoms/selectors/bookmarkSelectors.ts for derived selectors
 * @see Requirements 5.1–5.7
 */
export const bookmarkListAtom = atom('bookmarkList', () => {
  const store = injectStore<BookmarkListAtomState>({
    bookmarks: [],
    bookmarkKeys: [],
    lastUpdated: 0,
  });

  const refreshBookmarks = async () => {
    const log = logger();
    try {
      const raw = await AsyncStorage.getItem(BOOKMARK_KEYS_KEY);
      const keys: string[] = raw ? JSON.parse(raw) : [];
      const records = await AsyncStorage.multiGet(
        keys.map((key) => key.replace('bookmark_', MANGA_STORAGE_PREFIX))
      );
      const bookmarks = records.flatMap(([, value]): MangaData[] => {
        try {
          const manga = value ? JSON.parse(value) : null;
          // null means "taken out of the library"; the record keeps progress.
          return manga && manga.bookmarkStatus !== null ? [manga] : [];
        } catch {
          return [];
        }
      });

      store.setState({
        bookmarks,
        bookmarkKeys: keys,
        lastUpdated: Date.now(),
      });

      log.info('Storage', 'Loaded bookmarks', { count: bookmarks.length });
    } catch (error) {
      log.error('Storage', 'Failed to load bookmarks', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  // Load all bookmarks from AsyncStorage on initialization
  injectEffect(() => {
    void refreshBookmarks();
  }, []);

  const setBookmarkChanged = async () => {
    try {
      await AsyncStorage.setItem(BOOKMARK_CHANGED_KEY, 'true');
    } catch (error) {
      logger().error('Storage', 'Failed to set bookmarkChanged flag', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const addBookmark = async (manga: MangaData) => {
    const log = logger();
    try {
      // Persist individual manga data
      await AsyncStorage.setItem(
        `${MANGA_STORAGE_PREFIX}${manga.id}`,
        JSON.stringify(manga)
      );

      const bookmarkKey = `bookmark_${manga.id}`;
      const updatedKeys = await updateBookmarkIndex((keys) => [
        ...keys,
        bookmarkKey,
      ]);
      const currentState = store.getState();

      // Check if already bookmarked - update in place
      const existingIndex = currentState.bookmarks.findIndex(
        (b) => b.id === manga.id
      );
      let updatedBookmarks: MangaData[];

      if (existingIndex >= 0) {
        updatedBookmarks = [...currentState.bookmarks];
        updatedBookmarks[existingIndex] = manga;
      } else {
        updatedBookmarks = [...currentState.bookmarks, manga];
      }

      store.setState({
        bookmarks: updatedBookmarks,
        bookmarkKeys: updatedKeys,
        lastUpdated: Date.now(),
      });

      await setBookmarkChanged();

      // Trigger offline cache for bookmarked manga
      try {
        await offlineCacheService.updateMangaBookmarkStatus(manga.id, true);
      } catch {
        // Non-critical, don't fail the bookmark operation
      }

      log.info('Storage', 'Bookmark added', { mangaId: manga.id });
    } catch (error) {
      log.error('Storage', 'Failed to add bookmark', {
        mangaId: manga.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const removeBookmark = async (mangaId: string) => {
    const log = logger();
    try {
      const updatedKeys = await unbookmarkManga(mangaId);

      store.setState({
        bookmarks: store
          .getState()
          .bookmarks.filter((bookmark) => bookmark.id !== mangaId),
        bookmarkKeys: updatedKeys,
        lastUpdated: Date.now(),
      });

      log.info('Storage', 'Bookmark removed', { mangaId });
    } catch (error) {
      log.error('Storage', 'Failed to remove bookmark', {
        mangaId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const updateBookmarkInList = (manga: MangaData) => {
    const currentState = store.getState();
    const index = currentState.bookmarks.findIndex((b) => b.id === manga.id);
    if (index >= 0) {
      const updatedBookmarks = [...currentState.bookmarks];
      updatedBookmarks[index] = manga;
      store.setState({
        ...currentState,
        bookmarks: updatedBookmarks,
        lastUpdated: Date.now(),
      });
    }
  };

  return api(store).setExports({
    addBookmark,
    removeBookmark,
    refreshBookmarks,
    updateBookmarkInList,
  });
});
