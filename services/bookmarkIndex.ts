import AsyncStorage from '@react-native-async-storage/async-storage';

const BOOKMARK_KEYS_KEY = 'bookmarkKeys';
let writeChain: Promise<unknown> = Promise.resolve();

/** The index is shared by every manga, so its writes need one shared queue. */
export function updateBookmarkIndex(
  updater: (keys: string[]) => string[] | Promise<string[]>
): Promise<string[]> {
  const pending = writeChain.then(async () => {
    const raw = await AsyncStorage.getItem(BOOKMARK_KEYS_KEY);
    const current: string[] = raw ? JSON.parse(raw) : [];
    const next = Array.from(new Set(await updater(current)));
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      await AsyncStorage.setItem(BOOKMARK_KEYS_KEY, JSON.stringify(next));
    }
    return next;
  });
  writeChain = pending.catch(() => {});
  return pending;
}
