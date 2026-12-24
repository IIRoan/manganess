import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SettingsAtomState } from '@/types/atoms';
import { logger } from '@/utils/logger';

export type StoredSettings = Partial<SettingsAtomState> & {
  searchLayout?: 'grid' | 'list';
};

const SETTINGS_KEY = 'app_settings';
let writeChain: Promise<unknown> = Promise.resolve();
const listeners = new Set<(settings: StoredSettings) => void>();

async function readRecord(): Promise<StoredSettings> {
  const raw = await AsyncStorage.getItem(SETTINGS_KEY);
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') return parsed;
  } catch (error) {
    // Every write reads first, so an unreadable record must not block saving.
    logger().error('Storage', 'Stored settings are unreadable, resetting', {
      error,
    });
  }
  return {};
}

export async function readStoredSettings(): Promise<StoredSettings> {
  await writeChain;
  return readRecord();
}

/** All settings writers merge against the latest persisted record. */
export function updateStoredSettings(
  updater: (current: StoredSettings) => StoredSettings
): Promise<StoredSettings> {
  const pending = writeChain.then(async () => {
    const next = updater(await readRecord());
    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    listeners.forEach((listener) => listener(next));
    return next;
  });
  writeChain = pending.catch(() => {});
  return pending;
}

export function subscribeToSettings(
  listener: (settings: StoredSettings) => void
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
