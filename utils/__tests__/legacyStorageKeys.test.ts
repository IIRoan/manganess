import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  isLegacySplitStorageKey,
  isOrphanedLegacySplitKey,
} from '../legacyStorageKeys';
import { detectLegacyStorageNeeds } from '@/services/startupMigrationService';

jest.mock('@/services/settingsService', () => ({
  migrateToNewStorage: jest.fn(),
}));

describe('legacyStorageKeys', () => {
  it('still recognises orphaned covers and titles of old bookmarks', () => {
    expect(isOrphanedLegacySplitKey('image_one-piece', [])).toBe(true);
    expect(isOrphanedLegacySplitKey('title_one-piece', [])).toBe(true);
  });

  it('does not mistake the cover cache index for an old bookmark cover', () => {
    expect(isLegacySplitStorageKey('image_cache_metadata')).toBe(false);
    expect(isOrphanedLegacySplitKey('image_cache_metadata', [])).toBe(false);
  });

  it('keeps the cover cache index across an app start', async () => {
    await AsyncStorage.setItem('image_cache_metadata', '{"cover":{}}');

    await detectLegacyStorageNeeds();

    expect(await AsyncStorage.getItem('image_cache_metadata')).toBe(
      '{"cover":{}}'
    );
  });
});
