// `ops.measure` (sözleşme 19.2, mimari 3.5, şema 3.9): 15 dakikada bir disk, kota, e-posta sayacı,
// kayıt sıkı modu ve kod tavanı dizisi ölçülür. Her eşik yalnız ilk geçişte bir olay üretir
// (`ops_alert_events`); seviye eşiğin 5 puan altına inmeden aynı eşik yeniden uyarmaz
// (`ops_alert_states`). Olayda sahibe yedek e-posta (`email.alert`, `OPS_ALERT`); disk %90 ve kota
// %100 kotada öncelik 1 sınıfıyla ayrılır. Günün son ölçümü `ops_daily_measurements`'a yazılır
// (büyüme hızı, 4.3). Uyarıda kişisel veri yoktur (kod tavanında adres değil yalnız sayı).
//
// `disk_90` ve `quota_100` kapasite korumasıyla aynı karşılaştırmadır (`capacityLimits`, K8 inceleme
// K-3): uyarı geldiği ölçümde yükleme ve kayıt da durur. Sahibe e-posta işi olayla aynı
// transaction'da eklenir (K-5): `owner_email_sent_at` yalnız iş gerçekten kuyruğa girdiyse dolu olur;
// ekleme hata verirse olay da yazılmaz, eşik sonraki ölçümde yeniden denenir.
import type { Config } from '../config.ts';
import type { PrismaClient } from '../db.ts';
import { dailyUsage } from '../email/quota.ts';
import { utcDay, type Clock } from '../lib/clock.ts';
import {
  capacityLimits,
  diskUsedPercent,
  quotaPercent,
  readMediaUsage,
  round2,
} from '../ops/measure.ts';
import type { JobQueue } from './enqueue.ts';
import { JOBS } from './queues.ts';
import type { JobDefinition, JobLogger } from './registry.ts';

export interface OpsMeasureDeps {
  prisma: PrismaClient;
  clock: Clock;
  log: JobLogger;
  jobs: JobQueue;
  mediaDir: string;
  config: Pick<Config, 'mediaQuotaBytes' | 'minFreePercent' | 'emailDailyLimit' | 'emailDayTz'>;
  /** Testler sahte disk değeri verir. */
  diskPercent?: () => Promise<number | null>;
}

export interface Measurement {
  disk: number | null;
  quota: number;
  email: number;
  strict: number;
  capStreaks: number;
  mediaTotalBytes: number;
  mediaShareBytes: number;
  /** Kapasite korumasının iki koşulu (`capacityLimits`). */
  diskFull: boolean;
  quotaFull: boolean;
}

interface AlertDef {
  key: string;
  value: (m: Measurement) => number | null;
  threshold: number;
  /**
   * Verilirse eşik geçişi `value >= threshold` yerine bununla belirlenir (kapasite korumasıyla aynı
   * karşılaştırma). Yeniden kurulma yine `value < rearmBelow`.
   */
  trips?: (m: Measurement) => boolean;
  /** Etkin eşik değer bunun altına inince yeniden kurulur. */
  rearmBelow: number;
  /** Sahibe e-posta kotada öncelik 1 (19.2 `email.code` sınıfı). */
  urgent: boolean;
}

/** Yeniden kurulma payı: 5 puan (mimari 3.5). */
export const REARM_POINTS = 5;

const pct = (key: string, threshold: number, value: AlertDef['value'], urgent = false) => ({
  key,
  value,
  threshold,
  rearmBelow: threshold - REARM_POINTS,
  urgent,
});

export const ALERTS: readonly AlertDef[] = [
  pct('disk_70', 70, (m) => m.disk),
  pct('disk_80', 80, (m) => m.disk),
  // Ad varsayılan `KOMBIN_MIN_FREE_PERCENT=10`'a göredir; geçiş boş alan korumasının kendisidir.
  { ...pct('disk_90', 90, (m) => m.disk, true), trips: (m) => m.diskFull },
  pct('quota_80', 80, (m) => m.quota),
  { ...pct('quota_100', 100, (m) => m.quota, true), trips: (m) => m.quotaFull },
  pct('email_50', 50, (m) => m.email),
  // Durum eşikleri: 1 = var; sıfıra inince yeniden kurulur.
  { key: 'register_strict', value: (m) => m.strict, threshold: 1, rearmBelow: 1, urgent: false },
  {
    key: 'code_cap_streak',
    value: (m) => m.capStreaks,
    threshold: 1,
    rearmBelow: 1,
    urgent: false,
  },
];

/** Kod tavanı dizisi: 3 gün üst üste (dün veya bugün süren diziler). */
export const CAP_STREAK_DAYS = 3;

export async function measure(deps: OpsMeasureDeps): Promise<Measurement> {
  const now = deps.clock.now();
  const usage = await readMediaUsage(deps.prisma);
  const disk = await (deps.diskPercent ?? (() => diskUsedPercent(deps.mediaDir)))();
  const email = await dailyUsage(deps.prisma, deps.config, now);
  const [state] = await deps.prisma.$queryRaw<{ strict: boolean; streaks: number }[]>`
    SELECT EXISTS (SELECT 1 FROM rate_limit_counters
                    WHERE rule = 'register_strict_mode' AND blocked_until > ${now}) AS strict,
           (SELECT count(*)::int FROM email_code_cap_streaks
             WHERE streak_days >= ${CAP_STREAK_DAYS}
               AND last_capped_on >= ${utcDay(new Date(now.getTime() - 86_400_000))}::date)
             AS streaks`;
  return {
    disk,
    quota: quotaPercent(usage, deps.config.mediaQuotaBytes),
    email: round2((email.total / deps.config.emailDailyLimit) * 100),
    strict: state?.strict ? 1 : 0,
    capStreaks: state?.streaks ?? 0,
    mediaTotalBytes: usage.totalBytes,
    mediaShareBytes: usage.shareBytes,
    ...capacityLimits(usage, disk, deps.config),
  };
}

/**
 * Bir eşiği değerlendirir; yeni olay oluştuysa olay kimliğini döner. Sahip varsa e-posta işi aynı
 * transaction'da eklenir; ekleme hata verirse transaction (olay ve durum) geri alınır.
 */
async function evaluate(
  deps: OpsMeasureDeps,
  def: AlertDef,
  m: Measurement,
  now: Date,
  ownerId: string | null,
): Promise<string | null> {
  const value = def.value(m);
  if (value === null) return null;
  const trips = def.trips ? def.trips(m) : value >= def.threshold;
  // Ölçüm sütunu decimal(6,2): sayı aralığın dışına taşmasın.
  const stored = Math.min(value, 9999.99);
  return deps.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO ops_alert_states (alert_key, is_active, updated_at)
      VALUES (${def.key}, false, ${now}) ON CONFLICT (alert_key) DO NOTHING`;
    const [state] = await tx.$queryRaw<{ is_active: boolean }[]>`
      SELECT is_active FROM ops_alert_states WHERE alert_key = ${def.key} FOR UPDATE`;
    const active = state?.is_active === true;
    let eventId: string | null = null;
    let nextActive = active;
    if (!active && trips) {
      nextActive = true;
      const [event] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO ops_alert_events (alert_key, value, created_at, owner_email_sent_at)
        VALUES (${def.key}, ${stored}, ${now}, ${ownerId ? now : null}::timestamptz)
        RETURNING id`;
      eventId = event!.id;
      if (ownerId) {
        await deps.jobs.enqueueInTx(tx, JOBS.emailAlert, {
          userId: ownerId,
          kind: 'OPS_ALERT',
          alertKey: def.key,
          value,
          urgent: def.urgent,
        });
      }
    } else if (active && value < def.rearmBelow) {
      nextActive = false;
    }
    await tx.$executeRaw`
      UPDATE ops_alert_states
         SET is_active = ${nextActive}, last_value = ${stored}, updated_at = ${now},
             last_triggered_at = CASE WHEN ${eventId !== null} THEN ${now}::timestamptz
                                      ELSE last_triggered_at END
       WHERE alert_key = ${def.key}`;
    return eventId;
  });
}

export async function runOpsMeasure(deps: OpsMeasureDeps): Promise<string[]> {
  const now = deps.clock.now();
  const m = await measure(deps);
  if (m.disk === null) deps.log.warn({ job: JOBS.opsMeasure }, 'Disk doluluğu okunamadı');
  const [owner] = await deps.prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM users WHERE role = 'OWNER' AND suspended_at IS NULL`;
  const triggered: string[] = [];
  for (const def of ALERTS) {
    let eventId: string | null;
    try {
      eventId = await evaluate(deps, def, m, now, owner?.id ?? null);
    } catch (err) {
      // Yalnız bu eşik geri alınır (olay yok, durum değişmedi); sonraki ölçümde yeniden denenir.
      // Yalnız hata türü (K8 küçük 2): hata nesnesi SQL parametresi taşıyabilir.
      deps.log.error(
        { job: JOBS.opsMeasure, alertKey: def.key, err: (err as Error).name },
        'Eşik değerlendirilemedi',
      );
      continue;
    }
    if (eventId !== null) triggered.push(def.key);
  }
  if (m.disk !== null) {
    const [db] = await deps.prisma.$queryRaw<{ size: bigint }[]>`
      SELECT pg_database_size(current_database())::bigint AS size`;
    await deps.prisma.$executeRaw`
      INSERT INTO ops_daily_measurements (day, disk_used_percent, media_total_bytes,
                                          media_share_bytes, db_size_bytes, measured_at)
      VALUES (${utcDay(now)}::date, ${Math.min(m.disk, 100)}, ${m.mediaTotalBytes},
              ${m.mediaShareBytes}, ${db?.size ?? null}, ${now})
      ON CONFLICT (day) DO UPDATE SET
        disk_used_percent = EXCLUDED.disk_used_percent,
        media_total_bytes = EXCLUDED.media_total_bytes,
        media_share_bytes = EXCLUDED.media_share_bytes,
        db_size_bytes = EXCLUDED.db_size_bytes,
        measured_at = EXCLUDED.measured_at`;
  }
  if (triggered.length > 0) {
    deps.log.warn({ job: JOBS.opsMeasure, alerts: triggered }, 'İşletim eşiği aşıldı');
  }
  return triggered;
}

export function opsMeasureJob(deps: OpsMeasureDeps): JobDefinition {
  return {
    name: JOBS.opsMeasure,
    queue: { policy: 'short', retryLimit: 0, expireInSeconds: 600 },
    cron: '*/15 * * * *',
    handler: async () => {
      await runOpsMeasure(deps);
    },
  };
}
