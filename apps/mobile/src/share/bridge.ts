// Paylaşım (G5) için tek giriş noktası. Köprüyü paylaşım kuyruğu (share/queue.ts) oturum açıkken
// bağlar, çıkışta kaldırır (M4b K10):
// - `start`: P-10'daki "Paylaş" (yalnız 12.1 `201`'den hemen sonra; karar 28) P-11'i açar.
// - `hasLocalPhoto`: "Bunu giydim" anında seçilen fotoğrafın yerel kopyası bu telefonda var mı
//   (sözleşme 12.1 `share` maddesi, rev. 1.6.7).
// - `localState`: bu kayda ait kuyruk satırının hâli (gönderiliyor, işleniyor, başarısız, kapandı).
// - `retry`: yarıda kalan gönderimi aynı `Idempotency-Key` ile yeniden gönderir (12.3).
// Köprü yokken (oturum yok) P-10'da "Paylaş" gösterilmez; yerel fotoğraf olmadığı için `FAILED`
// paylaşım "Bu kombin artık paylaşılamaz." olur.
import type { WearLog } from '@kombin/contract';
import { useSyncExternalStore } from 'react';

export type LocalShareState = 'sending' | 'processing' | 'failed' | 'closed';

export interface ShareBridge {
  start(wearLog: WearLog): void;
  hasLocalPhoto(wearLogId: string): boolean;
  localState(wearLogId: string): LocalShareState | null;
  retry(wearLogId: string): void;
}

let bridge: ShareBridge | null = null;
const listeners = new Set<() => void>();

export function registerShareBridge(next: ShareBridge | null): void {
  if (bridge === next) return;
  bridge = next;
  for (const listener of listeners) listener();
}

export function getShareBridge(): ShareBridge | null {
  return bridge;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useShareBridge(): ShareBridge | null {
  return useSyncExternalStore(subscribe, getShareBridge, getShareBridge);
}

/** Paylaşımın yeniden denenebileceği süre: "Bunu giydim"den 24 saat (12.3 `SHARE_WINDOW_CLOSED`). */
export const SHARE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Bir "Bunu giydim" kaydının paylaşım hâli (sözleşme 12.1 `share` maddesi; akis.md P-31, K-04):
 * - `none`: paylaşım yok veya `READY` (ek işaret yok; Giydiklerim'den yeni paylaşım başlatılmaz);
 * - `sending`: bu telefondan gönderiliyor ("Gönderiliyor");
 * - `processing`: sunucuda işleniyor ("Paylaşılıyor…");
 * - `retry`: `FAILED` (ya da `null` + kuyrukta bekleyen gönderim), pencere açık ve yerel fotoğraf
 *   telefonda ("Paylaşılamadı, tekrar dene");
 * - `closed`: pencere kapandı veya yerel fotoğraf yok ("Bu kombin artık paylaşılamaz.").
 */
export type ShareState = 'none' | 'sending' | 'processing' | 'retry' | 'closed';

export function shareStateOf(
  wearLog: Pick<WearLog, 'id' | 'share' | 'createdAt'>,
  current: ShareBridge | null,
  now: number = Date.now(),
): ShareState {
  const local = current?.localState(wearLog.id) ?? null;
  if (local === 'sending') return 'sending';
  if (local === 'processing') return 'processing';
  const share = wearLog.share;
  // Sunucudaki etkin paylaşım yerel "başarısız / kapalı" satırdan önce gelir (Kugisaki K-4: uygulama
  // gönderim sırasında kapandıysa sunucu kaydı READY olabilir).
  if (share?.status === 'PROCESSING') return 'processing';
  // READY ve bilinmeyen durum (yeni sunucu sürümü; sözleşme 1.1 ileriye uyum): işaret yok.
  if (share && share.status !== 'FAILED') return 'none';
  if (local === 'closed') return 'closed';
  const photo = current?.hasLocalPhoto(wearLog.id) ?? false;
  if (share === null && local === null) return 'none';
  const created = Date.parse(wearLog.createdAt);
  const windowOpen = Number.isFinite(created) && now - created < SHARE_WINDOW_MS;
  return windowOpen && photo ? 'retry' : 'closed';
}
