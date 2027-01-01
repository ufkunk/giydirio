// `cleanup.hourly` (sözleşme 19.2). (1) Doğrulanmamış hesaplar ve hesapsız ad ayırmaları: hesap başına
// ayrı transaction, ortak kesim anı, adlar en sonda tek commit'te. (2) Ayrı kısa transaction'larda
// süresi dolmuş kodlar, oturumlar, sayaçlar, `code_ip_lockouts` ve istemci hata kaydı üst sınırı.
// (3) yükleme süpürmesi ve (4) arka plan temizleme süpürmesi K5'te eklendi (media-sweep.ts).
import { convertCodesToDecoy } from '../auth/codes.ts';
import { trimClientErrors } from '../client-errors/store.ts';
import type { PrismaClient } from '../db.ts';
import { errorLogFields } from '../errors.ts';
import { DAY_MS, type Clock } from '../lib/clock.ts';
import { withTx } from '../lib/tx.ts';
import type { MediaStorage } from '../media/storage.ts';
import type { RateLimiter } from '../rate-limit/limiter.ts';
import type { JobQueue } from './enqueue.ts';
import {
  sweepCleanupTimeouts,
  sweepProcessingItems,
  sweepProcessingShares,
  sweepScratchFiles,
  sweepStaleCutouts,
} from './media-sweep.ts';
import { JOBS } from './queues.ts';
import type { JobDefinition, JobLogger, OnRecordError } from './registry.ts';

export interface CleanupDeps {
  prisma: PrismaClient;
  clock: Clock;
  log: JobLogger;
  /** (3), (4) yükleme ve temizleme süpürmeleri (K5). Verilmezse bu adımlar çalışmaz (K4 testleri). */
  media?: {
    limiter: RateLimiter;
    storage: MediaStorage;
    jobs: JobQueue;
  };
}

export async function deleteExpiredRateLimitCounters(
  prisma: PrismaClient,
  now: Date,
): Promise<number> {
  return prisma.$executeRaw`DELETE FROM rate_limit_counters WHERE expires_at < ${now}`;
}

/**
 * (1) Doğrulanmamış hesaplar. Kesim anı çalışma başında bir kez alınır (iki tür aynı anla serbest
 * kalsın). Her hesap kendi transaction'ında, `SKIP LOCKED` olmadan kilitlenir; kilit altında koşul
 * yeniden denetlenir. Hesap transaction'ı ad satırına dokunmaz; bütün adlar en sondaki tek ifadede.
 */
export async function cleanupUnverifiedAccounts(
  deps: CleanupDeps,
  cutoff: Date,
  onError?: OnRecordError,
): Promise<{ accounts: number; failedAccounts: number; usernames: number }> {
  const candidates = await deps.prisma.$queryRaw<{ id: string }[]>`
    SELECT u.id FROM users u JOIN usernames n ON n.username_key = u.username_key
     WHERE u.email_verified_at IS NULL AND n.reserved_until < ${cutoff}
     ORDER BY u.id`;
  let accounts = 0;
  let failedAccounts = 0;
  for (const { id } of candidates) {
    try {
      const deleted = await withTx(deps.prisma, async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT u.id FROM users u JOIN usernames n ON n.username_key = u.username_key
           WHERE u.id = ${id}::uuid AND u.email_verified_at IS NULL AND n.reserved_until < ${cutoff}
           FOR UPDATE OF u`;
        if (locked.length === 0) return false;
        await convertCodesToDecoy(tx, [id]);
        await tx.$executeRaw`DELETE FROM users WHERE id = ${id}::uuid`;
        return true;
      });
      if (deleted) accounts++;
    } catch (err) {
      // Yalnız bu hesap geri alınır; sonraki saatte yeniden adaydır. Kimlik loglanmaz.
      failedAccounts++;
      onError?.(err);
    }
  }
  const usernames = await deps.prisma.$executeRaw`
    DELETE FROM usernames n
     WHERE n.reserved_until < ${cutoff} AND n.account_deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM users u WHERE u.username_key = n.username_key)`;
  return { accounts, failedAccounts, usernames };
}

export async function runCleanupHourly(deps: CleanupDeps): Promise<void> {
  const now = deps.clock.now();
  // Her parça ayrı ifade/transaction; biri hata verirse öbürleri yine çalışır, iş sonunda hata atılır.
  const failures: string[] = [];
  const step = async (name: string, fn: () => Promise<object>, message: string) => {
    try {
      deps.log.info(await fn(), message);
    } catch (err) {
      deps.log.error(
        { job: JOBS.cleanupHourly, step: name, err: errorLogFields(err) },
        'Temizlik adımı başarısız',
      );
      failures.push(name);
    }
  };
  // Kayıt başına hata öbür kayıtları durdurmaz (K5 K-1); varsa adım başarısız sayılır. Adım başına tek
  // satır: ilk hatanın türü ve hatalı kayıt sayısı (A30).
  const perRecord =
    <R extends object>(name: string, fn: (onError: OnRecordError) => Promise<R>) =>
    async () => {
      const errors: unknown[] = [];
      try {
        return await fn((err) => errors.push(err));
      } finally {
        if (errors.length > 0) {
          deps.log.error(
            {
              job: JOBS.cleanupHourly,
              step: name,
              records: errors.length,
              err: errorLogFields(errors[0]),
            },
            'Temizlik adımında işlenemeyen kayıt var',
          );
          failures.push(name);
        }
      }
    };

  await step(
    'unverified_accounts',
    perRecord('unverified_accounts', (onError) => cleanupUnverifiedAccounts(deps, now, onError)),
    'Doğrulanmamış hesaplar ve ad ayırmaları temizlendi',
  );
  await step(
    'verification_codes',
    async () => ({
      codes: await deps.prisma
        .$executeRaw`DELETE FROM verification_codes WHERE expires_at < ${now}`,
    }),
    'Süresi dolmuş kodlar silindi',
  );
  await step(
    'sessions',
    async () => ({
      sessions: await deps.prisma.$executeRaw`DELETE FROM sessions WHERE expires_at < ${now}`,
    }),
    'Süresi dolmuş oturumlar silindi',
  );
  await step(
    'rate_limit_counters',
    async () => ({ counters: await deleteExpiredRateLimitCounters(deps.prisma, now) }),
    'Süresi dolmuş sayaçlar silindi',
  );
  await step(
    'code_ip_lockouts',
    async () => ({
      // IP özetli satır en çok 24 saat (etkin bekleme sürerken kalır).
      lockouts: await deps.prisma.$executeRaw`
        DELETE FROM code_ip_lockouts
         WHERE updated_at < ${new Date(now.getTime() - DAY_MS)}
           AND (blocked_until IS NULL OR blocked_until < ${now})`,
    }),
    'Eski kod kilidi sayaçları silindi',
  );
  await step(
    'client_errors',
    () => trimClientErrors(deps.prisma, now),
    'İstemci hata kayıtları kırpıldı',
  );

  if (deps.media) {
    const sweep = { prisma: deps.prisma, clock: deps.clock, ...deps.media };
    await step(
      'processing_items',
      perRecord('processing_items', (onError) => sweepProcessingItems(sweep, now, onError)),
      'İşlenemeyen parçalar süpürüldü',
    );
    await step(
      'processing_shares',
      perRecord('processing_shares', (onError) => sweepProcessingShares(sweep, now, onError)),
      'İşlenemeyen paylaşımlar süpürüldü',
    );
    await step(
      'stale_cutouts',
      perRecord('stale_cutouts', (onError) => sweepStaleCutouts(sweep, now, onError)),
      'Yarım kalan kesik görüntüler süpürüldü',
    );
    await step(
      'cleanup_timeouts',
      perRecord('cleanup_timeouts', (onError) => sweepCleanupTimeouts(sweep, now, onError)),
      'Süresi dolan temizlemeler kapatıldı',
    );
    await step(
      'scratch_files',
      async () => {
        const { files, failures: codes } = await sweepScratchFiles(sweep, now);
        // İş başarısız sayılmaz: kalan dosya sonraki saatte yeniden adaydır.
        if (Object.keys(codes).length > 0) {
          deps.log.error(
            { job: JOBS.cleanupHourly, reason: 'scratch_remove_failed', codes },
            'Eski yükleme veya ara dosyaları silinemedi',
          );
        }
        return { files };
      },
      'Eski yükleme ve ara dosyaları silindi',
    );
  }

  if (failures.length > 0) {
    throw new Error(`cleanup.hourly başarısız parçalar: ${[...new Set(failures)].join(', ')}`);
  }
}

export function cleanupHourlyJob(deps: CleanupDeps): JobDefinition {
  return {
    name: JOBS.cleanupHourly,
    // Önceki çalışma bitmeden yenisi kuyruğa girmesin.
    queue: { policy: 'short', retryLimit: 1, expireInSeconds: 900 },
    cron: '5 * * * *',
    handler: () => runCleanupHourly(deps),
  };
}
