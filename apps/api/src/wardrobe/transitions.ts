// Parçanın ve temizlemenin `FAILED`'a geçişleri, sayaç sınıflaması ve çökme freni (sözleşme 8.1
// "Başarısızlık", 8.10 "Hata sınıfları", 8.11; şema 3.3). Geçiş tek transaction'dır, sıra (1.10):
// kayıt satırı → sayaçlar (`rate_limit_counters` alfabetik, sonra `ops_daily_counters`) → en son medya
// silmesi (trigger `media_usage`'ı kilitler). `users` kilidi alınmaz. Kayıt başına ayrı transaction.
import type { PrismaClient, Tx } from '../db.ts';
import type { Clock } from '../lib/clock.ts';
import { withTx } from '../lib/tx.ts';
import { bumpOpsCounter, OPS_COUNTERS, type OpsCounterKey } from '../ops/counters.ts';
import type { RateLimiter } from '../rate-limit/limiter.ts';
import { RULES } from '../rate-limit/rules.ts';
import { SWEEP_ATTEMPT_AGE_MS } from './constants.ts';

export interface TransitionDeps {
  prisma: PrismaClient;
  clock: Clock;
  /** Sayaçlar (`upload_failed_day`, `upload_crash_day`) transaction'ın bağlantısından yazılır. */
  limiter: RateLimiter;
  /** Test kancası: toplu kapatmada her kayıttan sonra çağrılır; `false` dönerse kapatma kesilir. */
  onClosureStep?: (index: number) => boolean;
  /**
   * Test kancası (8.1 test (o)): parça geçişinde kayıt satırı kilitliyken, sayaç yazılarından hemen
   * önce beklenir. İki geçişi aynı noktada buluşturup kilit sırasını (40P01 yok) sınamak için.
   */
  beforeFailCounters?: () => Promise<void>;
}

/**
 * Parça geçişinin nedeni. `content`, `system`, `crashStart` worker'ın olağan yolu (basamak sırası);
 * `brake` deneme başı freni, `closure` toplu kapatma (fren yolu: sınıf her zaman 3);
 * `sweep` saatlik süpürme.
 */
export type ItemFailCause = 'content' | 'system' | 'crashStart' | 'brake' | 'closure' | 'sweep';

/** Sınıf (8.1 basamakları): 1 içerik, 2 çöken iş, 3 kullanıcı çökme eşiği, 4 sistem, 5 süpürme. */
export type FailClass = 1 | 2 | 3 | 4 | 5;

export interface ItemFailResult {
  ownerId: string;
  cls: FailClass;
  /** 2. sınıfta `upload_crash_day`'in yeni değeri. */
  crashCount: number | null;
}

async function crashDayCount(deps: TransitionDeps, tx: Tx, ownerId: string): Promise<number> {
  return (await deps.limiter.peek(RULES.uploadCrashDay, ownerId, tx)).count;
}

/**
 * Parçanın `FAILED`'a geçişi (şema 3.3). `workerIncrement`: geçişi yapan worker denemesinin kendi
 * artırımı (worker yolunda 1, süpürme/kapatmada 0). `k` −1'den önce hesaplanır; −1 ayrı ifadedir.
 * Geçiş olmadıysa (başka yol önce geçirdi, satır silindi) `null`, hiçbir sayaç artmaz.
 */
export async function failItemTx(
  deps: TransitionDeps,
  tx: Tx,
  itemId: string,
  cause: ItemFailCause,
  workerIncrement: 0 | 1,
): Promise<ItemFailResult | null> {
  const now = deps.clock.now();
  const sweepCutoff = new Date(now.getTime() - SWEEP_ATTEMPT_AGE_MS);
  const rows =
    cause === 'sweep'
      ? await tx.$queryRaw<{ owner_id: string; open_attempts: number }[]>`
          UPDATE wardrobe_items SET status = 'FAILED', uploader_install_hash = NULL, updated_at = ${now}
           WHERE id = ${itemId}::uuid AND status = 'PROCESSING'
             AND (attempt_started_at IS NULL OR attempt_started_at < ${sweepCutoff})
          RETURNING owner_id, open_attempts`
      : await tx.$queryRaw<{ owner_id: string; open_attempts: number }[]>`
          UPDATE wardrobe_items SET status = 'FAILED', uploader_install_hash = NULL, updated_at = ${now}
           WHERE id = ${itemId}::uuid AND status = 'PROCESSING'
          RETURNING owner_id, open_attempts`;
  const row = rows[0];
  if (!row) return null;
  const { cls, crashCount } = await classifyAndCount(
    deps,
    tx,
    cause,
    row.open_attempts - workerIncrement,
    row.owner_id,
    now,
  );
  if (workerIncrement === 1) {
    await tx.$executeRaw`
      UPDATE wardrobe_items SET open_attempts = GREATEST(open_attempts - 1, 0) WHERE id = ${itemId}::uuid`;
  }
  // En son medya (trigger: media_usage, media_deletion_queue).
  await tx.$executeRaw`DELETE FROM media_files WHERE wardrobe_item_id = ${itemId}::uuid`;
  return { ownerId: row.owner_id, cls, crashCount };
}

/**
 * Basamak sınıflaması ve sayaç yazıları (parça ve paylaşım ortak; 8.1 "Başarısızlık", 12.3 worker).
 * `k` −1'den önce hesaplanmış değerdir. Sıra: `rate_limit_counters` alfabetik
 * (`upload_crash_day` → `upload_failed_day`), sonra `ops_daily_counters`.
 */
async function classifyAndCount(
  deps: TransitionDeps,
  tx: Tx,
  cause: ItemFailCause,
  k: number,
  ownerId: string,
  now: Date,
): Promise<{ cls: FailClass; crashCount: number | null }> {
  let cls: FailClass;
  if (cause === 'brake' || cause === 'closure') cls = 3;
  else if (cause === 'content') cls = 1;
  else if (k >= 2) cls = 2;
  else if (k >= 1 && (await crashDayCount(deps, tx, ownerId)) >= 2) cls = 3;
  else if (cause === 'system') cls = 4;
  else cls = 5;

  if (deps.beforeFailCounters) await deps.beforeFailCounters();
  let crashCount: number | null = null;
  if (cls === 2) {
    crashCount = (await deps.limiter.hit(RULES.uploadCrashDay, ownerId, tx)).count;
  }
  if (cls === 1 || cls === 2 || cls === 3) {
    await deps.limiter.hit(RULES.uploadFailedDay, ownerId, tx);
  }
  const ops: Partial<Record<FailClass, OpsCounterKey>> = {
    2: OPS_COUNTERS.uploadFailedCrash,
    3: OPS_COUNTERS.uploadFailedCrashUser,
    4: OPS_COUNTERS.uploadFailedSystem,
    5: OPS_COUNTERS.uploadFailedSweep,
  };
  const opsKey = ops[cls];
  if (opsKey) await bumpOpsCounter(tx, opsKey, now);
  return { cls, crashCount };
}

// ---------- Paylaşım (K7; sözleşme 12.3 worker, şema 3.5) ----------

/**
 * Paylaşımın `FAILED`'a geçişi: parça geçişiyle birebir aynı sınıflama ve sıra (kayıt satırı →
 * sayaçlar → kopya satırları → en son medya). Kopya satırlarının medyası cascade ile gider; paylaşım
 * fotoğrafı ayrıca silinir. Satır dosyasız 7 gün durur (K8 günlük temizlik).
 */
export async function failShareTx(
  deps: TransitionDeps,
  tx: Tx,
  shareId: string,
  cause: ItemFailCause,
  workerIncrement: 0 | 1,
): Promise<ItemFailResult | null> {
  const now = deps.clock.now();
  const sweepCutoff = new Date(now.getTime() - SWEEP_ATTEMPT_AGE_MS);
  const rows =
    cause === 'sweep'
      ? await tx.$queryRaw<{ author_id: string; open_attempts: number }[]>`
          UPDATE shares SET status = 'FAILED', updated_at = ${now}
           WHERE id = ${shareId}::uuid AND status = 'PROCESSING'
             AND (attempt_started_at IS NULL OR attempt_started_at < ${sweepCutoff})
          RETURNING author_id, open_attempts`
      : await tx.$queryRaw<{ author_id: string; open_attempts: number }[]>`
          UPDATE shares SET status = 'FAILED', updated_at = ${now}
           WHERE id = ${shareId}::uuid AND status = 'PROCESSING'
          RETURNING author_id, open_attempts`;
  const row = rows[0];
  if (!row) return null;
  const { cls, crashCount } = await classifyAndCount(
    deps,
    tx,
    cause,
    row.open_attempts - workerIncrement,
    row.author_id,
    now,
  );
  if (workerIncrement === 1) {
    await tx.$executeRaw`
      UPDATE shares SET open_attempts = GREATEST(open_attempts - 1, 0) WHERE id = ${shareId}::uuid`;
  }
  // Kopya satırları (medyaları cascade), sonra paylaşım fotoğrafı; medya yazıları en sonda.
  await tx.$executeRaw`DELETE FROM share_item_copies WHERE share_id = ${shareId}::uuid`;
  await tx.$executeRaw`DELETE FROM media_files WHERE share_id = ${shareId}::uuid`;
  return { ownerId: row.author_id, cls, crashCount };
}

export async function failShare(
  deps: TransitionDeps,
  shareId: string,
  cause: ItemFailCause,
  workerIncrement: 0 | 1,
): Promise<ItemFailResult | null> {
  const result = await withTx(deps.prisma, (tx) =>
    failShareTx(deps, tx, shareId, cause, workerIncrement),
  );
  if (result?.cls === 2 && (result.crashCount ?? 0) >= 2) {
    await crashClosure(deps, result.ownerId);
  }
  return result;
}

/** Kendi transaction'ında geçiş; 2. sınıf freni tutturduysa commit'ten sonra toplu kapatma. */
export async function failItem(
  deps: TransitionDeps,
  itemId: string,
  cause: ItemFailCause,
  workerIncrement: 0 | 1,
): Promise<ItemFailResult | null> {
  const result = await withTx(deps.prisma, (tx) =>
    failItemTx(deps, tx, itemId, cause, workerIncrement),
  );
  if (result?.cls === 2 && (result.crashCount ?? 0) >= 2) {
    await crashClosure(deps, result.ownerId);
  }
  return result;
}

// ---------- Temizleme (rev. 1.8) ----------

/**
 * Temizleme geçişinin nedeni. İstek yolları: `device` (8.11), `rejected` (kabulde gövde reddi),
 * `quota`, `timeout`. Worker: `content`, `system`, `crashStart`, `brake`, `closure`.
 * `sweepCrash`: süpürme (a) yolu, yalnız `k` ≥ 2'de ve her zaman 2. sınıf.
 */
export type CleanupFailCause =
  | 'device'
  | 'rejected'
  | 'quota'
  | 'timeout'
  | 'content'
  | 'system'
  | 'crashStart'
  | 'brake'
  | 'closure'
  | 'sweepCrash';

export interface CleanupFailResult {
  ownerId: string;
  key: OpsCounterKey;
  crashCount: number | null;
}

export interface CleanupFailOptions {
  workerIncrement?: 0 | 1;
  /** Süpürme (a): son deneme bu andan eski olmalı (seçimle geçiş arasındaki yarış). */
  attemptStartedBefore?: Date;
  /** Süpürme (b) zaman aşımı: etkin deneme yok (hiç başlamamış veya bu andan eski). */
  noAttemptSince?: Date;
}

/** Temizlemenin `FAILED`'a geçişi (şema 3.3 "Temizlemenin `FAILED`'a geçişi"). */
export async function failCleanupTx(
  deps: TransitionDeps,
  tx: Tx,
  itemId: string,
  cause: CleanupFailCause,
  options: CleanupFailOptions = {},
): Promise<CleanupFailResult | null> {
  const now = deps.clock.now();
  const workerIncrement = options.workerIncrement ?? 0;
  const before = options.attemptStartedBefore ?? null;
  const idleSince = options.noAttemptSince ?? null;
  const rows = await tx.$queryRaw<{ owner_id: string; cutout_open_attempts: number }[]>`
    UPDATE wardrobe_items SET cleanup_status = 'FAILED', uploader_install_hash = NULL, updated_at = ${now}
     WHERE id = ${itemId}::uuid AND cleanup_status = 'PENDING'
       AND (${before}::timestamptz IS NULL OR cutout_attempt_started_at < ${before}::timestamptz)
       AND (${idleSince}::timestamptz IS NULL OR cutout_attempt_started_at IS NULL
            OR cutout_attempt_started_at < ${idleSince}::timestamptz)
    RETURNING owner_id, cutout_open_attempts`;
  const row = rows[0];
  if (!row) return null;
  const k = row.cutout_open_attempts - workerIncrement;
  let key: OpsCounterKey;
  let crash = false;
  switch (cause) {
    case 'device':
      key = OPS_COUNTERS.cleanupFailedDevice;
      break;
    case 'rejected':
    case 'content':
      key = OPS_COUNTERS.cleanupFailedRejected;
      break;
    case 'quota':
      key = OPS_COUNTERS.cleanupFailedQuota;
      break;
    case 'timeout':
      key = OPS_COUNTERS.cleanupFailedTimeout;
      break;
    case 'brake':
    case 'closure':
      key = OPS_COUNTERS.cleanupFailedCrashUser;
      break;
    case 'sweepCrash':
      key = OPS_COUNTERS.cleanupFailedCrash;
      crash = true;
      break;
    default:
      // crashStart, system: basamak sırası.
      if (k >= 2) {
        key = OPS_COUNTERS.cleanupFailedCrash;
        crash = true;
      } else if (k >= 1 && (await crashDayCount(deps, tx, row.owner_id)) >= 2) {
        key = OPS_COUNTERS.cleanupFailedCrashUser;
      } else {
        key = OPS_COUNTERS.cleanupFailedSystem;
      }
  }
  const crashCount = crash
    ? (await deps.limiter.hit(RULES.uploadCrashDay, row.owner_id, tx)).count
    : null;
  await bumpOpsCounter(tx, key, now);
  if (workerIncrement === 1) {
    await tx.$executeRaw`
      UPDATE wardrobe_items SET cutout_open_attempts = GREATEST(cutout_open_attempts - 1, 0)
       WHERE id = ${itemId}::uuid`;
  }
  await tx.$executeRaw`DELETE FROM media_files WHERE cutout_item_id = ${itemId}::uuid`;
  return { ownerId: row.owner_id, key, crashCount };
}

export async function failCleanup(
  deps: TransitionDeps,
  itemId: string,
  cause: CleanupFailCause,
  options: CleanupFailOptions = {},
): Promise<CleanupFailResult | null> {
  const result = await withTx(deps.prisma, (tx) => failCleanupTx(deps, tx, itemId, cause, options));
  if (result && result.crashCount !== null && result.crashCount >= 2) {
    await crashClosure(deps, result.ownerId);
  }
  return result;
}

/** Toplu kapatmanın bir çalışmada kapattığı en çok kayıt (8.1 "Toplu kapatma"). */
export const CLOSURE_MAX = 20;

/**
 * Kullanıcı çökme eşiği kapatması (8.1 "Toplu kapatma", 8.10, şema A-22): `open_attempts` ≥ 1 olan
 * `PROCESSING` parçalar ve paylaşımlar ile işlenmemiş **bütün** kesik görüntüler (hiç denenmemiş
 * olsa da; requirements karar 44, "Fren iki yönlüdür"), en çok 20 kayıt, her biri kendi
 * transaction'ında 3. sınıfla. Sınırı aşan veya kapatma yarıda kaldığı için kalan kayıt deneme başı
 * freninde kapanır. Kapatma yeni kapatma başlatmaz.
 */
export async function crashClosure(deps: TransitionDeps, ownerId: string): Promise<number> {
  // Toplam en çok 20 kayıt: önce parçalar, sonra paylaşımlar, en son kesik görüntüler.
  const targets = await deps.prisma.$queryRaw<{ id: string; kind: 'item' | 'share' | 'cutout' }[]>`
    SELECT id, kind FROM (
      SELECT wi.id, 'item'::text AS kind FROM wardrobe_items wi
       WHERE wi.owner_id = ${ownerId}::uuid AND wi.status = 'PROCESSING' AND wi.open_attempts >= 1
      UNION ALL
      SELECT s.id, 'share'::text AS kind FROM shares s
       WHERE s.author_id = ${ownerId}::uuid AND s.status = 'PROCESSING' AND s.open_attempts >= 1
      UNION ALL
      SELECT m.cutout_item_id AS id, 'cutout'::text AS kind FROM media_files m
        JOIN wardrobe_items wi ON wi.id = m.cutout_item_id
       WHERE m.owner_id = ${ownerId}::uuid AND m.kind = 'ITEM_CUTOUT' AND m.processed_at IS NULL
         AND wi.cleanup_status = 'PENDING'
    ) t
    ORDER BY CASE kind WHEN 'item' THEN 0 WHEN 'share' THEN 1 ELSE 2 END, id
    LIMIT ${CLOSURE_MAX}::int`;
  let closed = 0;
  let index = 0;
  for (const { id, kind } of targets) {
    const done =
      kind === 'item'
        ? await withTx(deps.prisma, (tx) => failItemTx(deps, tx, id, 'closure', 0))
        : kind === 'share'
          ? await withTx(deps.prisma, (tx) => failShareTx(deps, tx, id, 'closure', 0))
          : await withTx(deps.prisma, (tx) => failCleanupTx(deps, tx, id, 'closure'));
    if (done) closed++;
    if (deps.onClosureStep && !deps.onClosureStep(index++)) return closed;
  }
  return closed;
}
