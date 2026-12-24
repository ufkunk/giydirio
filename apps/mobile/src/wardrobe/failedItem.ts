// Yüklenemeyen (`FAILED`) parçanın eylemleri: ızgara kartı (G-01) ve ayrıntı (G-08) ortak.
// Kuyruk satırı `clientUploadId` (= `Idempotency-Key`) ile bulunur. Fotoğraf telefondaysa "Tekrar
// dene" (aynı anahtar) + "Kaldır"; yoksa yalnız "Kaldır" (onaysız; sözleşme 8.8 "İstemci").
import type { WardrobeItem } from '@kombin/contract';
import type { RemoveResult, UploadEngine } from '../upload/engine.ts';
import type { FailedMode } from './WardrobeCard.tsx';

type Queue = Pick<
  UploadEngine,
  'entryForUpload' | 'hasLocalFile' | 'retryAvailability' | 'retry' | 'remove' | 'removeServerItem'
>;

export function failedModeOf(queue: Queue, item: WardrobeItem): FailedMode {
  const entry = queue.entryForUpload(item.clientUploadId);
  if (!entry || !queue.hasLocalFile(entry)) return 'noFile';
  return queue.retryAvailability().enabled ? 'retry' : 'retryDisabled';
}

export function retryFailed(queue: Queue, item: WardrobeItem): boolean {
  return queue.retry(item.clientUploadId);
}

/**
 * Sunucu kaydı silinir (`404` de başarı), sonra telefondaki satır ve kopya. Satır yalnız henüz
 * sunucu kaydı yoksa veya kaydı silinen bu parçaysa kaldırılır: eşzamanlı yeniden deneme aynı
 * anahtarla YENİ kayıt eklediyse (yeni `id`) o yükleme sürer (sözleşme 8.8 "yalnız eski `id`'yi ve
 * o satırı kaldırır"; Kugisaki M3a Ö-1).
 */
export async function removeFailed(queue: Queue, item: WardrobeItem): Promise<RemoveResult> {
  const result = await queue.removeServerItem(item.id);
  if (result !== 'removed') return result;
  const entry = queue.entryForUpload(item.clientUploadId);
  if (entry && (entry.serverItemId === null || entry.serverItemId === item.id)) {
    return queue.remove(item.clientUploadId);
  }
  return 'removed';
}
