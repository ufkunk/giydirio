// Çıkışta / hesap silmede kaybolacak yerel işler (Y-07 "sürüyorsa kaybolacağı yazar", Y-08 aynı
// cümle). Sayılar telefondaki kalıcı kuyruklardan okunur:
// - Yükleme: sunucuya henüz ulaşmamış her satır (sırada, yükleniyor, bekliyor, kopya kararı,
//   yüklenemedi). `sent` sunucuda olduğu için sayılmaz.
// - Paylaşım: henüz kabul edilmemiş olanlar (sırada, gönderiliyor, bekliyor, gönderilemedi).
//   `processing` sunucuda, `closed` zaten paylaşılamaz. Tek istisna `recheck`: son bilinen hâli
//   "başarısız"dır, sayılır.
// - İkisinde de artık gönderilemeyecek olan sayılmaz (giriş ekranıyla aynı kural, unsentNotice.ts):
//   fotoğrafı telefonda kalmamış yükleme ya da paylaşım, 24 saati dolmuş paylaşım. O anda
//   gönderilmekte olan (`uploading`, `sending`) her durumda sayılır: istek sunucuya ulaşabilir,
//   çıkış onu keser.
// - Kaydı ya da sahip etiketi okunamayan kuyruk "bekleyen yok" sayılmaz: sayısı bilinmez (`null`),
//   uyarı adetsiz yazılır. O sırada eklenen satır da adet vermez, toplam eksik olurdu.
import { shareQueue, useShareQueue, useShareReadState } from '../share/queue.ts';
import type { ShareJob, ShareQueueData } from '../share/types.ts';
import { uploadQueue, useUploadQueue, useUploadReadState } from '../upload/queue.ts';
import type { QueueData, QueueEntry, QueueReadState } from '../upload/types.ts';

/** Yükleme hâlâ gönderilebilir mi (fotoğraf telefonda)? */
function canStillUpload(entry: QueueEntry): boolean {
  return uploadQueue.hasLocalFile(entry);
}

export function pendingUploadCount(data: QueueData, sendable = canStillUpload): number {
  return data.entries.filter((entry) => {
    if (entry.state === 'uploading') return true;
    return entry.state !== 'sent' && sendable(entry);
  }).length;
}

/** Paylaşım hâlâ gönderilebilir mi (pencere açık, fotoğraf telefonda)? */
function canStillSend(job: ShareJob): boolean {
  return shareQueue.windowOpen(job) && shareQueue.hasLocalFile(job);
}

export function pendingShareCount(data: ShareQueueData, sendable = canStillSend): number {
  return data.jobs.filter((job) => {
    if (job.state === 'sending') return true;
    if (job.state === 'closed') return false;
    if (job.state === 'processing' && job.recheck !== true) return false;
    return sendable(job);
  }).length;
}

/** `null`: kuyruk okunamadı, sayı bilinmiyor. İlk okuma bitene kadar uyarı çıkmaz. */
function knownCount(state: QueueReadState, count: number): number | null {
  if (state === 'unreadable') return null;
  return state === 'ready' ? count : 0;
}

export function usePendingWork(): { uploads: number | null; shares: number | null } {
  const uploads = useUploadQueue();
  const uploadState = useUploadReadState();
  const shares = useShareQueue();
  const shareState = useShareReadState();
  return {
    uploads: knownCount(uploadState, pendingUploadCount(uploads)),
    shares: knownCount(shareState, pendingShareCount(shares)),
  };
}
