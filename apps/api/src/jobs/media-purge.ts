// `media.purge` (sözleşme 19.2, mimari 6.4 A-12): `media_deletion_queue` giden kutusundaki dosyaları
// diskten siler. Satırı `media_files` silme trigger'ı ekler. Worker dakikada bir tarar: silinen medya
// dosyası en geç ~1 dakikada diskten gider. Trigger'ın `pg_notify` bildirimi dinlenmez.
//
// Sıra (A31, Kugisaki Ö-1): satır okunur, dosya silinir, satır en son silinir. Worker arada ölürse
// satır kuyrukta kalır ve sonraki tarama yineler. Satır kilidi ve
// transaction yoktur: üst üste binen iki tarama aynı satırı işlerse en kötü sonuç fazladan bir
// `attempts` artışıdır. Medya anahtarı 128 bit rastgeledir ve yeniden kullanılmaz (`MediaStorage`),
// yinelenen silme bu yüzden başka bir kaydın dosyasına denk gelmez.
//
// Yanlış medya klasörü (A33): hiçbir dosyası bulunamayan satır, ancak klasörün bu veritabanına ait
// olduğu görülürse düşer (`mediaDirMatches`); yoksa silinemeyen satır gibi bekler. Aksi halde boş
// klasörle açılan worker kuyruğu boşaltır, gerçek dosyalar asıl klasörde kalırdı.
import type { PrismaClient } from '../db.ts';
import { HOUR_MS, type Clock } from '../lib/clock.ts';
import { fsErrorCode, type MediaStorage } from '../media/storage.ts';
import { MEDIA_QUEUE_OPTIONS } from './media-queues.ts';
import { JOBS } from './queues.ts';
import type { JobDefinition, JobLogger } from './registry.ts';

export interface PurgeDeps {
  prisma: PrismaClient;
  storage: MediaStorage;
  log: JobLogger;
}

/** Bu kadar denemede silinemeyen satır dakikalık taramadan çıkar, yalnız seyrek taramada denenir. */
export const PURGE_FAST_ATTEMPTS = 5;
/** Seyrek taramanın aralığı. */
export const PURGE_SLOW_INTERVAL_MS = HOUR_MS;
/** `attempts` sütunu `smallint`: sayaç burada durur, satır denenmeye devam eder. */
const ATTEMPTS_CAP = 32_767;
const BATCH = 200;
/** Klasör denetiminde bakılan en eski işlenmiş medya satırı sayısı. */
const DIR_CHECK_SAMPLE = 20;

/**
 * Medya klasörü bu veritabanının mı: en eski işlenmiş medya satırlarının çoğunun dosyası diskte olmalı.
 * En eskilere bakılır, çünkü yanlış klasörde de yeni işlenen dosyalar birikir. Satır yoksa kanıt da
 * yoktur (`false`).
 */
async function mediaDirMatches({ prisma, storage }: PurgeDeps): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ storage_key: string }[]>`
    SELECT storage_key FROM media_files
     WHERE processed_at IS NOT NULL ORDER BY processed_at, id LIMIT ${DIR_CHECK_SAMPLE}`;
  let present = 0;
  // Küçük boyut her medya türünde vardır (parça kopyasının büyük boyutu yoktur).
  for (const row of rows) {
    if (await storage.exists(storage.variantPath(row.storage_key, 'small'))) present++;
  }
  return present * 2 > rows.length;
}

/**
 * Giden kutusunu bir kez baştan sona tarar; kaldırılan satır sayısını döner. Silinemeyen dosya öbürlerini
 * durdurmaz: satırı `attempts + 1` ile kalır. `includeSlow`: denemesi dolmuş satırlar da denenir.
 */
export async function purgeDeletedMedia(
  deps: PurgeDeps,
  { includeSlow = false }: { includeSlow?: boolean } = {},
): Promise<number> {
  let purged = 0;
  let after = 0n;
  let unverified = 0;
  let dirMatches: boolean | null = null; // tarama başına en çok bir kez, yalnız gerekince bakılır
  for (;;) {
    const rows = await deps.prisma.$queryRaw<
      { id: bigint; storage_key: string; upload_key: string | null }[]
    >`
      SELECT id, storage_key, upload_key FROM media_deletion_queue
       WHERE id > ${after} AND (${includeSlow}::boolean OR attempts < ${PURGE_FAST_ATTEMPTS})
       ORDER BY id LIMIT ${BATCH}`;
    const done: bigint[] = [];
    const failed: bigint[] = [];
    for (const row of rows) {
      let removed: boolean;
      try {
        removed = await deps.storage.purge(row.storage_key, row.upload_key);
      } catch (err) {
        failed.push(row.id);
        // Anahtar loglanmaz.
        deps.log.warn({ job: JOBS.mediaPurge, code: fsErrorCode(err) }, 'Medya dosyası silinemedi');
        continue;
      }
      if (removed || (dirMatches ??= await mediaDirMatches(deps))) {
        done.push(row.id);
      } else {
        failed.push(row.id);
        unverified++;
      }
    }
    if (failed.length > 0) {
      await deps.prisma.$executeRaw`
        UPDATE media_deletion_queue SET attempts = LEAST(attempts::int + 1, ${ATTEMPTS_CAP}::int)
         WHERE id = ANY(${failed}::bigint[])`;
    }
    if (done.length > 0) {
      purged += await deps.prisma.$executeRaw`
        DELETE FROM media_deletion_queue WHERE id = ANY(${done}::bigint[])`;
    }
    if (rows.length < BATCH) break;
    after = rows.at(-1)!.id;
  }
  if (unverified > 0) {
    deps.log.warn(
      { job: JOBS.mediaPurge, reason: 'media_dir_unverified', rows: unverified },
      'Silinecek dosyalar bulunamadı ve medya klasörü doğrulanamadı; satırlar kuyrukta kaldı',
    );
  }
  return purged;
}

export function mediaPurgeJob(deps: PurgeDeps & { clock: Clock }): JobDefinition {
  // Bellekte tutulur: worker açılışındaki ilk tarama denemesi dolmuş satırları da dener (izin veya disk
  // sorunu çoğu zaman yeniden başlatmayla giderilir), sonra saatte bir.
  let lastSlow: number | null = null;
  return {
    name: JOBS.mediaPurge,
    queue: { ...MEDIA_QUEUE_OPTIONS[JOBS.mediaPurge] },
    cron: '* * * * *',
    handler: async () => {
      const now = deps.clock.now().getTime();
      const includeSlow = lastSlow === null || now - lastSlow >= PURGE_SLOW_INTERVAL_MS;
      const purged = await purgeDeletedMedia(deps, { includeSlow });
      // Yarıda kesilen seyrek tarama yapılmış sayılmaz; sonraki dakikada yinelenir.
      if (includeSlow) lastSlow = now;
      if (purged > 0) deps.log.info({ purged }, 'Silinen medya dosyaları kaldırıldı');
    },
  };
}
