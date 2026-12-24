// `media.purge` (sözleşme 19.2, mimari 6.4 A-12): `media_deletion_queue` giden kutusundaki dosyaları
// diskten siler. Trigger her `media_files` silmesinde satır ekler ve `pg_notify('kombin_media_deleted')`
// gönderir. Worker dakikada bir tarar: silinen medya dosyası en geç ~1 dakikada diskten gider.
// Bildirimi dinleme (LISTEN) henüz yok (sözleşme rev. 1.12.1 #1, sonraya kalan).
import type { PrismaClient } from '../db.ts';
import type { MediaStorage } from '../media/storage.ts';
import { MEDIA_QUEUE_OPTIONS } from './media-queues.ts';
import { JOBS } from './queues.ts';
import type { JobDefinition, JobLogger } from './registry.ts';

export interface PurgeDeps {
  prisma: PrismaClient;
  storage: MediaStorage;
  log: JobLogger;
}

/** Bir satır bu kadar denemede silinemezse bırakılır (haftalık sahipsiz dosya süpürmesi alır). */
const MAX_ATTEMPTS = 5;
const BATCH = 200;

/** Giden kutusunu boşaltır; silinen satır sayısını döner. Aynı anda iki çağrı satırları paylaşmaz. */
export async function purgeDeletedMedia(deps: PurgeDeps): Promise<number> {
  let purged = 0;
  for (;;) {
    const rows = await deps.prisma.$queryRaw<
      { id: bigint; storage_key: string; upload_key: string | null; attempts: number }[]
    >`
      DELETE FROM media_deletion_queue
       WHERE id IN (SELECT id FROM media_deletion_queue WHERE attempts < ${MAX_ATTEMPTS}
                     ORDER BY id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
      RETURNING id, storage_key, upload_key, attempts`;
    if (rows.length === 0) return purged;
    for (const row of rows) {
      try {
        await deps.storage.purge(row.storage_key, row.upload_key);
        purged++;
      } catch {
        // Dosya silinemedi: satır deneme sayısı artırılarak geri konur (anahtar loglanmaz).
        await deps.prisma.$executeRaw`
          INSERT INTO media_deletion_queue (storage_key, upload_key, attempts)
          VALUES (${row.storage_key}, ${row.upload_key}, ${row.attempts + 1})`;
        deps.log.warn({ job: JOBS.mediaPurge }, 'Medya dosyası silinemedi');
      }
    }
    if (rows.length < BATCH) return purged;
  }
}

export function mediaPurgeJob(deps: PurgeDeps): JobDefinition {
  return {
    name: JOBS.mediaPurge,
    queue: { ...MEDIA_QUEUE_OPTIONS[JOBS.mediaPurge] },
    cron: '* * * * *',
    handler: async () => {
      const purged = await purgeDeletedMedia(deps);
      if (purged > 0) deps.log.info({ purged }, 'Silinen medya dosyaları kaldırıldı');
    },
  };
}
