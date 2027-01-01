// `cleanup.daily` (sözleşme 19.2, şema bölüm 6 "Saklama ve temizlik işleri"). Her parça ayrı
// ifadelerdir ve 1.000 satırlık parçalarla siler (19.2: worker `statement_timeout` 60 sn sınırına
// yaklaşılmaz); bir parçanın hatası öbürlerini durdurmaz, iş sonunda hata atılır (yeniden denenir).
// Silinen satırların kimliği loglanmaz, yalnız sayılar.
import { deleteAccountTx } from '../account/deletion.ts';
import type { AppConfig } from '../context.ts';
import { Prisma, type PrismaClient } from '../db.ts';
import { errorLogFields } from '../errors.ts';
import { DAY_MS, utcDay, type Clock } from '../lib/clock.ts';
import { withTx } from '../lib/tx.ts';
import { sampleAccountSql } from '../social/access.ts';
import { JOBS } from './queues.ts';
import type { JobDefinition, JobLogger, OnRecordError } from './registry.ts';

export type DeletionKeys = Pick<AppConfig, 'ipHmacKey' | 'codeHmacKey' | 'emailBlockHmacKey'>;

export interface CleanupDailyDeps {
  prisma: PrismaClient;
  clock: Clock;
  log: JobLogger;
  /** Sahipsiz örnek hesap silmesi hesap silme yolunu kullanır (askıdaysa e-posta engel özeti). */
  keys: DeletionKeys;
  /** Test kancası: örnek hesap silme yolu (varsayılan `deleteAccountTx`). */
  deleteAccount?: typeof deleteAccountTx;
}

/**
 * Sahipsiz örnek hesap (karar 49; sözleşme 6.7, 19.1, 19.2): `@ornek.invalid` e-postalı, doğrulanmış,
 * hiç arkadaşlığı ve hiçbir engel satırı (iki yönde) olmayan hesap. Deneme hesabı örnek arkadaşı
 * engelleyip engeli kaldırırsa bağ kalmaz (örnek hesap arkadaş olmayana görünmez, istek de
 * alamaz); deneme hesabı sonra silinince 6.7 adım 1a onu bulamaz. Böyle hesaplar burada aynı silme
 * yoluyla (`deleteAccountTx`) silinir. `u` users takma adıdır.
 */
function orphanSampleSql(u: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(${sampleAccountSql(u)} AND ${u}.email_verified_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM friendships f WHERE f.user_low_id = ${u}.id OR f.user_high_id = ${u}.id)
    AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE b.blocker_id = ${u}.id OR b.blocked_id = ${u}.id))`;
}

/**
 * Sahipsiz örnek hesapları birer transaction'da siler. Bir hesabın hatası yalnız o hesabı geri alır,
 * sıradakine geçilir (saatlik temizlikteki hesap döngüsüyle aynı); hatalı hesap ertesi gün yine
 * adaydır. `deleteTx` test kancasıdır (varsayılan hesap silme yolu).
 */
export async function deleteOrphanSampleAccounts(
  prisma: PrismaClient,
  keys: DeletionKeys,
  now: Date,
  deleteTx: typeof deleteAccountTx = deleteAccountTx,
  onError?: OnRecordError,
): Promise<{ deleted: number; failed: number }> {
  const candidates = await prisma.$queryRaw<{ id: string }[]>`
    SELECT u.id FROM users u WHERE ${orphanSampleSql(Prisma.sql`u`)}
     ORDER BY u.id LIMIT ${DAILY_CHUNK}`;
  let deleted = 0;
  let failed = 0;
  for (const { id } of candidates) {
    try {
      const done = await withTx(prisma, async (tx) => {
        // Koşul kilitle birlikte yeniden denetlenir (bu arada bağ kurulduysa silinmez).
        const still = await tx.$queryRaw<{ id: string }[]>`
          SELECT u.id FROM users u WHERE u.id = ${id}::uuid AND ${orphanSampleSql(Prisma.sql`u`)}
             FOR UPDATE`;
        if (still.length === 0) return false;
        return deleteTx(tx, keys, id, now);
      });
      if (done) deleted++;
    } catch (err) {
      failed++;
      onError?.(err);
    }
  }
  return { deleted, failed };
}

/** Tek ifadede silinen en çok satır (19.2 "1.000'lik parçalar"). */
export const DAILY_CHUNK = 1000;

/** Saklama süreleri (şema 6; requirements KOMBIN-YASAL-01 envanteri). */
export const RETENTION = {
  notificationsDays: 90,
  resolvedCasesDays: 365,
  moderationActionsDays: 730,
  failedContentDays: 7,
  resolvedFriendRequestsDays: 30,
  /** `local_date < bugün - 2` (A-3). */
  impressionsDays: 2,
  /** Dizi yalnız dün/bugünle sürer; daha eski satır işe yaramaz (~3 gün, A-4). */
  capStreakDays: 2,
  opsDailyDays: 30,
  opsEventsDays: 180,
  emailUsageDays: 90,
  /**
   * Silinen hesabın kullanıcı adı kilidi (karar 57, KOMBIN-HESAP-05): silmeden 2 takvim yılı.
   * Postgres `interval` metnidir; UTC takvimiyle hesaplanır (29 Şubat'tan geri sayım 28 Şubat'a düşer).
   */
  deletedUsernameLock: '2 years',
} as const;

/** Koşulu sağlayan satırları `ctid` parçalarıyla siler; toplam silinen satır sayısını döner. */
export async function deleteInChunks(
  prisma: PrismaClient,
  table: string,
  where: Prisma.Sql,
): Promise<number> {
  const t = Prisma.raw(`"${table}"`);
  let total = 0;
  for (;;) {
    const n = await prisma.$executeRaw`
      DELETE FROM ${t} WHERE ctid IN (SELECT ctid FROM ${t} WHERE ${where} LIMIT ${DAILY_CHUNK})`;
    total += n;
    if (n < DAILY_CHUNK) return total;
  }
}

export async function runCleanupDaily(deps: CleanupDailyDeps): Promise<Record<string, number>> {
  const now = deps.clock.now();
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const dayAgo = (days: number) => utcDay(ago(days));
  const failures: string[] = [];
  const counts: Record<string, number> = {};
  const stepFailed = (name: string, err: unknown) => {
    deps.log.error(
      { job: JOBS.cleanupDaily, step: name, err: errorLogFields(err) },
      'Temizlik adımı başarısız',
    );
    failures.push(name);
  };
  const step = async (name: string, table: string, where: Prisma.Sql) => {
    try {
      counts[name] = await deleteInChunks(deps.prisma, table, where);
    } catch (err) {
      stepFailed(name, err);
    }
  };

  await step(
    'notifications',
    'notifications',
    Prisma.sql`sort_at < ${ago(RETENTION.notificationsDays)}`,
  );
  // Sonuçlanmış kayıtlar 1 yıl (raporlar, rapor paylaşımları, uyarılar cascade).
  await step(
    'moderation_cases',
    'moderation_cases',
    Prisma.sql`status = 'RESOLVED' AND resolved_at < ${ago(RETENTION.resolvedCasesDays)}`,
  );
  await step(
    'moderation_actions',
    'moderation_actions',
    Prisma.sql`retention_starts_at < ${ago(RETENTION.moderationActionsDays)}`,
  );
  await step('email_block_list', 'email_block_list', Prisma.sql`expires_at < ${now}`);
  await step('code_email_blocks', 'code_email_blocks', Prisma.sql`blocked_until < ${now}`);
  await step(
    'email_code_cap_streaks',
    'email_code_cap_streaks',
    Prisma.sql`last_capped_on < ${dayAgo(RETENTION.capStreakDays)}::date`,
  );
  // `FAILED` parça ve paylaşımın dosyası ve medya satırı `FAILED` anında gitti (N-15); satır 7 gün.
  await step(
    'failed_items',
    'wardrobe_items',
    Prisma.sql`status = 'FAILED' AND updated_at < ${ago(RETENTION.failedContentDays)}`,
  );
  await step(
    'failed_shares',
    'shares',
    Prisma.sql`status = 'FAILED' AND updated_at < ${ago(RETENTION.failedContentDays)}`,
  );
  // Sonuçlanmış arkadaşlık istekleri `resolved_at` + 30 gün (A-2; KOMBIN-ARKADAS-02).
  await step(
    'friend_requests',
    'friend_requests',
    Prisma.sql`status <> 'PENDING' AND resolved_at < ${ago(RETENTION.resolvedFriendRequestsDays)}`,
  );
  await step(
    'outfit_impressions',
    'outfit_impressions',
    Prisma.sql`local_date < ${dayAgo(RETENTION.impressionsDays)}::date`,
  );
  await step(
    'ops_daily_measurements',
    'ops_daily_measurements',
    Prisma.sql`day < ${dayAgo(RETENTION.opsDailyDays)}::date`,
  );
  await step(
    'ops_daily_counters',
    'ops_daily_counters',
    Prisma.sql`day < ${dayAgo(RETENTION.opsDailyDays)}::date`,
  );
  await step(
    'ops_alert_events',
    'ops_alert_events',
    Prisma.sql`created_at < ${ago(RETENTION.opsEventsDays)}`,
  );
  await step(
    'email_daily_usage',
    'email_daily_usage',
    Prisma.sql`day < ${dayAgo(RETENTION.emailUsageDays)}::date`,
  );
  // Silinen hesabın adı silmeden 2 yıl sonra serbest kalır (karar 57). Yalnız `account_deleted_at`
  // dolu satırlar: etkin ve doğrulanmamış hesabın adı ile ayırma satırları (`reserved_until`, saatlik
  // temizliğin işi) bu koşula girmez. `users` denetimi savunmadır (FK RESTRICT adımı düşürmesin).
  await step(
    'deleted_usernames',
    'usernames',
    Prisma.sql`account_deleted_at IS NOT NULL
      AND account_deleted_at < ((${now}::timestamptz AT TIME ZONE 'UTC')
                                - ${RETENTION.deletedUsernameLock}::interval) AT TIME ZONE 'UTC'
      AND NOT EXISTS (SELECT 1 FROM users u WHERE u.username_key = usernames.username_key)`,
  );

  try {
    const orphanErrors: unknown[] = [];
    const orphans = await deleteOrphanSampleAccounts(
      deps.prisma,
      deps.keys,
      now,
      deps.deleteAccount,
      (err) => orphanErrors.push(err),
    );
    counts.orphan_sample_accounts = orphans.deleted;
    if (orphans.failed > 0) {
      counts.orphan_sample_accounts_failed = orphans.failed;
      // Tek satır: ilk hatanın türü ve hatalı hesap sayısı (A30); kimlik loglanmaz.
      deps.log.error(
        {
          job: JOBS.cleanupDaily,
          step: 'orphan_sample_accounts',
          records: orphans.failed,
          err: errorLogFields(orphanErrors[0]),
        },
        'Temizlik adımında işlenemeyen kayıt var',
      );
      failures.push('orphan_sample_accounts');
    }
  } catch (err) {
    stepFailed('orphan_sample_accounts', err);
  }

  deps.log.info(counts, 'Günlük temizlik bitti');
  if (failures.length > 0) {
    throw new Error(`cleanup.daily başarısız parçalar: ${failures.join(', ')}`);
  }
  return counts;
}

export function cleanupDailyJob(deps: CleanupDailyDeps): JobDefinition {
  return {
    name: JOBS.cleanupDaily,
    queue: { policy: 'short', retryLimit: 2, retryDelay: 600, expireInSeconds: 1800 },
    // 03:20 UTC: yedek (mimari 3.4) ve saatlik temizlikle çakışmayan saat.
    cron: '20 3 * * *',
    handler: async () => {
      await runCleanupDaily(deps);
    },
  };
}
