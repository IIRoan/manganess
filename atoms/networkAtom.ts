import { atom, injectStore, injectEffect } from '@zedux/react';
import NetInfo from '@react-native-community/netinfo';
import { NetworkAtomState } from '@/types/atoms';
import { logger } from '@/utils/logger';

// Debounce delays (in milliseconds)
const OFFLINE_DEBOUNCE_DELAY = 5000; // Wait 5 seconds before marking as offline
// The indicator covers the page title, so it only announces a change.
const OFFLINE_INDICATOR_DURATION = 4000;
const ONLINE_INDICATOR_DURATION = 2000;

/**
 * Network Atom
 *
 * Manages network connectivity status with debouncing to avoid flickering.
 *
 * Key behaviors:
 * - Subscribes to NetInfo once (singleton subscription via Zedux)
 * - Going offline: waits 5s before setting isOffline=true (avoids false positives)
 * - Coming online: clears isOffline immediately
 * - Shows the indicator for 4s after going offline and 2s after coming online
 *
 * Dependencies: NetInfo (external subscription)
 * Persistence: none (ephemeral state)
 *
 * @see hooks/useOffline.ts for React hook access
 * @see Requirements 3.1–3.5
 */
export const networkAtom = atom('network', () => {
  const store = injectStore<NetworkAtomState>({
    isOffline: false,
    isConnected: true,
    networkType: 'unknown',
    isInternetReachable: null,
    showOfflineIndicator: false,
  });

  // NetInfo repeats itself at startup; every new object re-renders all covers.
  const update = (next: Partial<NetworkAtomState>) => {
    const current = store.getState();
    const merged = { ...current, ...next };
    if (JSON.stringify(merged) !== JSON.stringify(current)) {
      store.setState(merged);
    }
  };

  let offlineTimerId: ReturnType<typeof setTimeout> | null = null;
  let indicatorTimerId: ReturnType<typeof setTimeout> | null = null;

  const hideIndicatorAfter = (delay: number) => {
    if (indicatorTimerId) clearTimeout(indicatorTimerId);
    indicatorTimerId = setTimeout(
      () => update({ showOfflineIndicator: false }),
      delay
    );
  };

  injectEffect(() => {
    // Get initial network state
    NetInfo.fetch().then((state) => {
      const isOffline =
        !state.isConnected || state.isInternetReachable === false;
      update({
        isOffline,
        isConnected: state.isConnected ?? false,
        networkType: state.type,
        isInternetReachable: state.isInternetReachable,
        showOfflineIndicator: isOffline,
      });
      if (isOffline) hideIndicatorAfter(OFFLINE_INDICATOR_DURATION);
    });

    // Subscribe to network state changes
    const unsubscribe = NetInfo.addEventListener((state) => {
      const isCurrentlyOffline =
        !state.isConnected || state.isInternetReachable === false;

      if (isCurrentlyOffline) {
        // Clear any pending offline timer before scheduling a new one
        if (offlineTimerId) {
          clearTimeout(offlineTimerId);
        }

        // Only mark as offline after a delay to account for short connectivity losses
        offlineTimerId = setTimeout(() => {
          const isNews = !store.getState().isOffline;
          update({
            isOffline: true,
            isConnected: state.isConnected ?? false,
            networkType: state.type,
            isInternetReachable: state.isInternetReachable,
            ...(isNews ? { showOfflineIndicator: true } : {}),
          });
          if (!isNews) return;
          hideIndicatorAfter(OFFLINE_INDICATOR_DURATION);
          logger().info('Network', 'Device went offline (after debounce)', {
            type: state.type,
            isConnected: state.isConnected,
            isInternetReachable: state.isInternetReachable,
          });
        }, OFFLINE_DEBOUNCE_DELAY);
      } else {
        // Clear any pending offline timer
        if (offlineTimerId) {
          clearTimeout(offlineTimerId);
          offlineTimerId = null;
        }

        const wasOffline = store.getState().isOffline;

        // Mark as online immediately
        update({
          isOffline: false,
          isConnected: state.isConnected ?? false,
          networkType: state.type,
          isInternetReachable: state.isInternetReachable,
          ...(wasOffline ? { showOfflineIndicator: true } : {}),
        });

        if (wasOffline) {
          hideIndicatorAfter(ONLINE_INDICATOR_DURATION);
          logger().info('Network', 'Device came online', {
            type: state.type,
            isConnected: state.isConnected,
            isInternetReachable: state.isInternetReachable,
          });
        }
      }
    });

    // Cleanup function
    return () => {
      unsubscribe();
      if (offlineTimerId) {
        clearTimeout(offlineTimerId);
        offlineTimerId = null;
      }
      if (indicatorTimerId) {
        clearTimeout(indicatorTimerId);
        indicatorTimerId = null;
      }
    };
  }, []);

  return store;
});
