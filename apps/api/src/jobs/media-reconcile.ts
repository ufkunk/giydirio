// `media.reconcile` (sözleşme 19.2, şema 6 "Sayaç düzeltme", mimari 6.4). Haftalık:
//   (1) Kota sayacı: `media_usage` satırı kilitlenir ve `media_files`'ın gerçek toplamına eşitlenir
//       (trigger aynı satırı kilitlediği için arada yazı kaçmaz); fark loglanır.
//   (2) Eksik dosya: işlenmiş (`processed_at` dolu) medya satırı olup dosyası olmayanlar sayılır ve
//       loglanır (anahtar loglanmaz). Satıra dokunulmaz: medya ucu zaten `404` döner; düzeltme
//       kararı insan işidir (yedekten geri dönüş vb.).
//   (3) Sahipsiz dosya: kalıcı klasörlerde (`items`, `cutouts`, `shares`, `copies`) olup
//       `media_files` satırı olmayan ve 24 saatten eski dosyalar silinir. 24 saat payı, satırı henüz
//       commit edilmemiş dosyayı korur (`cli/review-account.ts` commit'ten hemen önce taşır).
//       `share.process` commit'ten sonra taşır (K7 K-4); `item.process` ve `item.cutout` doğrudan
//       kalıcı klasöre yazar, ama medya satırları yüklemeden beri vardır. Bu işler sürerken kayıt
//       silinirse geride satırsız dosya kalabilir; onu bu adım siler.
//       Emniyet freni (K8 inceleme Ö-3): `media_files` boşken diskte dosya varsa veya sahipsiz dosya
//       diskteki dosyaların %5'ini (`ORPHAN_MAX_RATIO`) aşarsa HİÇBİR dosya silinmez, sayılarla uyarı
//       loglanır ve sahibe işletim uyarısı gider (`orphan_brake`, A34). Yanlış veritabanı / yarım
//       geri yükleme bütün medyayı silmesin.
// Diskteki toplam bayt da loglanır (veritabanı sayacıyla kıyas için; panel 4.3 kota sayacını okur).
import type { PrismaClient } from '../db.ts';
import { DAY_MS, type Clock } from '../lib/clock.ts';
import { fsErrorCode, type MediaArea, type MediaStorage } from '../media/storage.ts';
import { findAlertOwner, recordAlert } from '../ops/alerts.ts';
import { round2 } from '../ops/measure.ts';
import type { JobQueue } from './enqueue.ts';
import { JOBS } from './queues.ts';
import type { JobDefinition, JobLogger } from './registry.ts';

export interface ReconcileDeps {
  prisma: PrismaClient;
  storage: MediaStorage;
  clock: Clock;
  log: JobLogger;
  jobs: Pick<JobQueue, 'enqueueInTx'>;
}

const AREAS: readonly MediaArea[] = ['items', 'cutouts', 'shares', 'copies'];
/** Satırı olmayan dosya bu süreden eskiyse sahipsizdir. */
export const ORPHAN_MIN_AGE_MS = DAY_MS;
const BATCH = 1000;

/**
 * Sahipsiz dosya emniyet freni (K8 inceleme Ö-3, yönetici kararı): sahipsiz dosya sayısı diskteki
 * varyant dosyalarının bu oranını AŞARSA hiçbir dosya silinmez. Bu kadar çok sahipsiz dosya çöp
 * değil, büyük olasılıkla yanlış veritabanına bağlanma, yarım geri yükleme veya yanlış medya
 * klasörüdür; dosyalar elle incelenir.
 *
 * Oran değişirse uyarı e-postasının metni de değişmelidir: `email/templates.ts` `orphan_brake` "%5"
 * yazar (onaylı metin: requirements "Onaylı arayüz metinleri").
 */
export const ORPHAN_MAX_RATIO = 0.05;

export type OrphanBrake = 'MEDIA_FILES_EMPTY' | 'ORPHAN_RATIO';

/** Fren nedeni; silme serbestse `null`. Disk boşsa fren gerekmez. */
export function orphanBrakeReason(input: {
  mediaFilesEmpty: boolean;
  diskFiles: number;
  orphanFiles: number;
}): OrphanBrake | null {
  if (input.diskFiles === 0) return null;
  if (input.mediaFilesEmpty) return 'MEDIA_FILES_EMPTY';
  if (input.orphanFiles > input.diskFiles * ORPHAN_MAX_RATIO) return 'ORPHAN_RATIO';
  return null;
}

/** Frenin işletim uyarısı (19.2 "Sahipsiz dosya freni"). */
export const ORPHAN_BRAKE_ALERT = 'orphan_brake';

/**
 * Uyarının sayısı: satırı olmayan dosyaların diskteki dosyalara oranı (%). `media_files` boşken
 * hiçbir dosyanın satırı yoktur (24 saatten yeniler dahil), oran 100'dür.
 */
export function orphanPercent(input: {
  mediaFilesEmpty: boolean;
  diskFiles: number;
  orphanFiles: number;
}): number {
  if (input.diskFiles === 0) return 0;
  return input.mediaFilesEmpty ? 100 : round2((input.orphanFiles / input.diskFiles) * 100);
}

export interface ReconcileResult {
  usageDriftBytes: number;
  shareDriftBytes: number;
  missingFiles: number;
  /** Bulunan sahipsiz varyant dosyası (fren devredeyse de sayılır). */
  orphanFilesFound: number;
  orphanFilesRemoved: number;
  /** Emniyet freni devreye girdiyse nedeni (hiçbir dosya silinmez). */
  orphanBrake: OrphanBrake | null;
  diskFiles: number;
  diskBytes: number;
}

/** (1) Sayaç düzeltme: farkı (yeni - eski) döner. */
async function reconcileUsage(
  prisma: PrismaClient,
  now: Date,
): Promise<{ total: number; share: number }> {
  return prisma.$transaction(async (tx) => {
    const [old] = await tx.$queryRaw<{ total: bigint; share: bigint }[]>`
      SELECT total_bytes AS total, share_bytes AS share FROM media_usage WHERE id = 1 FOR UPDATE`;
    const [real] = await tx.$queryRaw<{ total: bigint; share: bigint }[]>`
      SELECT coalesce(sum(large_bytes + small_bytes), 0)::bigint AS total,
             coalesce(sum(large_bytes + small_bytes)
                        FILTER (WHERE kind NOT IN ('ITEM_PHOTO', 'ITEM_CUTOUT')), 0)::bigint AS share
        FROM media_files`;
    await tx.$executeRaw`
      UPDATE media_usage SET total_bytes = ${real!.total}, share_bytes = ${real!.share},
                             reconciled_at = ${now}, updated_at = ${now}
       WHERE id = 1`;
    return {
      total: Number(real!.total - (old?.total ?? 0n)),
      share: Number(real!.share - (old?.share ?? 0n)),
    };
  });
}

export async function runMediaReconcile(deps: ReconcileDeps): Promise<ReconcileResult> {
  const now = deps.clock.now();
  const drift = await reconcileUsage(deps.prisma, now);

  // Diskteki varyantlar: anahtar → boyutlar.
  const onDisk = new Map<string, { sizes: Set<string>; newest: Date }>();
  let diskBytes = 0;
  let diskFiles = 0;
  for (const area of AREAS) {
    for (const file of await deps.storage.listVariants(area)) {
      diskBytes += file.bytes;
      diskFiles++;
      const entry = onDisk.get(file.storageKey) ?? { sizes: new Set(), newest: file.mtime };
      entry.sizes.add(file.size);
      if (file.mtime > entry.newest) entry.newest = file.mtime;
      onDisk.set(file.storageKey, entry);
    }
  }

  // (2) Eksik dosyalar: satırları parça parça (anahtar sırasıyla) okur.
  let missingFiles = 0;
  let after = '';
  for (;;) {
    const rows = await deps.prisma.$queryRaw<
      { storage_key: string; large_bytes: number; small_bytes: number }[]
    >`
      SELECT storage_key, large_bytes, small_bytes FROM media_files
       WHERE processed_at IS NOT NULL AND storage_key > ${after}
       ORDER BY storage_key LIMIT ${BATCH}`;
    for (const row of rows) {
      const sizes = onDisk.get(row.storage_key)?.sizes;
      if (
        (row.large_bytes > 0 && !sizes?.has('large')) ||
        (row.small_bytes > 0 && !sizes?.has('small'))
      ) {
        missingFiles++;
      }
    }
    if (rows.length < BATCH) break;
    after = rows.at(-1)!.storage_key;
  }

  // (3) Sahipsiz dosyalar: bulunur, emniyet freni denetlenir, uyarı durumu yazılır, sonra silinir.
  const cutoff = new Date(now.getTime() - ORPHAN_MIN_AGE_MS);
  const candidates = [...onDisk.entries()].filter(([, v]) => v.newest < cutoff).map(([key]) => key);
  const orphans: string[] = [];
  let orphanFilesFound = 0;
  for (let i = 0; i < candidates.length; i += BATCH) {
    const chunk = candidates.slice(i, i + BATCH);
    const known = await deps.prisma.$queryRaw<{ storage_key: string }[]>`
      SELECT storage_key FROM media_files WHERE storage_key = ANY(${chunk})`;
    const knownSet = new Set(known.map((k) => k.storage_key));
    for (const key of chunk) {
      if (knownSet.has(key)) continue;
      orphans.push(key);
      orphanFilesFound += onDisk.get(key)!.sizes.size;
    }
  }

  const [rows] = await deps.prisma.$queryRaw<{ empty: boolean }[]>`
    SELECT NOT EXISTS (SELECT 1 FROM media_files) AS empty`;
  const mediaFilesEmpty = rows?.empty === true;
  const counts = { mediaFilesEmpty, diskFiles, orphanFiles: orphanFilesFound };
  const brake = orphanBrakeReason(counts);
  if (brake !== null) {
    deps.log.warn(
      {
        job: JOBS.mediaReconcile,
        reason: brake,
        diskFiles,
        orphanFiles: orphanFilesFound,
        maxRatio: ORPHAN_MAX_RATIO,
      },
      'Sahipsiz dosya silme durduruldu (emniyet freni); hiçbir dosya silinmedi',
    );
  }
  if (missingFiles > 0) {
    deps.log.warn(
      { job: JOBS.mediaReconcile, missingFiles },
      'Dosyası olmayan medya satırları var',
    );
  }

  const result: ReconcileResult = {
    usageDriftBytes: drift.total,
    shareDriftBytes: drift.share,
    missingFiles,
    orphanFilesFound,
    orphanFilesRemoved: 0,
    orphanBrake: brake,
    diskFiles,
    diskBytes,
  };
  const failures: Record<string, number> = {};
  try {
    // Silmeden önce (A34 K-1): uyarı durumu yazılamazsa hiçbir dosya silinmez; silme hatası da
    // uyarının yeniden kurulmasını engellemez. Fren sürdükçe uyarı yinelenmez.
    await recordAlert(
      deps,
      {
        key: ORPHAN_BRAKE_ALERT,
        value: orphanPercent(counts),
        trips: brake !== null,
        rearms: brake === null,
        urgent: false,
      },
      now,
      await findAlertOwner(deps.prisma),
    );
    if (brake === null) {
      for (const key of orphans) {
        for (const size of onDisk.get(key)!.sizes) {
          // Bir dosyanın hatası öbürlerini durdurmaz.
          try {
            const file = deps.storage.variantPath(key, size as 'large' | 'small');
            if (await deps.storage.remove(file)) result.orphanFilesRemoved++;
          } catch (err) {
            const code = fsErrorCode(err);
            failures[code] = (failures[code] ?? 0) + 1;
          }
        }
      }
    }
  } finally {
    // Sayaç (1)'de düzeltildi: iş hatayla bitse de fark loglanır (yeniden denemede 0 görünür).
    deps.log.info({ job: JOBS.mediaReconcile, ...result }, 'Medya sayacı ve dosyalar denetlendi');
  }

  // İş hatayla biter, pg-boss bir saat sonra yeniden dener. Yol içeren özgün hata atılmaz: pg-boss
  // hata mesajını iş satırında saklar.
  const failed = Object.values(failures).reduce((sum, n) => sum + n, 0);
  if (failed > 0) {
    deps.log.error(
      { job: JOBS.mediaReconcile, reason: 'orphan_remove_failed', codes: failures },
      'Sahipsiz dosyalar silinemedi',
    );
    throw new Error(`media.reconcile: ${failed} sahipsiz dosya silinemedi`);
  }
  return result;
}

export function mediaReconcileJob(deps: ReconcileDeps): JobDefinition {
  return {
    name: JOBS.mediaReconcile,
    queue: { policy: 'short', retryLimit: 1, retryDelay: 3600, expireInSeconds: 3600 },
    // Pazar 04:10 UTC (günlük temizlikten sonra).
    cron: '10 4 * * 0',
    handler: async () => {
      await runMediaReconcile(deps);
    },
  };
}
