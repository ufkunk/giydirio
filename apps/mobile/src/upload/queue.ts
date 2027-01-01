// Uygulamanın tek yükleme kuyruğu: motoru (engine.ts) gerçek bağımlılıklarla kurar, kullanıcı
// verisi temizleyicisine bağlar (mimari 8.5) ve bağlantı / uygulama durumu / oturum olaylarında
// sürdürür.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
import type { WardrobeItem } from '@kombin/contract';
import { File } from 'expo-file-system';
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { isDeletionPausingQueues, subscribeDeletionPause } from '../account/deletion.ts';
import { apiRequest } from '../api/client.ts';
import { appQueryClient, queryPersister } from '../query/queryClient.ts';
import { getInstallId } from '../session/installId.ts';
import { subscribeLegalAccepted } from '../session/legalAccepted.ts';
import { getSessionState, subscribeSession } from '../session/session.ts';
import { onCacheOwnerRestored, registerUserDataCleaner } from '../session/userData.ts';
import {
  WARDROBE_KEYS,
  asItem,
  deleteItem,
  duplicateCheck,
  fetchItemsByIds,
} from '../wardrobe/api.ts';
import { UploadEngine } from './engine.ts';
import {
  deleteAllUploadFiles,
  deleteTempFiles,
  listUploadFiles,
  locateUploadFile,
} from './prepare.ts';
import type { QueueData, QueueEntry, QueueReadState } from './types.ts';

/** Tek fotoğraf yüklemesinin süre sınırı (10 MB'a kadar gövde; sunucu 180 sn'de keser). */
export const UPLOAD_TIMEOUT_MS = 180_000;

/**
 * 8.1 `POST /wardrobe/items`: çok parçalı gövde, metin parçası (`sourceHash`) dosyadan ÖNCE;
 * `Idempotency-Key` = satır kimliği, `X-Install-Id` her zaman (1.3, rev. 1.8).
 */
export async function uploadPhoto(entry: QueueEntry): Promise<WardrobeItem> {
  if (entry.fileUri === null) throw new Error('Yerel kopya yok.');
  const installId = await getInstallId();
  const form = new FormData();
  form.append('sourceHash', entry.sourceHash);
  // React Native FormData dosya parçası: { uri, name, type }.
  form.append('photo', {
    uri: entry.fileUri,
    name: `${entry.id}.jpg`,
    type: 'image/jpeg',
  } as unknown as Blob);
  const value = await apiRequest<unknown>('/wardrobe/items', {
    method: 'POST',
    formData: form,
    headers: { 'Idempotency-Key': entry.id, 'X-Install-Id': installId },
    timeoutMs: UPLOAD_TIMEOUT_MS,
  });
  return asItem(value);
}

export const uploadQueue = new UploadEngine({
  storage: AsyncStorage,
  now: () => Date.now(),
  // Hesap silme sürerken (ve sonucu belirsizken form açıkken) kuyruk ağa çıkmaz (account/deletion.ts).
  isOnline: () => onlineManager.isOnline() && !isDeletionPausingQueues(),
  sessionOwner: () => (getSessionState().status === 'signedIn' ? queryPersister.getOwner() : null),
  upload: uploadPhoto,
  duplicateCheck,
  fetchItems: (ids) => fetchItemsByIds(ids),
  deleteItem,
  locateFile: locateUploadFile,
  fileExists: (uri) => new File(uri).exists,
  deleteFile: (uri) => {
    const file = new File(uri);
    if (file.exists) file.delete();
  },
  deleteAllFiles: deleteAllUploadFiles,
  listFiles: listUploadFiles,
  deleteTempFiles,
  onServerChange: () => {
    void appQueryClient.invalidateQueries({ queryKey: WARDROBE_KEYS.all });
  },
});

// Oturum `401` ile düşünce kuyruk kalır, yalnız ona ait olmayan dosyalar silinir (S-300).
registerUserDataCleaner(
  () => uploadQueue.clear(),
  // Açılışta sahibi okunamadığı için yüklenmemiş kuyruk, aynı kişi girince yüklenir.
  (owner) =>
    owner !== null && !uploadQueue.isLoaded() ? uploadQueue.load(owner) : uploadQueue.pruneFiles(),
);

/** Kök yerleşim bir kez çağırır: bağlantı, öne gelme ve oturum açılışında kuyruk sürer. */
export function connectUploadQueue(): () => void {
  const offOnline = onlineManager.subscribe((online) => {
    if (online) uploadQueue.resume();
  });
  const appState = AppState.addEventListener('change', (status) => {
    if (status === 'active') uploadQueue.resume();
  });
  const offSession = subscribeSession(() => {
    if (getSessionState().status === 'signedIn') uploadQueue.resume();
  });
  const offDeletion = subscribeDeletionPause(() => {
    if (!isDeletionPausingQueues()) uploadQueue.resume();
  });
  const offLegal = subscribeLegalAccepted(() => uploadQueue.resume());
  const offOwner = onCacheOwnerRestored(() => uploadQueue.resume());
  uploadQueue.resume();
  return () => {
    offLegal();
    offOwner();
    offDeletion();
    offOnline();
    appState.remove();
    offSession();
  };
}

export function useUploadQueue(): QueueData {
  return useSyncExternalStore(
    uploadQueue.subscribe,
    uploadQueue.getSnapshot,
    uploadQueue.getSnapshot,
  );
}

export function useUploadReadState(): QueueReadState {
  return useSyncExternalStore(
    uploadQueue.subscribe,
    uploadQueue.getReadState,
    uploadQueue.getReadState,
  );
}
