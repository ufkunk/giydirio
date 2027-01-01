// Çökmüş kaydın silinmesi (sözleşme 8.8, 12.6; plan A29). Deneme sayacı denemenin BAŞINDA artar ve
// kontrollü sonda geri alınır; bu yüzden işlenmekte olan kayıtta:
//   0   → süren veya kontrolsüz bitmiş deneme yok: silme sayılmaz.
//   ≥ 2 → en çok biri sürüyordur, en az bir deneme kontrolsüz bitmiştir: silme anında sayılır.
//   1   → deneme ya sürüyordur ya süreç ölmüştür. pg-boss işi `active` değilse sürüyor olamaz: hemen
//         sayılır. `active` ise işe silen kişi yazılır ve kararı işin sonu verir: deneme kontrollü
//         biterse işaret kaldırılır (`clearDeletedMark`), iş tamamlanır ve hiçbir şey sayılmaz;
//         süreç öldüyse pg-boss işi süresi dolunca yeniden dener, worker kaydı bulamaz, işareti görür
//         ve çökmeyi sayar (`settleDeletedCrash`).
import type { PrismaClient, Tx } from '../db.ts';
import { errorLogFields } from '../errors.ts';
import type { AttemptJob, JobQueue } from '../jobs/enqueue.ts';
import { JOBS } from '../jobs/queues.ts';
import type { JobLogger } from '../jobs/registry.ts';
import type { Clock } from '../lib/clock.ts';
import { withTx } from '../lib/tx.ts';
import { bumpOpsCounter, OPS_COUNTERS } from '../ops/counters.ts';
import type { RateLimiter } from '../rate-limit/limiter.ts';
import { RULES } from '../rate-limit/rules.ts';
import { crashClosure, type TransitionDeps } from './transitions.ts';

/** `upload_crash_day` bu değere ulaşınca toplu kapatma başlar (8.1 "Çökme freni"). */
const BRAKE_AT = RULES.uploadCrashDay.limit;

export interface AttemptTarget {
  job: AttemptJob;
  recordId: string;
  ownerId: string;
  openAttempts: number;
}

export function deletionVerdict(openAttempts: number): 'none' | 'undecided' | 'crashed' {
  if (openAttempts <= 0) return 'none';
  return openAttempts === 1 ? 'undecided' : 'crashed';
}

/** Silinen parçanın sonuçlanmamış işi: asıl fotoğraf ya da kesik görüntü; öbür hâllerde `null`. */
export function itemAttempt(row: {
  status: string;
  open_attempts: number;
  cleanup_status: string | null;
  cutout_open_attempts: number;
}): Pick<AttemptTarget, 'job' | 'openAttempts'> | null {
  if (row.status === 'PROCESSING') {
    return { job: JOBS.itemProcess, openAttempts: row.open_attempts };
  }
  if (row.status === 'READY' && row.cleanup_status === 'PENDING') {
    return { job: JOBS.itemCutout, openAttempts: row.cutout_open_attempts };
  }
  return null;
}

interface CountDeps {
  clock: Clock;
  limiter: RateLimiter;
}

/**
 * Çöken iş sınıfının sayaçları (8.1 (2), 8.10 (2)) ve sırası (1.10). Fotoğraf ve paylaşımda
 * `upload_failed_day` de artar: fren tutulduktan sonra yeni dosyaları yalnız o durdurur.
 */
async function countCrash(
  deps: CountDeps,
  tx: Tx,
  job: AttemptJob,
  ownerId: string,
): Promise<number> {
  const { count } = await deps.limiter.hit(RULES.uploadCrashDay, ownerId, tx);
  const cutout = job === JOBS.itemCutout;
  if (!cutout) await deps.limiter.hit(RULES.uploadFailedDay, ownerId, tx);
  await bumpOpsCounter(
    tx,
    cutout ? OPS_COUNTERS.cleanupFailedCrash : OPS_COUNTERS.uploadFailedCrash,
    deps.clock.now(),
  );
  return count;
}

/**
 * Silme transaction'ında, kayıt kilitliyken ve silme ifadesinden (medya cascade) önce çağrılır.
 * `true`: fren tuttu, commit'ten sonra toplu kapatma çalışmalıdır.
 */
export async function countOnDelete(
  deps: CountDeps & { jobs: Pick<JobQueue, 'markDeletedInTx'> },
  tx: Tx,
  target: AttemptTarget,
): Promise<boolean> {
  const verdict = deletionVerdict(target.openAttempts);
  if (verdict === 'none') return false;
  if (
    verdict === 'undecided' &&
    (await deps.jobs.markDeletedInTx(tx, target.job, target.recordId, target.ownerId))
  ) {
    return false;
  }
  return (await countCrash(deps, tx, target.job, target.ownerId)) >= BRAKE_AT;
}

/**
 * Worker: iş başladı ama kaydı yok. İşaret varsa önceki deneme kontrolsüz bitmiştir; çökme sayılır ve
 * işaret aynı transaction'da kalkar.
 */
export async function settleDeletedCrash(
  deps: TransitionDeps & { jobs: Pick<JobQueue, 'takeDeletedOwner'> },
  job: AttemptJob,
  recordId: string,
): Promise<void> {
  const braked = await withTx(deps.prisma, async (tx) => {
    const ownerId = await deps.jobs.takeDeletedOwner(tx, job, recordId);
    if (ownerId === null) return null;
    return (await countCrash(deps, tx, job, ownerId)) >= BRAKE_AT ? ownerId : null;
  });
  if (braked !== null) await crashClosure(deps, braked);
}

/**
 * Worker: başlamış deneme kontrollü bitti ama kaydı yok (silinmiş ya da başka yol kapatmış). İşaret
 * iş tamamlanmadan kaldırılır: kimlik gereksiz saklanmaz, pg-boss'un `complete` yazısı kaybolup iş
 * yeniden denenirse sorunsuz deneme çökme sayılmaz. Önceki bir çökmeyi silemez: deneme başladıktan
 * sonra işaret yalnız sayaç 1 iken konur, o 1 bu denemenin kendisidir (önceki çökme varsa sayaç ≥ 2
 * olur ve silmede sayılır). Hata yutulur; atılsaydı iş yeniden denenir, işaret çökme sayılırdı.
 */
export async function clearDeletedMark(
  deps: { prisma: PrismaClient; jobs: Pick<JobQueue, 'takeDeletedOwner'>; log: JobLogger },
  job: AttemptJob,
  recordId: string,
): Promise<void> {
  try {
    await withTx(deps.prisma, (tx) => deps.jobs.takeDeletedOwner(tx, job, recordId));
  } catch (err) {
    deps.log.warn({ job, err: errorLogFields(err) }, 'Silme işareti kaldırılamadı');
  }
}
