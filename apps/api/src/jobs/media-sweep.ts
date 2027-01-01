// `cleanup.hourly` (3) ve (4) (sözleşme 19.2; 8.1 "Süpürme ve etkin iş", 8.10 "Saatlik süpürme").
// Kayıt başına ayrı transaction; geçişler transitions.ts'tedir (sıra kayıt → sayaçlar → medya).
// Paylaşımların süpürmesi K7'de eklendi (`sweepProcessingShares`).
import { withTx } from '../lib/tx.ts';
import type { MediaStorage } from '../media/storage.ts';
import {
  CUTOUT_STALE_ATTEMPT_MS,
  CLEANUP_TIMEOUT_MS,
  SCRATCH_MAX_AGE_MS,
  STALE_PROCESSING_MS,
  SWEEP_ATTEMPT_AGE_MS,
} from '../wardrobe/constants.ts';
import { failCleanup, failItem, failShare, type TransitionDeps } from '../wardrobe/transitions.ts';
import type { JobQueue } from './enqueue.ts';
import { JOBS } from './queues.ts';
import type { OnRecordError } from './registry.ts';

export interface MediaSweepDeps extends TransitionDeps {
  storage: MediaStorage;
  jobs: JobQueue;
}

/**
 * Kayıt başına yalıtım (Kugisaki K5 K-1): bir kaydın hatası (kilit zaman aşımı, `40P01`, disk) yalnız
 * o kaydı geri alır, öbürleri süpürülür; kayıt sonraki saatte yeniden adaydır. Hata sayısı döner,
 * `cleanup.hourly` adımı başarısız sayar (iş sonunda hata atılır) ve `onError`'a gelen hatanın türünü
 * loglar. Kimlik loglanmaz.
 */
async function eachRecord<T>(
  rows: readonly T[],
  onError: OnRecordError | undefined,
  fn: (row: T) => Promise<void>,
): Promise<number> {
  let errors = 0;
  for (const row of rows) {
    try {
      await fn(row);
    } catch (err) {
      errors++;
      onError?.(err);
    }
  }
  return errors;
}

/**
 * (3) 1 saattir `PROCESSING` kalan parçalar → `FAILED` (sınıf 8.1 basamaklarıyla, `k` = `open_attempts`).
 * Son denemesi 6 dakikadan yeni olan kayıt atlanır (etkin iş olabilir); koşul geçiş yazısında da var.
 */
export async function sweepProcessingItems(
  deps: TransitionDeps,
  now: Date,
  onError?: OnRecordError,
): Promise<{ items: number; errors: number }> {
  const createdBefore = new Date(now.getTime() - STALE_PROCESSING_MS);
  const attemptBefore = new Date(now.getTime() - SWEEP_ATTEMPT_AGE_MS);
  const candidates = await deps.prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM wardrobe_items
     WHERE status = 'PROCESSING' AND created_at < ${createdBefore}
       AND (attempt_started_at IS NULL OR attempt_started_at < ${attemptBefore})
     ORDER BY id`;
  let items = 0;
  const errors = await eachRecord(candidates, onError, async ({ id }) => {
    if (await failItem(deps, id, 'sweep', 0)) items++;
  });
  return { items, errors };
}

/** (3) Aynı kural paylaşımlar için (12.3 worker "süpürme dahil"; K7). */
export async function sweepProcessingShares(
  deps: TransitionDeps,
  now: Date,
  onError?: OnRecordError,
): Promise<{ shares: number; errors: number }> {
  const createdBefore = new Date(now.getTime() - STALE_PROCESSING_MS);
  const attemptBefore = new Date(now.getTime() - SWEEP_ATTEMPT_AGE_MS);
  const candidates = await deps.prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM shares
     WHERE status = 'PROCESSING' AND created_at < ${createdBefore}
       AND (attempt_started_at IS NULL OR attempt_started_at < ${attemptBefore})
     ORDER BY id`;
  let shares = 0;
  const errors = await eachRecord(candidates, onError, async ({ id }) => {
    if (await failShare(deps, id, 'sweep', 0)) shares++;
  });
  return { shares, errors };
}

/** `item.cutout`'u parça başına ayrı kısa transaction'da yeniden kuyruğa alır (durum yazısı yok). */
async function requeueCutout(deps: MediaSweepDeps, itemId: string): Promise<void> {
  await withTx(deps.prisma, (tx) =>
    deps.jobs.enqueueInTx(tx, JOBS.itemCutout, { itemId }, { singletonKey: `cutout:${itemId}` }),
  );
}

/**
 * (4a) Son denemesi 1 saatten eski, hâlâ işlenmemiş kesik görüntü: `k` ≥ 2 → temizleme `FAILED`
 * (çöken iş), değilse iş bir kez yeniden kuyruğa.
 * (4a') Hiç başlamamış (`cutout_attempt_started_at IS NULL`) ve 1 saatten önce kabul edilmiş kesik
 * görüntü (K5 inceleme Ö-1): durum **değişmez** (sözleşme 8.10 (q): `PENDING`, satır durur, sayaç
 * yok); yalnız iş aynı `singletonKey` ile yeniden gönderilir. Kuyrukta bekleyen iş varsa `exclusive`
 * kuyruk yenisini eklemez; iş kaybolduysa (pg-boss saklama süresi, elle silme) böylece yeniden
 * başlar ve parça 7 gün boyunca 20'lik sınırı tutmaz. Yine başlamazsa (4b) 7 günde kapatır.
 */
export async function sweepStaleCutouts(
  deps: MediaSweepDeps,
  now: Date,
  onError?: OnRecordError,
): Promise<{ failed: number; requeued: number; errors: number }> {
  const before = new Date(now.getTime() - CUTOUT_STALE_ATTEMPT_MS);
  const candidates = await deps.prisma.$queryRaw<{ id: string; k: number; started: boolean }[]>`
    SELECT wi.id, wi.cutout_open_attempts::int AS k,
           wi.cutout_attempt_started_at IS NOT NULL AS started
      FROM wardrobe_items wi
      JOIN media_files m ON m.cutout_item_id = wi.id AND m.processed_at IS NULL
     WHERE wi.cleanup_status = 'PENDING'
       AND (wi.cutout_attempt_started_at < ${before}
            OR (wi.cutout_attempt_started_at IS NULL AND m.created_at < ${before}))
     ORDER BY wi.id`;
  let failed = 0;
  let requeued = 0;
  const errors = await eachRecord(candidates, onError, async ({ id, k, started }) => {
    if (started && k >= 2) {
      if (await failCleanup(deps, id, 'sweepCrash', { attemptStartedBefore: before })) failed++;
    } else {
      await requeueCutout(deps, id);
      requeued++;
    }
  });
  return { failed, requeued, errors };
}

/**
 * (4b) `ready_at`'ten 7 gün sonra hâlâ `PENDING`: kesik görüntü yoksa ya da işlenmemiş ve etkin
 * denemesi yoksa → `FAILED` (`cleanup_failed_timeout`). Parçanın `status`'u değişmez.
 */
export async function sweepCleanupTimeouts(
  deps: TransitionDeps,
  now: Date,
  onError?: OnRecordError,
): Promise<{ timedOut: number; errors: number }> {
  const readyBefore = new Date(now.getTime() - CLEANUP_TIMEOUT_MS);
  const idleSince = new Date(now.getTime() - SWEEP_ATTEMPT_AGE_MS);
  const candidates = await deps.prisma.$queryRaw<{ id: string }[]>`
    SELECT wi.id FROM wardrobe_items wi
     WHERE wi.cleanup_status = 'PENDING' AND wi.ready_at < ${readyBefore}
       AND (wi.cutout_attempt_started_at IS NULL OR wi.cutout_attempt_started_at < ${idleSince})
     ORDER BY wi.id`;
  let timedOut = 0;
  const errors = await eachRecord(candidates, onError, async ({ id }) => {
    if (await failCleanup(deps, id, 'timeout', { noAttemptSince: idleSince })) timedOut++;
  });
  return { timedOut, errors };
}

/** (3) `uploads/` ve `tmp/` altında 1 saatten eski dosyalar (hâlâ bir satıra bağlı yüklemeler hariç). */
export async function sweepScratchFiles(
  deps: MediaSweepDeps,
  now: Date,
): Promise<{ files: number; failures: Record<string, number> }> {
  const rows = await deps.prisma.$queryRaw<{ upload_key: string }[]>`
    SELECT upload_key FROM media_files WHERE upload_key IS NOT NULL`;
  const keep = new Set(rows.map((row) => row.upload_key));
  const { removed, failures } = await deps.storage.sweepScratch(
    new Date(now.getTime() - SCRATCH_MAX_AGE_MS),
    keep,
  );
  return { files: removed, failures };
}
