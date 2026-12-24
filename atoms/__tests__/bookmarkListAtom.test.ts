import AsyncStorage from '@react-native-async-storage/async-storage';
import type { MangaData } from '@/types/manga';
import { bookmarkListAtom } from '../bookmarkListAtom';
import { createTestEcosystem } from '../testUtils';

const manga = (id: string, rest: Partial<MangaData> = {}): MangaData => ({
  id,
  title: id,
  bannerImage: '',
  bookmarkStatus: 'Reading',
  readChapters: [],
  lastUpdated: 1,
  ...rest,
});

describe('bookmarkListAtom', () => {
  let ecosystem: ReturnType<typeof createTestEcosystem>;
  const open = async () => {
    const list = ecosystem.getInstance(bookmarkListAtom);
    await list.exports.refreshBookmarks();
    return list;
  };

  beforeEach(async () => {
    await AsyncStorage.clear();
    ecosystem = createTestEcosystem();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    ecosystem.reset();
  });

  it('updates a title that is already in the list instead of adding it twice', async () => {
    const list = await open();
    await list.exports.addBookmark(manga('a'));
    await list.exports.addBookmark(manga('b'));
    await list.exports.addBookmark(manga('a', { bookmarkStatus: 'Read' }));

    expect(
      list.getState().bookmarks.map((b) => [b.id, b.bookmarkStatus])
    ).toEqual([
      ['a', 'Read'],
      ['b', 'Reading'],
    ]);
    expect(list.getState().bookmarkKeys).toEqual(['bookmark_a', 'bookmark_b']);
  });

  it('changes a listed title in place and ignores an unlisted one', async () => {
    const list = await open();
    await list.exports.addBookmark(manga('a'));
    list.exports.updateBookmarkInList(manga('a', { readChapters: ['1'] }));
    list.exports.updateBookmarkInList(manga('b'));
    expect(list.getState().bookmarks).toEqual([
      manga('a', { readChapters: ['1'] }),
    ]);
  });

  it('skips a damaged record and keeps the rest of the library', async () => {
    await AsyncStorage.multiSet([
      ['bookmarkKeys', '["bookmark_a","bookmark_bad","bookmark_gone"]'],
      ['manga_a', JSON.stringify(manga('a'))],
      ['manga_bad', '{"id":'],
    ]);
    const list = await open();
    expect(list.getState().bookmarks).toEqual([manga('a')]);
  });

  it('keeps showing the library when storage fails', async () => {
    const list = await open();
    await list.exports.addBookmark(manga('a'));
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValue(new Error('disk'));
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValue(new Error('disk'));

    await list.exports.refreshBookmarks();
    // Not saved, so it must not look as if it were.
    await list.exports.addBookmark(manga('b'));
    expect(list.getState().bookmarks).toEqual([manga('a')]);
  });
});
