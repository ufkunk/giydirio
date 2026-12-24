// `item.process` ve `item.cutout` (sözleşme 8.1, 8.10, 19.2; şema 3.3). Deneme düzeni:
//   (i)  kilitsiz ön okuma; `PROCESSING`/`PENDING` değilse iş biter. Sayaç ≥ 1 ise kullanıcının
//        `upload_crash_day`'i okunur; ≥ 2 ise deneme başı freni (artırım + işlenmeden `FAILED`, 3. sınıf).
//   (ii) sayaç 0 → paylaşımlı, ≥ 1 → özel kilit (SharpGate).
//   (iii) kilit alındıktan sonra ayrı commit'le sayaç +1 ve deneme zamanı; dönen değer ≥ 3 → işlenmeden
//        `FAILED` (çöken iş). Sonra işleme (60 sn), sonuç transaction'ı (sayaç −1 aynı yazıda).
// İçerik hatası yeniden denenmez; sistem hatası toplam 3 deneme (son denemede `FAILED`, 4. sınıf).
// Deneme son tarihi (270 sn) aşılırsa hiçbir şey yazılmaz (kontrolsüz biten deneme sayılır) ve iş
// hata ile biter: pg-boss yeniden dener (deneme başı artırımı sayılı kalır, `k` hesabına girer).
import { writeFile } from 'node:fs/promises';
import type { Job } from 'pg-boss';
import sharp from 'sharp';
import { ATTEMPT_DEADLINE_SEC } from './constants.ts';
import type { ItemJob, ShareJob } from './enqueue.ts';
import { MEDIA_QUEUE_OPTIONS, MEDIA_RETRY_LIMIT } from './media-queues.ts';
import { JOBS } from './queues.ts';
import type { JobDefinition, JobLogger } from './registry.ts';
import type { SharpGate } from './sharp-gate.ts';
import { withTx } from '../lib/tx.ts';
import {
  ContentError,
  PROCESSING_TIMEOUT_MS,
  processCutout,
  processItemPhoto,
  processSharePhoto,
  readInput,
  withTimeout,
  type ProcessedCutout,
  type ProcessedPhoto,
  type ProcessedVariants,
} from '../media/image.ts';
import type { MediaStorage } from '../media/storage.ts';
import { bumpOpsCounter, OPS_COUNTERS } from '../ops/counters.ts';
import { RULES } from '../rate-limit/rules.ts';
import { fanOutNewShare } from '../social/notifications.ts';
import { failCleanup, failItem, failShare, type TransitionDeps } from '../wardrobe/transitions.ts';

export interface MediaJobDeps extends TransitionDeps {
  storage: MediaStorage;
  gate: SharpGate;
  log: JobLogger;
  /** Test kancaları: işleme fonksiyonu yerine geçer (çökme, sayım, bekletme). */
  processPhoto?: (input: Buffer) => Promise<ProcessedPhoto>;
  processCutout?: (input: Buffer) => Promise<ProcessedCutout>;
  processSharePhoto?: (input: Buffer) => Promise<ProcessedVariants>;
  /** Test: deneme son tarihi (ms). */
  deadlineMs?: number;
  /** Test: işleme zaman aşımı (ms). */
  timeoutMs?: number;
}

/** Deneme son tarihi geçti: hiçbir şey yazılmadan biter. */
export class DeadlineExceeded extends Error {
  constructor() {
    super('deadline');
    this.name = 'DeadlineExceeded';
  }
}

class Deadline {
  private readonly started = Date.now();
  constructor(private readonly ms: number) {}
  get expired(): boolean {
    return Date.now() - this.started > this.ms;
  }
  get remainingMs(): number {
    return this.ms - (Date.now() - this.started);
  }
  check(): void {
    if (this.expired) throw new DeadlineExceeded();
  }
}

/**
 * Kilit beklerken pg-boss süresi doldu sayılır (K5 inceleme K-2). Deneme son tarihi işin başından
 * (kilit beklemeden önce) sayılır; kilit alındığında kalan süre bir işleme + yazılara yetmiyorsa
 * deneme **başlatılmaz** (sayaç artmaz, dosyaya dokunulmaz) ve iş hata ile biter: pg-boss yeniden
 * dener. Böylece kilit beklemesi denemeyi pg-boss süresinin dışına taşıyıp kontrolsüz bitmiş deneme
 * gibi saydırmaz. Denemeler tükenirse kayıt saatlik süpürmede sayaçsız (sweep) kapanır.
 */
export class LockWaitExceeded extends Error {
  constructor() {
    super('lock_wait');
    this.name = 'LockWaitExceeded';
  }
}

/** Kilit alındıktan sonra denemeye başlamak için gereken en az süre: işleme + yazılar için pay. */
const ATTEMPT_MIN_REMAINING_MS = PROCESSING_TIMEOUT_MS + 30_000;

/** İşleme sözü sonuçlanmadan kilit bırakılmaz (K-1): zaman aşımında libvips kendi zaman aşımıyla durur. */
async function settled(work: Promise<unknown> | null): Promise<void> {
  if (work)
    await work.then(
      () => undefined,
      () => undefined,
    );
}

/** Sınıflanmış sistem hatası (yeniden denenir). Mesaj değer içermez. */
export class SystemError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'SystemError';
  }
}

type JobLike = Pick<Job<ItemJob>, 'data' | 'retryCount'>;

async function crashDay(deps: MediaJobDeps, ownerId: string): Promise<number> {
  return (await deps.limiter.peek(RULES.uploadCrashDay, ownerId)).count;
}

// ---------- item.process ----------

export async function handleItemProcess(deps: MediaJobDeps, job: JobLike): Promise<void> {
  const itemId = job.data.itemId;
  const [pre] = await deps.prisma.$queryRaw<
    { owner_id: string; open_attempts: number; status: string }[]
  >`SELECT owner_id, open_attempts, status FROM wardrobe_items WHERE id = ${itemId}::uuid`;
  if (!pre || pre.status !== 'PROCESSING') return;

  const attemptStart = async (): Promise<number | null> => {
    const now = deps.clock.now();
    const rows = await deps.prisma.$queryRaw<{ open_attempts: number }[]>`
      UPDATE wardrobe_items SET open_attempts = open_attempts + 1, attempt_started_at = ${now}
       WHERE id = ${itemId}::uuid AND status = 'PROCESSING'
      RETURNING open_attempts`;
    return rows[0]?.open_attempts ?? null;
  };

  // Deneme başı freni: özel kilit beklenmez, dosyaya dokunulmaz.
  if (pre.open_attempts >= 1 && (await crashDay(deps, pre.owner_id)) >= 2) {
    if ((await attemptStart()) === null) return;
    await failItem(deps, itemId, 'brake', 1);
    return;
  }

  const deadline = new Deadline(deps.deadlineMs ?? ATTEMPT_DEADLINE_SEC * 1000);
  const release = await deps.gate.acquire(pre.open_attempts >= 1);
  let work: Promise<ProcessedPhoto> | null = null;
  try {
    if (deadline.remainingMs < minRemaining(deps)) throw new LockWaitExceeded();
    const attempts = await attemptStart();
    if (attempts === null) return;
    if (attempts >= 3) {
      await failItem(deps, itemId, 'crashStart', 1);
      return;
    }
    const produced: string[] = [];
    try {
      deadline.check();
      const [media] = await deps.prisma.$queryRaw<
        { storage_key: string; upload_key: string | null }[]
      >`SELECT storage_key, upload_key FROM media_files WHERE wardrobe_item_id = ${itemId}::uuid`;
      if (!media?.upload_key) {
        // Satır o arada silindi (parça silme): sonuç yazısı 0 satır bulacaktır.
        const [still] = await deps.prisma.$queryRaw<{ n: number }[]>`
          SELECT 1 AS n FROM wardrobe_items WHERE id = ${itemId}::uuid AND status = 'PROCESSING'`;
        if (!still) return;
        throw new SystemError('missing_upload');
      }
      const uploadPath = deps.storage.uploadPath(media.upload_key);
      const input = await readInput(uploadPath);
      work = (deps.processPhoto ?? processItemPhoto)(input);
      const result = await withTimeout(work, deps.timeoutMs ?? PROCESSING_TIMEOUT_MS);
      const largePath = deps.storage.variantPath(media.storage_key, 'large');
      const smallPath = deps.storage.variantPath(media.storage_key, 'small');
      produced.push(largePath, smallPath);
      await writeFile(largePath, result.large);
      await writeFile(smallPath, result.small);
      deadline.check();
      const written = await withTx(deps.prisma, async (tx) => {
        deadline.check();
        const now = deps.clock.now();
        const updated = await tx.$executeRaw`
          UPDATE wardrobe_items
             SET status = 'READY', suggested_color = ${result.suggestedColor}::"ItemColor",
                 cleanup_status = 'PENDING', ready_at = ${now},
                 open_attempts = GREATEST(open_attempts - 1, 0), updated_at = ${now}
           WHERE id = ${itemId}::uuid AND status = 'PROCESSING'`;
        if (updated === 0) return false;
        deadline.check();
        await tx.$executeRaw`
          UPDATE media_files
             SET processed_at = ${now}, upload_key = NULL, width = ${result.width},
                 height = ${result.height}, large_bytes = ${result.large.length},
                 small_bytes = ${result.small.length}
           WHERE wardrobe_item_id = ${itemId}::uuid`;
        return true;
      });
      if (!written) {
        // Parça silindi veya başka yol kapattı: üretilen dosyalar bağlanamaz.
        await Promise.all(produced.map((p) => deps.storage.remove(p)));
        return;
      }
      await deps.storage.remove(uploadPath); // orijinal silinir (yedeğe girmez)
    } catch (err) {
      await Promise.all(produced.map((p) => deps.storage.remove(p).catch(() => {})));
      // Son tarih: hiçbir şey yazılmaz (sayaç −1 yok = kontrolsüz biten deneme); iş hata ile biter ki
      // pg-boss süresi dolmuş iş gibi yeniden denesin (toplam 3 deneme; sonra saatlik süpürme).
      if (err instanceof DeadlineExceeded || deadline.expired) throw new DeadlineExceeded();
      if (err instanceof ContentError) {
        await failItem(deps, itemId, 'content', 1);
        return;
      }
      if (job.retryCount >= MEDIA_RETRY_LIMIT) {
        await failItem(deps, itemId, 'system', 1);
        return;
      }
      await deps.prisma.$executeRaw`
        UPDATE wardrobe_items SET open_attempts = GREATEST(open_attempts - 1, 0)
         WHERE id = ${itemId}::uuid AND status = 'PROCESSING'`;
      throw err instanceof SystemError ? err : new SystemError('system');
    }
  } finally {
    await settled(work);
    release();
  }
}

/** Test kancasıyla kısaltılan son tarihte gereken pay da orantılı küçülür. */
function minRemaining(deps: MediaJobDeps): number {
  return deps.deadlineMs === undefined ? ATTEMPT_MIN_REMAINING_MS : 0;
}

// ---------- item.cutout ----------

export async function handleItemCutout(deps: MediaJobDeps, job: JobLike): Promise<void> {
  const itemId = job.data.itemId;
  const [pre] = await deps.prisma.$queryRaw<
    {
      owner_id: string;
      cutout_open_attempts: number;
      cleanup_status: string | null;
      storage_key: string | null;
      upload_key: string | null;
      processed: boolean | null;
    }[]
  >`
    SELECT wi.owner_id, wi.cutout_open_attempts, wi.cleanup_status::text AS cleanup_status,
           m.storage_key, m.upload_key, m.processed_at IS NOT NULL AS processed
      FROM wardrobe_items wi LEFT JOIN media_files m ON m.cutout_item_id = wi.id
     WHERE wi.id = ${itemId}::uuid`;
  if (!pre || pre.cleanup_status !== 'PENDING' || pre.storage_key === null || pre.processed) return;

  const attemptStart = async (): Promise<number | null> => {
    const now = deps.clock.now();
    const rows = await deps.prisma.$queryRaw<{ cutout_open_attempts: number }[]>`
      UPDATE wardrobe_items wi
         SET cutout_open_attempts = cutout_open_attempts + 1, cutout_attempt_started_at = ${now}
       WHERE wi.id = ${itemId}::uuid AND wi.cleanup_status = 'PENDING'
         AND EXISTS (SELECT 1 FROM media_files m WHERE m.cutout_item_id = wi.id AND m.processed_at IS NULL)
      RETURNING cutout_open_attempts`;
    return rows[0]?.cutout_open_attempts ?? null;
  };

  if (pre.cutout_open_attempts >= 1 && (await crashDay(deps, pre.owner_id)) >= 2) {
    if ((await attemptStart()) === null) return;
    await failCleanup(deps, itemId, 'brake', { workerIncrement: 1 });
    return;
  }

  const deadline = new Deadline(deps.deadlineMs ?? ATTEMPT_DEADLINE_SEC * 1000);
  const release = await deps.gate.acquire(pre.cutout_open_attempts >= 1);
  let work: Promise<ProcessedCutout> | null = null;
  try {
    if (deadline.remainingMs < minRemaining(deps)) throw new LockWaitExceeded();
    const attempts = await attemptStart();
    if (attempts === null) return;
    if (attempts >= 3) {
      await failCleanup(deps, itemId, 'crashStart', { workerIncrement: 1 });
      return;
    }
    const produced: string[] = [];
    try {
      deadline.check();
      if (pre.upload_key === null) throw new SystemError('missing_upload');
      const uploadPath = deps.storage.uploadPath(pre.upload_key);
      const input = await readInput(uploadPath);
      work = (deps.processCutout ?? processCutout)(input);
      const result = await withTimeout(work, deps.timeoutMs ?? PROCESSING_TIMEOUT_MS);
      const largePath = deps.storage.variantPath(pre.storage_key, 'large');
      const smallPath = deps.storage.variantPath(pre.storage_key, 'small');
      produced.push(largePath, smallPath);
      await writeFile(largePath, result.large);
      await writeFile(smallPath, result.small);
      deadline.check();
      const written = await withTx(deps.prisma, async (tx) => {
        deadline.check();
        const now = deps.clock.now();
        const updated = await tx.$executeRaw`
          UPDATE wardrobe_items
             SET cleanup_status = 'DONE', uploader_install_hash = NULL,
                 cutout_open_attempts = GREATEST(cutout_open_attempts - 1, 0), updated_at = ${now}
           WHERE id = ${itemId}::uuid AND cleanup_status = 'PENDING'`;
        if (updated === 0) return false;
        await bumpOpsCounter(tx, OPS_COUNTERS.cleanupDone, now);
        deadline.check();
        const media = await tx.$executeRaw`
          UPDATE media_files
             SET processed_at = ${now}, upload_key = NULL, width = ${result.width},
                 height = ${result.height}, large_bytes = ${result.large.length},
                 small_bytes = ${result.small.length}
           WHERE cutout_item_id = ${itemId}::uuid AND processed_at IS NULL`;
        if (media === 0) throw new SystemError('cutout_row_missing');
        return true;
      });
      if (!written) {
        await Promise.all(produced.map((p) => deps.storage.remove(p)));
        return;
      }
      await deps.storage.remove(uploadPath);
    } catch (err) {
      await Promise.all(produced.map((p) => deps.storage.remove(p).catch(() => {})));
      // Son tarih: yukarıdaki `item.process` ile aynı (kontrolsüz bitiş, pg-boss yeniden dener).
      if (err instanceof DeadlineExceeded || deadline.expired) throw new DeadlineExceeded();
      if (err instanceof ContentError) {
        await failCleanup(deps, itemId, 'content', { workerIncrement: 1 });
        return;
      }
      if (job.retryCount >= MEDIA_RETRY_LIMIT) {
        await failCleanup(deps, itemId, 'system', { workerIncrement: 1 });
        return;
      }
      await deps.prisma.$executeRaw`
        UPDATE wardrobe_items SET cutout_open_attempts = GREATEST(cutout_open_attempts - 1, 0)
         WHERE id = ${itemId}::uuid AND cleanup_status = 'PENDING'`;
      throw err instanceof SystemError ? err : new SystemError('system');
    }
  } finally {
    await settled(work);
    release();
  }
}

// ---------- share.process (K7; sözleşme 12.3 "Worker") ----------

type ShareJobLike = Pick<Job<ShareJob>, 'data' | 'retryCount'>;

interface CopySource {
  copy_id: string;
  source_key: string | null;
}

interface StagedMove {
  staged: string;
  final: string;
}

/**
 * `READY` commit edildi ama ara dosyalar kalıcı yerlerine taşınamadı (K7 inceleme). Sayaç ve durum
 * yazılmaz (satırlar doğru); iş hata ile biter, pg-boss yeniden dener ve deneme `READY` dalında
 * taşımayı tamamlar. Yüklenen dosya ve ara dosyalar bu arada silinmez.
 */
export class StagedMoveFailed extends Error {
  constructor() {
    super('staged_move');
    this.name = 'StagedMoveFailed';
  }
}

/** Ara dosyaları taşır; başarısız taşımaların sayısını döner (yalnız hata kodu loglanır). */
async function moveStaged(deps: MediaJobDeps, moves: readonly StagedMove[]): Promise<number> {
  let failed = 0;
  for (const { staged, final } of moves) {
    try {
      await deps.storage.move(staged, final);
    } catch (err) {
      failed++;
      deps.log.error(
        { reason: 'share_move_failed', code: (err as { code?: unknown }).code ?? 'unknown' },
        'Paylaşım dosyası kalıcı yerine taşınamadı',
      );
    }
  }
  return failed;
}

/**
 * Yeniden denemede `READY` paylaşım: satırları olan medyanın (fotoğraf + kopyalar) taşınmayı
 * bekleyen ara dosyaları taşınır. Bekleyen dosya yoksa iş biter (sıradan tekrar işi de buraya düşer).
 * Ara dosya süpürmeyle gittiyse adres `404` kalır; sahipsiz/eksik dosyayı `media.reconcile` (K8) sayar.
 */
async function finishStagedShare(deps: MediaJobDeps, shareId: string): Promise<void> {
  const rows = await deps.prisma.$queryRaw<{ storage_key: string }[]>`
    SELECT storage_key FROM media_files WHERE share_id = ${shareId}::uuid
    UNION ALL
    SELECT m.storage_key FROM media_files m
      JOIN share_item_copies c ON c.id = m.share_item_copy_id
     WHERE c.share_id = ${shareId}::uuid`;
  const moves: StagedMove[] = [];
  for (const { storage_key: key } of rows) {
    for (const size of ['large', 'small'] as const) {
      const staged = deps.storage.stagedPath(key, size);
      if (await deps.storage.exists(staged)) {
        moves.push({ staged, final: deps.storage.variantPath(key, size) });
      }
    }
  }
  if (moves.length === 0) return;
  if ((await moveStaged(deps, moves)) > 0) throw new StagedMoveFailed();
}

/**
 * Paylaşım fotoğrafı (1080 + 320) ve açık bırakılan her parçanın 320 px görselinin **yeni rastgele
 * adlı** kopyası (`copies/<hex>_320.webp`). Kaynak, parçanın o anki kullanılan görünümüdür (kesik
 * görüntü `DONE` ve tercih `CUTOUT` ise kesik görüntü, değilse fotoğraf). Deneme düzeni ve hata
 * sınıfları `item.process` ile aynıdır. `READY` geçişi yazarın arkadaşlarına `FRIEND_NEW_SHARE` yazar.
 */
export async function handleShareProcess(deps: MediaJobDeps, job: ShareJobLike): Promise<void> {
  const shareId = job.data.shareId;
  const [pre] = await deps.prisma.$queryRaw<
    { author_id: string; open_attempts: number; status: string }[]
  >`SELECT author_id, open_attempts, status::text AS status FROM shares WHERE id = ${shareId}::uuid`;
  if (pre?.status === 'READY') {
    await finishStagedShare(deps, shareId);
    return;
  }
  if (!pre || pre.status !== 'PROCESSING') return;

  const attemptStart = async (): Promise<number | null> => {
    const now = deps.clock.now();
    const rows = await deps.prisma.$queryRaw<{ open_attempts: number }[]>`
      UPDATE shares SET open_attempts = open_attempts + 1, attempt_started_at = ${now}
       WHERE id = ${shareId}::uuid AND status = 'PROCESSING'
      RETURNING open_attempts`;
    return rows[0]?.open_attempts ?? null;
  };

  if (pre.open_attempts >= 1 && (await crashDay(deps, pre.author_id)) >= 2) {
    if ((await attemptStart()) === null) return;
    await failShare(deps, shareId, 'brake', 1);
    return;
  }

  const deadline = new Deadline(deps.deadlineMs ?? ATTEMPT_DEADLINE_SEC * 1000);
  const release = await deps.gate.acquire(pre.open_attempts >= 1);
  let work: Promise<ProcessedVariants> | null = null;
  try {
    if (deadline.remainingMs < minRemaining(deps)) throw new LockWaitExceeded();
    const attempts = await attemptStart();
    if (attempts === null) return;
    if (attempts >= 3) {
      await failShare(deps, shareId, 'crashStart', 1);
      return;
    }
    const produced: string[] = [];
    try {
      deadline.check();
      const [media] = await deps.prisma.$queryRaw<
        { storage_key: string; upload_key: string | null }[]
      >`SELECT storage_key, upload_key FROM media_files WHERE share_id = ${shareId}::uuid`;
      if (!media?.upload_key) {
        const [still] = await deps.prisma.$queryRaw<{ n: number }[]>`
          SELECT 1 AS n FROM shares WHERE id = ${shareId}::uuid AND status = 'PROCESSING'`;
        if (!still) return;
        throw new SystemError('missing_upload');
      }
      const uploadPath = deps.storage.uploadPath(media.upload_key);
      const input = await readInput(uploadPath);
      work = (deps.processSharePhoto ?? processSharePhoto)(input);
      const result = await withTimeout(work, deps.timeoutMs ?? PROCESSING_TIMEOUT_MS);
      // Üretilen bütün dosyalar önce `tmp/`'ye yazılır; kalıcı yerlerine yalnız commit'ten sonra
      // taşınır (K7 inceleme K-4). Çökmede ara dosyalar saatlik süpürmeyle gider; `shares/` ve
      // `copies/` altında satırsız dosya kalmaz. Ara ad kalıcı anahtardan türetilir (`stagedPath`):
      // taşıma yarıda kalırsa yeniden deneme onu satırlardan bulur. `moves`: ara yol → kalıcı yol.
      const moves = new Map<string, string>();
      const stage = async (
        storageKey: string,
        size: 'large' | 'small',
        data: Buffer,
      ): Promise<string> => {
        const tmp = deps.storage.stagedPath(storageKey, size);
        produced.push(tmp);
        await writeFile(tmp, data);
        moves.set(tmp, deps.storage.variantPath(storageKey, size));
        return tmp;
      };
      await stage(media.storage_key, 'large', result.large);
      await stage(media.storage_key, 'small', result.small);

      // Kopyalar: kaynak dosya okunur, yeni adla yazılır (sistem dosyası kopyası değil; adres yeni).
      const sources = await deps.prisma.$queryRaw<CopySource[]>`
        SELECT c.id AS copy_id,
               CASE WHEN wi.cleanup_status = 'DONE' AND wi.preferred_view = 'CUTOUT'
                         AND cm.processed_at IS NOT NULL
                    THEN cm.storage_key ELSE pm.storage_key END AS source_key
          FROM share_item_copies c
          JOIN wardrobe_items wi ON wi.id = c.wardrobe_item_id
          LEFT JOIN media_files pm ON pm.wardrobe_item_id = wi.id AND pm.processed_at IS NOT NULL
          LEFT JOIN media_files cm ON cm.cutout_item_id = wi.id
         WHERE c.share_id = ${shareId}::uuid
         ORDER BY c.position`;
      const copies = new Map<
        string,
        { storageKey: string; tmp: string; width: number; height: number; bytes: number }
      >();
      for (const source of sources) {
        deadline.check();
        if (source.source_key === null) continue;
        let data: Buffer;
        try {
          data = await readInput(deps.storage.variantPath(source.source_key, 'small'));
        } catch (err) {
          // Parça bu arada silindi (dosya kuyrukla gitti): kopya atlanır.
          if ((err as { code?: unknown }).code === 'ENOENT') continue;
          throw err;
        }
        // Bozuk kaynak yalnız kendi kopyasını düşürür, paylaşımı değil (K7 inceleme K-5; silinen
        // parça kuralıyla aynı: kopya atlanır, satırı READY transaction'ında silinir).
        let meta: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;
        try {
          meta = await sharp(data).metadata();
        } catch {
          deps.log.warn({ reason: 'copy_source_invalid' }, 'Parça kopyası atlandı');
          continue;
        }
        if (!meta.width || !meta.height) {
          deps.log.warn({ reason: 'copy_source_invalid' }, 'Parça kopyası atlandı');
          continue;
        }
        const storageKey = deps.storage.newStorageKey('copies');
        const tmp = await stage(storageKey, 'small', data);
        copies.set(source.copy_id, {
          storageKey,
          tmp,
          width: meta.width,
          height: meta.height,
          bytes: data.length,
        });
      }
      deadline.check();

      const written = await withTx(deps.prisma, async (tx) => {
        deadline.check();
        const now = deps.clock.now();
        const updated = await tx.$executeRaw`
          UPDATE shares
             SET status = 'READY', open_attempts = GREATEST(open_attempts - 1, 0), updated_at = ${now}
           WHERE id = ${shareId}::uuid AND status = 'PROCESSING'`;
        if (updated === 0) return null;
        // Kilit sırası `shares` → `wardrobe_items`: eşzamanlı parça silmesi beklenir ya da satır
        // bulunmaz; kopyası alınamayan veya parçası silinen kopya satırı kaldırılır.
        const alive = await tx.$queryRaw<{ id: string }[]>`
          SELECT c.id FROM share_item_copies c
            JOIN wardrobe_items wi ON wi.id = c.wardrobe_item_id
           WHERE c.share_id = ${shareId}::uuid
           ORDER BY wi.id
           FOR KEY SHARE OF wi`;
        const kept = alive.map((r) => r.id).filter((id) => copies.has(id));
        await tx.$executeRaw`
          DELETE FROM share_item_copies
           WHERE share_id = ${shareId}::uuid AND NOT (id = ANY(${kept}::uuid[]))`;
        await fanOutNewShare(tx, shareId, pre.author_id, now);
        // Medya en son (trigger media_usage).
        deadline.check();
        await tx.$executeRaw`
          UPDATE media_files
             SET processed_at = ${now}, upload_key = NULL, width = ${result.width},
                 height = ${result.height}, large_bytes = ${result.large.length},
                 small_bytes = ${result.small.length}
           WHERE share_id = ${shareId}::uuid`;
        for (const copyId of kept) {
          const copy = copies.get(copyId)!;
          await tx.$executeRaw`
            INSERT INTO media_files (owner_id, kind, share_item_copy_id, storage_key, processed_at,
                                     width, height, large_bytes, small_bytes, created_at)
            VALUES (${pre.author_id}::uuid, 'SHARE_ITEM_COPY', ${copyId}::uuid, ${copy.storageKey},
                    ${now}, ${copy.width}, ${copy.height}, 0, ${copy.bytes}, ${now})`;
        }
        return new Set(kept);
      });
      if (written === null) {
        await Promise.all(produced.map((p) => deps.storage.remove(p)));
        return;
      }
      // Bağlanmayan kopyaların ara dosyaları silinir; kalanlar kalıcı yerlerine taşınır.
      for (const [copyId, copy] of copies) {
        if (!written.has(copyId)) {
          moves.delete(copy.tmp);
          await deps.storage.remove(copy.tmp);
        }
      }
      // Commit edildi: ara dosyalar artık satırlara bağlıdır, hata yolunda silinmez. Taşıma hatası
      // paylaşımı geri almaz (satırlar doğru): hata loglanır, yüklenen dosya ve ara dosyalar kalır,
      // iş `StagedMoveFailed` ile biter; pg-boss'un yeniden denemesi `READY` dalında taşımayı
      // tamamlar (`finishStagedShare`). Denemeler tükenirse ara dosyayı saatlik süpürme siler.
      produced.length = 0;
      const failedMoves = await moveStaged(
        deps,
        [...moves].map(([staged, final]) => ({ staged, final })),
      );
      if (failedMoves > 0) throw new StagedMoveFailed();
      await deps.storage.remove(uploadPath);
    } catch (err) {
      // Commit sonrası taşıma hatası: sayaç/durum yazılmaz, dosyalar silinmez; yalnız yeniden deneme.
      if (err instanceof StagedMoveFailed) throw err;
      await Promise.all(produced.map((p) => deps.storage.remove(p).catch(() => {})));
      if (err instanceof DeadlineExceeded || deadline.expired) throw new DeadlineExceeded();
      if (err instanceof ContentError) {
        await failShare(deps, shareId, 'content', 1);
        return;
      }
      if (job.retryCount >= MEDIA_RETRY_LIMIT) {
        await failShare(deps, shareId, 'system', 1);
        return;
      }
      await deps.prisma.$executeRaw`
        UPDATE shares SET open_attempts = GREATEST(open_attempts - 1, 0)
         WHERE id = ${shareId}::uuid AND status = 'PROCESSING'`;
      throw err instanceof SystemError ? err : new SystemError('system');
    }
  } finally {
    await settled(work);
    release();
  }
}

// ---------- Kayıt ----------

export function mediaJobs(deps: MediaJobDeps): JobDefinition[] {
  const def = (
    name: typeof JOBS.itemProcess | typeof JOBS.itemCutout,
    handler: (d: MediaJobDeps, job: JobLike) => Promise<void>,
  ): JobDefinition<ItemJob> => ({
    name,
    queue: { ...MEDIA_QUEUE_OPTIONS[name] },
    // Gerçek eşzamanlılık SharpGate'tedir (üç kuyruk toplam 2).
    localConcurrency: deps.gate.capacity,
    handler: (job) => handler(deps, job),
  });
  const share: JobDefinition<ShareJob> = {
    name: JOBS.shareProcess,
    queue: { ...MEDIA_QUEUE_OPTIONS[JOBS.shareProcess] },
    localConcurrency: deps.gate.capacity,
    handler: (job) => handleShareProcess(deps, job),
  };
  return [
    def(JOBS.itemProcess, handleItemProcess) as JobDefinition,
    share as JobDefinition,
    def(JOBS.itemCutout, handleItemCutout) as JobDefinition,
  ];
}
