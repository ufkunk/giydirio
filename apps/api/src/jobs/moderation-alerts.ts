// `moderation.alerts` (sözleşme 19.2; şema 3.8 `moderator_alert_states`, `moderator_case_alerts`;
// KOMBIN-MODERASYON-03 "yeni şikayette ve 20. saatte, en çok 30 dakikada bir toplanmış uyarı"):
// 5 dakikada bir, her yetkili (moderatör/sahip; askıda değil, doğrulanmış) için ayrı transaction:
//   1. `moderator_alert_states` satırı kilitlenir; son e-posta 30 dakikadan yeniyse atlanır.
//   2. Ona görünen (4.4 `caseVisibleSql`) açık kayıtlardan `NEW_CASE` satırı olmayanlar ve
//      `first_report_at <= now - 20 saat` olup `DEADLINE_20H` satırı olmayanlar bulunur.
//   3. Varsa satırlar yazılır, `last_email_at` güncellenir ve `email.alert` (`MODERATION_CASES`)
//      aynı transaction'da kuyruğa eklenir (ekleme hata verirse hiçbiri yazılmaz, sonraki turda yine).
// E-postada içerik yoktur: yalnız alıcının görebildiği bekleyen kayıt sayısı.
import type { Role } from '@kombin/contract';
import type { PrismaClient } from '../db.ts';
import { MODERATION_ALERT_COUNT_CAP } from '../email/templates.ts';
import { HOUR_MS, MINUTE_MS, type Clock } from '../lib/clock.ts';
import { caseVisibleSql } from '../moderation/visibility.ts';
import type { JobQueue } from './enqueue.ts';
import { JOBS } from './queues.ts';
import type { JobDefinition, JobLogger } from './registry.ts';

/** Moderatör başına en çok bu aralıkta bir e-posta. */
export const ALERT_MIN_INTERVAL_MS = 30 * MINUTE_MS;
/** Süre uyarısı: ilk şikayetten 20 saat sonra (24 saatlik sonuçlandırma süresinin 4 saat öncesi). */
export const DEADLINE_ALERT_AFTER_MS = 20 * HOUR_MS;
/**
 * E-postadaki sayının üst sınırı: iş yükünde en çok `CAP + 1` taşınır, metin yalnız 100'ü aşınca
 * "100+" yazar (tam 100 kayıt "100").
 */
export const ALERT_COUNT_CAP = MODERATION_ALERT_COUNT_CAP;

export interface ModerationAlertDeps {
  prisma: PrismaClient;
  clock: Clock;
  log: JobLogger;
  jobs: JobQueue;
}

export interface ModerationAlertResult {
  /** E-posta kuyruğa alınan yetkili sayısı. */
  emailed: number;
}

async function alertOne(
  deps: ModerationAlertDeps,
  me: { id: string; role: Role },
  now: Date,
): Promise<boolean> {
  const throttle = new Date(now.getTime() - ALERT_MIN_INTERVAL_MS);
  const deadline = new Date(now.getTime() - DEADLINE_ALERT_AFTER_MS);
  return deps.prisma.$transaction(async (tx) => {
    // Kilit sırası `users` → `moderator_alert_states` (hesap silme 6.7 ile aynı; K8 küçük 1): hesap
    // silme önce `users FOR UPDATE` alır, cascade'de durum satırını siler. Burada durum satırı önce
    // kilitlenseydi, sonraki `moderator_case_alerts` FK denetiminin `users FOR KEY SHARE`'i silmeyi
    // beklerken silme de durum satırını beklerdi (`40P01`). Hesap bu arada silindiyse veya askıya
    // alındıysa tur atlanır.
    const [alive] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM users
       WHERE id = ${me.id}::uuid AND suspended_at IS NULL AND role IN ('MODERATOR', 'OWNER')
       FOR KEY SHARE`;
    if (!alive) return false;
    await tx.$executeRaw`
      INSERT INTO moderator_alert_states (moderator_id) VALUES (${me.id}::uuid)
      ON CONFLICT (moderator_id) DO NOTHING`;
    const [state] = await tx.$queryRaw<{ last_email_at: Date | null }[]>`
      SELECT last_email_at FROM moderator_alert_states
       WHERE moderator_id = ${me.id}::uuid FOR UPDATE`;
    if (state?.last_email_at && state.last_email_at > throttle) return false;

    const due = await tx.$queryRaw<{ id: string; need_new: boolean; need_deadline: boolean }[]>`
      SELECT c.id,
             NOT EXISTS (SELECT 1 FROM moderator_case_alerts a
                          WHERE a.moderator_id = ${me.id}::uuid AND a.case_id = c.id
                            AND a.kind = 'NEW_CASE') AS need_new,
             (c.first_report_at <= ${deadline}
              AND NOT EXISTS (SELECT 1 FROM moderator_case_alerts a
                               WHERE a.moderator_id = ${me.id}::uuid AND a.case_id = c.id
                                 AND a.kind = 'DEADLINE_20H')) AS need_deadline
        FROM moderation_cases c
       WHERE c.status = 'OPEN' AND ${caseVisibleSql(me.id, me.role)}`;
    const pending = due.filter((d) => d.need_new || d.need_deadline);
    if (pending.length === 0) return false;

    for (const d of pending) {
      if (d.need_new) {
        await tx.$executeRaw`
          INSERT INTO moderator_case_alerts (moderator_id, case_id, kind, sent_at)
          VALUES (${me.id}::uuid, ${d.id}::uuid, 'NEW_CASE', ${now})
          ON CONFLICT DO NOTHING`;
      }
      if (d.need_deadline) {
        await tx.$executeRaw`
          INSERT INTO moderator_case_alerts (moderator_id, case_id, kind, sent_at)
          VALUES (${me.id}::uuid, ${d.id}::uuid, 'DEADLINE_20H', ${now})
          ON CONFLICT DO NOTHING`;
      }
    }
    await tx.$executeRaw`
      UPDATE moderator_alert_states SET last_email_at = ${now}
       WHERE moderator_id = ${me.id}::uuid`;
    await deps.jobs.enqueueInTx(tx, JOBS.emailAlert, {
      userId: me.id,
      kind: 'MODERATION_CASES',
      openCases: Math.min(due.length, ALERT_COUNT_CAP + 1),
      nearDeadline: pending.some((d) => d.need_deadline),
    });
    return true;
  });
}

export async function runModerationAlerts(
  deps: ModerationAlertDeps,
): Promise<ModerationAlertResult> {
  const now = deps.clock.now();
  const staff = await deps.prisma.$queryRaw<{ id: string; role: Role }[]>`
    SELECT id, role::text AS role FROM users
     WHERE role IN ('MODERATOR', 'OWNER') AND suspended_at IS NULL
       AND email_verified_at IS NOT NULL
     ORDER BY id`;
  let emailed = 0;
  for (const me of staff) {
    try {
      if (await alertOne(deps, me, now)) emailed++;
    } catch (err) {
      // Yalnız bu yetkilinin turu geri alınır; sonraki turda yeniden denenir.
      // Yalnız hata türü (K8 küçük 2): hata nesnesi SQL parametresi veya iş verisi taşıyabilir.
      deps.log.error(
        { job: JOBS.moderationAlerts, err: (err as Error).name },
        'Moderatör uyarısı hazırlanamadı',
      );
    }
  }
  if (emailed > 0) deps.log.info({ job: JOBS.moderationAlerts, emailed }, 'Moderatör uyarısı');
  return { emailed };
}

export function moderationAlertsJob(deps: ModerationAlertDeps): JobDefinition {
  return {
    name: JOBS.moderationAlerts,
    queue: { policy: 'short', retryLimit: 0, expireInSeconds: 240 },
    cron: '*/5 * * * *',
    handler: async () => {
      await runModerationAlerts(deps);
    },
  };
}
