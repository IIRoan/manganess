const BOOKMARK_KEYS_KEY = 'bookmarkKeys';
const BOOKMARK_CHANGED_KEY = 'bookmarkChanged';

/** Old bookmarks stored `title_<id>` and `image_<id>`. The cover cache index shares that prefix. */
function isLegacyTitleOrImageKey(key: string): boolean {
  return (
    (key.startsWith('title_') || key.startsWith('image_')) &&
    key !== 'image_cache_metadata'
  );
}

export function isLegacyBookmarkSplitKey(key: string): boolean {
  if (key === BOOKMARK_KEYS_KEY || key === BOOKMARK_CHANGED_KEY) {
    return false;
  }

  return key.startsWith('bookmark_');
}

export function isLegacySplitStorageKey(key: string): boolean {
  if (isLegacyBookmarkSplitKey(key)) {
    return true;
  }

  if (isLegacyTitleOrImageKey(key)) {
    return true;
  }

  return /^manga_.+_read_chapters$/.test(key);
}

export function isOrphanedLegacySplitKey(
  key: string,
  allKeys: readonly string[]
): boolean {
  if (isLegacyTitleOrImageKey(key)) {
    const id = key.replace(/^(title|image)_/, '');
    return (
      !allKeys.includes(`bookmark_${id}`) && !allKeys.includes(`manga_${id}`)
    );
  }

  if (/^manga_.+_read_chapters$/.test(key)) {
    const id = key.replace(/^manga_/, '').replace(/_read_chapters$/, '');
    return (
      !allKeys.includes(`bookmark_${id}`) && !allKeys.includes(`manga_${id}`)
    );
  }

  return false;
}
