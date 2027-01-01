// Uygulamanın tek paylaşım kuyruğu: motoru (engine.ts) gerçek bağımlılıklarla kurar, kullanıcı
// verisi temizleyicisine bağlar (mimari 8.5), bağlantı / uygulama durumu / oturum olaylarında
// sürdürür ve paylaşım köprüsünü (bridge.ts) oturum açıkken bağlar (M4b K10).
import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
import type { WearLog } from '@kombin/contract';
import { router } from 'expo-router';
import { File } from 'expo-file-system';
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { isDeletionPausingQueues, subscribeDeletionPause } from '../account/deletion.ts';
import { appQueryClient, queryPersister } from '../query/queryClient.ts';
import { subscribeLegalAccepted } from '../session/legalAccepted.ts';
import { getSessionState, subscribeSession } from '../session/session.ts';
import { onCacheOwnerRestored, registerUserDataCleaner } from '../session/userData.ts';
import type { QueueReadState } from '../upload/types.ts';
import { WEAR_KEYS } from '../wear/api.ts';
import { SHARE_KEYS, fetchShare, postShare } from './api.ts';
import { registerShareBridge, type ShareBridge } from './bridge.ts';
import { clearShareDraft, setShareDraft } from './draft.ts';
import { ShareEngine } from './engine.ts';
import { deleteAllShareFiles, listShareFiles, locateShareFile } from './photo.ts';
import type { ShareQueueData } from './types.ts';

export const shareQueue = new ShareEngine({
  storage: AsyncStorage,
  now: () => Date.now(),
  // Hesap silme sürerken (ve sonucu belirsizken form açıkken) kuyruk ağa çıkmaz (account/deletion.ts).
  isOnline: () => onlineManager.isOnline() && !isDeletionPausingQueues(),
  isActive: () => AppState.currentState === 'active' || AppState.currentState == null,
  sessionOwner: () => (getSessionState().status === 'signedIn' ? queryPersister.getOwner() : null),
  upload: (job) => {
    if (job.fileUri === null) return Promise.reject(new Error('Yerel kopya yok.'));
    return postShare({
      key: job.id,
      wearLogId: job.wearLogId,
      caption: job.caption,
      itemIds: job.itemIds,
      fileUri: job.fileUri,
    });
  },
  fetchShare: (id) => fetchShare(id),
  locateFile: locateShareFile,
  fileExists: (uri) => new File(uri).exists,
  deleteFile: (uri) => {
    const file = new File(uri);
    if (file.exists) file.delete();
  },
  deleteAllFiles: deleteAllShareFiles,
  listFiles: listShareFiles,
  onServerChange: () => {
    void appQueryClient.invalidateQueries({ queryKey: SHARE_KEYS.feed });
    void appQueryClient.invalidateQueries({ queryKey: SHARE_KEYS.myRoot });
    void appQueryClient.invalidateQueries({ queryKey: WEAR_KEYS.wearLogs });
  },
});

// Oturum `401` ile düşünce kuyruk kalır, yalnız ona ait olmayan dosyalar silinir (S-300).
registerUserDataCleaner(
  async () => {
    clearShareDraft();
    await shareQueue.clear();
  },
  // Açılışta sahibi okunamadığı için yüklenmemiş kuyruk, aynı kişi girince yüklenir.
  async (owner) => {
    clearShareDraft();
    if (owner !== null && !shareQueue.isLoaded()) await shareQueue.load(owner);
    else shareQueue.pruneFiles();
  },
);

/** Köprü: P-10 "Paylaş" → P-11; P-31 / K-04 "Tekrar dene" → kuyruk. */
export const shareBridge: ShareBridge = {
  start(wearLog: WearLog) {
    setShareDraft(wearLog);
    router.push('/paylas');
  },
  hasLocalPhoto: (wearLogId) => shareQueue.hasLocalPhoto(wearLogId),
  localState: (wearLogId) => shareQueue.localState(wearLogId),
  retry: (wearLogId) => {
    shareQueue.retry(wearLogId);
  },
};

function syncBridge(): void {
  registerShareBridge(getSessionState().status === 'signedIn' ? shareBridge : null);
}

/** Kök yerleşim bir kez çağırır: bağlantı, öne gelme ve oturum açılışında kuyruk sürer. */
export function connectShareQueue(): () => void {
  const offOnline = onlineManager.subscribe((online) => {
    if (online) shareQueue.resume();
  });
  const appState = AppState.addEventListener('change', (status) => {
    if (status === 'active') shareQueue.resume();
  });
  const offSession = subscribeSession(() => {
    syncBridge();
    if (getSessionState().status === 'signedIn') shareQueue.resume();
  });
  const offDeletion = subscribeDeletionPause(() => {
    if (!isDeletionPausingQueues()) shareQueue.resume();
  });
  const offLegal = subscribeLegalAccepted(() => shareQueue.resume());
  const offOwner = onCacheOwnerRestored(() => shareQueue.resume());
  syncBridge();
  shareQueue.resume();
  return () => {
    offLegal();
    offOwner();
    offDeletion();
    offOnline();
    appState.remove();
    offSession();
    registerShareBridge(null);
  };
}

export function useShareQueue(): ShareQueueData {
  return useSyncExternalStore(shareQueue.subscribe, shareQueue.getSnapshot, shareQueue.getSnapshot);
}

export function useShareReadState(): QueueReadState {
  return useSyncExternalStore(
    shareQueue.subscribe,
    shareQueue.getReadState,
    shareQueue.getReadState,
  );
}
