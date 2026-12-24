import { atom, injectStore, injectEffect, injectMemo, api } from '@zedux/react';
import { SettingsAtomState } from '@/types/atoms';
import {
  readStoredSettings,
  updateStoredSettings,
  subscribeToSettings,
  type StoredSettings,
} from '@/services/settingsStorage';
import { logger } from '@/utils/logger';

const DEFAULT_DOWNLOAD_SETTINGS = {
  maxConcurrentDownloads: 3,
  maxStorageSize: 2 * 1024 * 1024 * 1024, // 2GB
  autoDownloadBookmarked: false,
  downloadQuality: 'original' as const,
  enableBackgroundDownloads: true,
  storageWarningThreshold: 85, // 85%
  autoCleanupEnabled: false,
  autoCleanupDays: 30,
};

const DEFAULT_SETTINGS: SettingsAtomState = {
  theme: 'system',
  enableDebugTab: false,
  onboardingCompleted: false,
  defaultLayout: 'list',
  readingMode: 'auto',
  readerBackground: 'default',
  showPageIndicator: false,
  readerImageFit: 'both',
  progressBarPosition: 'none',
  readerDimPercent: 0,
  keepHeaderVisible: false,
  downloadSettings: DEFAULT_DOWNLOAD_SETTINGS,
  showReaderSettingsButton: true,
};

/**
 * Settings Atom
 *
 * Manages all app-wide settings with AsyncStorage persistence and legacy migration.
 *
 * Key behaviors:
 * - Shares serialized `app_settings` writes with settingsService
 * - Provides default values for any missing fields on load
 * - Migrates legacy `searchLayout` field to `defaultLayout` automatically
 * - `updateSettings` merges partial updates, deep-merging `downloadSettings`
 * - `loaded` resolves once the saved settings (or, if unreadable, the defaults)
 *   are in the store; the root layout holds the splash screen until then
 *
 * Dependencies: settingsStorage
 * Persistence: AsyncStorage key `app_settings`
 *
 * @see hooks/useSettings.ts for React hook access
 * @see atoms/themeAtom.ts which reads theme/accentColor from this atom
 * @see Requirements 6.1–6.5
 */
export const settingsAtom = atom('settings', () => {
  const store = injectStore<SettingsAtomState>(DEFAULT_SETTINGS);
  const load = injectMemo(() => {
    let finish = () => {};
    const loaded = new Promise<void>((resolve) => (finish = resolve));
    return { loaded, finish };
  }, []);

  const normalize = (parsed: StoredSettings): SettingsAtomState => ({
    ...DEFAULT_SETTINGS,
    ...parsed,
    defaultLayout: parsed.defaultLayout || parsed.searchLayout || 'list',
    downloadSettings: {
      ...DEFAULT_DOWNLOAD_SETTINGS,
      ...parsed.downloadSettings,
    },
  });

  injectEffect(() => {
    let disposed = false;
    let revision = 0;
    const unsubscribe = subscribeToSettings((settings) => {
      revision++;
      if (!disposed) store.setState(normalize(settings));
    });
    void readStoredSettings()
      .then((settings) => {
        if (!disposed && revision === 0) store.setState(normalize(settings));
      })
      .catch((error) => {
        logger().error('Storage', 'Failed to load settings', { error });
      })
      .finally(load.finish);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  const updateSettings = async (updates: Partial<SettingsAtomState>) => {
    const current = store.getState();
    store.setState(
      normalize({
        ...current,
        ...updates,
        downloadSettings: {
          ...current.downloadSettings,
          ...updates.downloadSettings,
        },
      })
    );
    try {
      await updateStoredSettings((current) => ({
        ...current,
        ...updates,
        ...(updates.downloadSettings
          ? {
              downloadSettings: {
                ...DEFAULT_DOWNLOAD_SETTINGS,
                ...current.downloadSettings,
                ...updates.downloadSettings,
              },
            }
          : {}),
      }));
    } catch (error) {
      logger().error('Storage', 'Failed to persist settings', { error });
    }
  };

  return api(store).setExports({ updateSettings, loaded: load.loaded });
});
