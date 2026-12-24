// Çıkışta / hesap silmede kaybolacak yerel işler (Y-07 "sürüyorsa kaybolacağı yazar", Y-08 aynı
// cümle). Sayılar telefondaki kalıcı kuyruklardan okunur:
// - Yükleme: sunucuya henüz ulaşmamış her satır (sırada, yükleniyor, bekliyor, kopya kararı,
//   yüklenemedi). `sent` sunucuda olduğu için sayılmaz.
// - Paylaşım: henüz kabul edilmemiş olanlar (sırada, gönderiliyor, bekliyor, gönderilemedi).
//   `processing` sunucuda, `closed` zaten paylaşılamaz.
import { useShareQueue } from '../share/queue.ts';
import type { ShareQueueData } from '../share/types.ts';
import { useUploadQueue } from '../upload/queue.ts';
import type { QueueData } from '../upload/types.ts';

export function pendingUploadCount(data: QueueData): number {
  return data.entries.filter((entry) => entry.state !== 'sent').length;
}

export function pendingShareCount(data: ShareQueueData): number {
  return data.jobs.filter(
    (job) =>
      job.state === 'queued' ||
      job.state === 'sending' ||
      job.state === 'waiting' ||
      job.state === 'failed',
  ).length;
}

export function usePendingWork(): { uploads: number; shares: number } {
  const uploads = useUploadQueue();
  const shares = useShareQueue();
  return { uploads: pendingUploadCount(uploads), shares: pendingShareCount(shares) };
}
