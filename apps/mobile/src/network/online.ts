// Bağlantı durumu (mimari 8.5). `expo-network` olayları TanStack Query'nin `onlineManager`'ına
// bağlanır: bağlantı yokken sorgular duraklar (önbellekteki son hâl gösterilir), bağlantı gelince
// kendiliğinden yenilenir. "Bağlantı yok" şeridi aynı kaynağı okur.
import { onlineManager } from '@tanstack/react-query';
import * as Network from 'expo-network';
import { useSyncExternalStore } from 'react';

/**
 * İnternete ulaşılamıyor mu? `isInternetReachable` bilinmiyorsa (`undefined`/`null`) yalnız
 * `isConnected === false` bağlantısız sayılır; yanlışlıkla şerit gösterilmesin.
 */
export function isOfflineState(
  state: Pick<Network.NetworkState, 'isConnected' | 'isInternetReachable'>,
): boolean {
  return state.isConnected === false || state.isInternetReachable === false;
}

/** Kök yerleşim bir kez çağırır. Dönen işlev aboneliği kaldırır. */
export function connectOnlineManager(): () => void {
  onlineManager.setEventListener((setOnline) => {
    void Network.getNetworkStateAsync()
      .then((state) => setOnline(!isOfflineState(state)))
      .catch(() => undefined);
    const subscription = Network.addNetworkStateListener((state) => {
      setOnline(!isOfflineState(state));
    });
    return () => subscription.remove();
  });
  return () => onlineManager.setEventListener(() => () => undefined);
}

function subscribe(listener: () => void): () => void {
  return onlineManager.subscribe(listener);
}

function getOnline(): boolean {
  return onlineManager.isOnline();
}

export function useIsOnline(): boolean {
  return useSyncExternalStore(subscribe, getOnline, getOnline);
}
