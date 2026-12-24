import AsyncStorage from '@react-native-async-storage/async-storage';
import { migrateToNewStorage } from '@/services/settingsService';
import {
  getMangaData,
  pruneStaleBookmarkIndexEntries,
} from '@/services/bookmarkService';
import { mangaIdFromRecordKey } from '@/services/bookmarkIndex';
import {
  extractHidFromCompositeId,
  hasAttemptedLegacyMigration,
  isLikelyLegacyMangaId,
  markLegacyMigrationAttempted,
  portLegacyMangaToNewId,
  resolveStoredMangaId,
} from '@/services/mangaIdMigrationService';
import {
  isLegacyBookmarkSplitKey,
  isOrphanedLegacySplitKey,
} from '@/utils/legacyStorageKeys';
import { logger } from '@/utils/logger';

const STARTUP_MIGRATION_COMPLETED_KEY = 'startup_migration_completed_v1';
const MAX_FAILED_LOOKUPS = 3;
export { isLegacySplitStorageKey } from '@/utils/legacyStorageKeys';

export type StartupMigrationPhase =
  'checking' | 'migrating_storage' | 'migrating_ids' | 'complete';

export interface StartupMigrationProgress {
  phase: StartupMigrationPhase;
  title: string;
  message: string;
  current?: number;
  total?: number;
}

export interface LegacyStorageDetection {
  needsMigration: boolean;
  needsStorageMigration: boolean;
  needsProviderIdMigration: boolean;
  legacyBookmarkKeyCount: number;
  legacyMangaIds: string[];
}

export type StartupMigrationOutcome = 'not_needed' | 'completed' | 'failed';

export interface StartupMigrationResult {
  outcome: StartupMigrationOutcome;
  storageMigrated: number;
  idsRemapped: number;
  idsKeptLocal: number;
  failures: number;
}

export const STARTUP_MIGRATION_MESSAGES = {
  checking: {
    title: 'Checking your library',
    message:
      'We are looking for bookmarks and reading progress saved from an older version of MangaNess.',
  },
  checkingBoth: {
    title: 'Checking your library',
    message:
      'We found data from an older MangaNess version and outdated MangaFire links. We will update your saved library first, then refresh your manga links.',
  },
  migrating_storage: {
    title: 'Updating saved data',
    message:
      'MangaNess recently changed how bookmarks are stored. We are moving your library to the new format now.',
  },
  migrating_ids: {
    title: 'Updating manga links',
    message:
      'MangaFire changed how manga links work. We are updating your bookmarks to the new links and keeping your reading progress.',
  },
  complete: {
    title: 'Migration complete',
    message:
      'Your library has been updated for the latest version of MangaNess.',
  },
} as const;

export function buildStartupCheckingProgress(
  detection: Pick<
    LegacyStorageDetection,
    'needsStorageMigration' | 'needsProviderIdMigration'
  >
): StartupMigrationProgress {
  const needsBoth =
    detection.needsStorageMigration && detection.needsProviderIdMigration;

  return {
    phase: 'checking',
    ...(needsBoth
      ? STARTUP_MIGRATION_MESSAGES.checkingBoth
      : STARTUP_MIGRATION_MESSAGES.checking),
  };
}

export async function hasCompletedStartupMigration(): Promise<boolean> {
  const value = await AsyncStorage.getItem(STARTUP_MIGRATION_COMPLETED_KEY);
  return value === 'true';
}

export async function markStartupMigrationCompleted(): Promise<void> {
  await AsyncStorage.setItem(STARTUP_MIGRATION_COMPLETED_KEY, 'true');
}

export async function needsMangaIdMigration(id: string): Promise<boolean> {
  const normalizedId = id.trim();
  // Decide from the ID first: a migrated library then costs no storage reads.
  if (
    !extractHidFromCompositeId(normalizedId) &&
    !isLikelyLegacyMangaId(normalizedId)
  ) {
    return false;
  }

  return !(await hasAttemptedLegacyMigration(normalizedId));
}

export async function collectLegacyMangaIds(
  allKeys: readonly string[]
): Promise<string[]> {
  const ids = new Set<string>();

  // The bookmark index only lists manga that also have a record in allKeys.
  for (const key of allKeys) {
    const id = isLegacyBookmarkSplitKey(key)
      ? key.replace('bookmark_', '')
      : mangaIdFromRecordKey(key);
    if (id && (await needsMangaIdMigration(id))) {
      ids.add(id);
    }
  }

  return Array.from(ids);
}

function countLegacyBookmarkSplitKeys(allKeys: readonly string[]): number {
  return allKeys.filter(isLegacyBookmarkSplitKey).length;
}

export async function detectLegacyStorageNeeds(): Promise<LegacyStorageDetection> {
  await pruneStaleBookmarkIndexEntries();

  const allKeys = await AsyncStorage.getAllKeys();
  const orphanedKeys = allKeys.filter((key) =>
    isOrphanedLegacySplitKey(key, allKeys)
  );
  if (orphanedKeys.length > 0) {
    await AsyncStorage.multiRemove(orphanedKeys);
  }

  let legacyMangaIds = await collectLegacyMangaIds(allKeys);
  if (legacyMangaIds.length > 0 && (await hasCompletedStartupMigration())) {
    for (const legacyId of legacyMangaIds) {
      await markLegacyMigrationAttempted(legacyId);
    }
    legacyMangaIds = [];
  }

  const legacyBookmarkKeyCount = countLegacyBookmarkSplitKeys(allKeys);
  const needsStorageMigration = legacyBookmarkKeyCount > 0;
  const needsProviderIdMigration = legacyMangaIds.length > 0;

  return {
    needsMigration: needsStorageMigration || needsProviderIdMigration,
    needsStorageMigration,
    needsProviderIdMigration,
    legacyBookmarkKeyCount,
    legacyMangaIds,
  };
}

async function migrateProviderMangaIds(
  legacyMangaIds: string[],
  onProgress?: (progress: StartupMigrationProgress | null) => void
): Promise<{
  idsRemapped: number;
  idsKeptLocal: number;
  failures: number;
}> {
  const log = logger();
  let idsRemapped = 0;
  let idsKeptLocal = 0;
  let failures = 0;
  let failedLookups = 0;

  if (legacyMangaIds.length === 0) {
    return { idsRemapped, idsKeptLocal, failures };
  }

  // Looking up links can take long and needs no one to wait for it.
  onProgress?.(null);

  for (let index = 0; index < legacyMangaIds.length; index += 1) {
    const legacyId = legacyMangaIds[index]!;

    try {
      const storedManga = await getMangaData(legacyId);
      const resolution = await resolveStoredMangaId(
        legacyId,
        storedManga?.title
      );

      if (resolution.action === 'remap') {
        onProgress?.({
          phase: 'migrating_ids',
          title: STARTUP_MIGRATION_MESSAGES.migrating_ids.title,
          message: `Updating bookmark ${index + 1} of ${legacyMangaIds.length}...`,
          current: index + 1,
          total: legacyMangaIds.length,
        });
        await portLegacyMangaToNewId(legacyId, {
          newId: resolution.toId,
          title: resolution.title,
          bannerImage: resolution.bannerImage,
        });
        idsRemapped += 1;
        continue;
      }

      if (resolution.action === 'use_current' && resolution.id !== legacyId) {
        onProgress?.({
          phase: 'migrating_ids',
          title: STARTUP_MIGRATION_MESSAGES.migrating_ids.title,
          message: `Updating bookmark ${index + 1} of ${legacyMangaIds.length}...`,
          current: index + 1,
          total: legacyMangaIds.length,
        });
        await portLegacyMangaToNewId(legacyId, {
          newId: resolution.id,
          title: resolution.title,
          bannerImage: resolution.bannerImage,
        });
        idsRemapped += 1;
        continue;
      }

      if (resolution.action === 'local_only' && resolution.lookupFailed) {
        failures += 1;
        failedLookups += 1;
        // The site looks down: let the user in and try again next start.
        onProgress?.(null);
        if (failedLookups === MAX_FAILED_LOOKUPS) break;
        continue;
      }

      await markLegacyMigrationAttempted(legacyId);
      idsKeptLocal += 1;
    } catch (error) {
      failures += 1;
      log.error('Service', 'Startup legacy manga ID migration failed', {
        legacyId,
        error,
      });
    }
  }

  return { idsRemapped, idsKeptLocal, failures };
}

export async function runStartupMigration(
  onProgress?: (progress: StartupMigrationProgress | null) => void
): Promise<StartupMigrationResult> {
  const log = logger();
  const initialDetection = await detectLegacyStorageNeeds();

  if (!initialDetection.needsMigration) {
    return {
      outcome: 'not_needed',
      storageMigrated: 0,
      idsRemapped: 0,
      idsKeptLocal: 0,
      failures: 0,
    };
  }

  if (initialDetection.needsStorageMigration) {
    onProgress?.(buildStartupCheckingProgress(initialDetection));
  }

  let storageMigrated = 0;
  let idsRemapped = 0;
  let idsKeptLocal = 0;
  let failures = 0;

  if (initialDetection.needsStorageMigration) {
    onProgress?.({
      phase: 'migrating_storage',
      ...STARTUP_MIGRATION_MESSAGES.migrating_storage,
    });

    const storageResult = await migrateToNewStorage();
    if (storageResult.success) {
      const match = storageResult.message.match(/Migrated (\d+) manga/);
      storageMigrated = match?.[1] ? Number.parseInt(match[1], 10) : 0;
    } else {
      failures += 1;
      log.error('Service', 'Startup storage migration failed', {
        message: storageResult.message,
      });
    }
  }

  const postStorageDetection = await detectLegacyStorageNeeds();
  const providerMigration = await migrateProviderMangaIds(
    postStorageDetection.legacyMangaIds,
    onProgress
  );

  idsRemapped = providerMigration.idsRemapped;
  idsKeptLocal = providerMigration.idsKeptLocal;
  failures += providerMigration.failures;

  const didMigrate = storageMigrated > 0 || idsRemapped > 0;

  // Anything that failed is retried on the next start.
  if (failures === 0) {
    await markStartupMigrationCompleted();
  }

  if (failures > 0 && !didMigrate) {
    return {
      outcome: 'failed',
      storageMigrated,
      idsRemapped,
      idsKeptLocal,
      failures,
    };
  }

  if (!didMigrate) {
    return {
      outcome: 'not_needed',
      storageMigrated,
      idsRemapped,
      idsKeptLocal,
      failures,
    };
  }

  onProgress?.({
    phase: 'complete',
    ...STARTUP_MIGRATION_MESSAGES.complete,
  });

  return {
    outcome: 'completed',
    storageMigrated,
    idsRemapped,
    idsKeptLocal,
    failures,
  };
}
