// Medya işlerinin kuyruk ayarları (sözleşme 19.2). API ve worker açılışta aynı ayarla oluşturur.
import type { Queue } from 'pg-boss';
import { JOB_EXPIRE_SEC } from './constants.ts';
import { JOBS } from './queues.ts';

/** Toplam 3 deneme (ilk + 2 yeniden deneme). */
export const MEDIA_RETRY_LIMIT = 2;

const PHOTO_QUEUE: Omit<Queue, 'name'> = {
  retryLimit: MEDIA_RETRY_LIMIT,
  retryDelay: 5,
  expireInSeconds: JOB_EXPIRE_SEC,
  retentionSeconds: 24 * 3600,
  deleteAfterSeconds: 24 * 3600,
};

export const MEDIA_QUEUE_OPTIONS = {
  [JOBS.itemProcess]: PHOTO_QUEUE,
  // K7: paylaşım fotoğrafı + parça kopyaları; deneme düzeni `item.process` ile aynı (12.3).
  [JOBS.shareProcess]: PHOTO_QUEUE,
  // 8.10: aynı parça için bekleyen veya süren iş varken yenisi eklenmez (`singletonKey`
  // `cutout:<parça kimliği>`; `exclusive`: anahtar başına tek kuyrukta/etkin iş).
  [JOBS.itemCutout]: { ...PHOTO_QUEUE, policy: 'exclusive' },
  [JOBS.mediaPurge]: {
    policy: 'short',
    retryLimit: 1,
    expireInSeconds: 300,
    retentionSeconds: 3600,
    deleteAfterSeconds: 3600,
  },
} as const satisfies Record<string, Omit<Queue, 'name'>>;
