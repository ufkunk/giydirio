// 4.3 `GET /api/v1/ops/status` (panel; KOMBIN-NFR-06, mimari 3.5). Oturum değil panel anahtarı:
// `Authorization: Bearer <KOMBIN_PANEL_KEY>`. Anahtar tanımsız, yok veya yanlışsa `404 NOT_FOUND` (uç
// yokmuş gibi); karşılaştırma iki değerin SHA-256 özetinin `timingSafeEqual`'ıyla sabit sürelidir.
// IP başına dakikada 10 istek her istekte sayılır; sınır aşımı yalnız doğru anahtarla `429` görünür
// (yanlış anahtar her durumda `404`: ucun varlığı sızmaz). Yanıtta kişisel veri yoktur.
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  OPS_STATUS_EVENTS_MAX,
  opsStatusQuerySchema,
  type OpsStatusResponse,
} from '@kombin/contract';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.ts';
import { Prisma } from '../db.ts';
import { dailyUsage, dayIn } from '../email/quota.ts';
import { ApiError, parseOrThrow, rateLimitedError } from '../errors.ts';
import { DAY_MS, utcDay } from '../lib/clock.ts';
import { diskUsedPercent, quotaPercent, readMediaUsage, round2 } from '../ops/measure.ts';
import { OPS_COUNTERS } from '../ops/counters.ts';
import { RULES } from '../rate-limit/rules.ts';

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/** Sabit süreli anahtar denetimi (uzunluk farkı da süre farkı yaratmaz). */
export function panelKeyMatches(expected: string | null, header: string | undefined): boolean {
  const given = /^Bearer (.+)$/.exec(header ?? '')?.[1] ?? '';
  // Anahtar tanımsızsa da aynı iş yapılır; sonuç her zaman `false`.
  const ok = timingSafeEqual(digest(expected ?? ''), digest(given));
  return expected !== null && given !== '' && ok;
}

async function buildStatus(
  ctx: AppContext,
  log: FastifyBaseLogger,
  mediaDir: string,
  sinceEventId: string | undefined,
): Promise<OpsStatusResponse> {
  const now = ctx.clock.now();
  const raw = await readMediaUsage(ctx.prisma);
  // Sayaç tetikleyiciyle tutulur; eksiye düşmesi bir hata izidir (`media.reconcile` gece düzeltir).
  // Panel sözleşmesi negatif kabul etmez: 0'a kırpılır ve uyarı loglanır (K8 inceleme K-7).
  if (raw.totalBytes < 0 || raw.shareBytes < 0) {
    log.warn(
      { totalBytes: raw.totalBytes, shareBytes: raw.shareBytes },
      'media_usage negatif; panel için 0 kabul edildi',
    );
  }
  const usage = {
    totalBytes: Math.max(0, raw.totalBytes),
    shareBytes: Math.max(0, raw.shareBytes),
  };
  const email = await dailyUsage(ctx.prisma, ctx.config, now);

  const [strict] = await ctx.prisma.$queryRaw<{ on: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM rate_limit_counters
                    WHERE rule = 'register_strict_mode' AND blocked_until > ${now}) AS on`;

  // Büyüme: son 30 gündeki ilk ve son günlük ölçüm arasındaki günlük ortalama.
  const growthRows = await ctx.prisma.$queryRaw<{ day: Date; total: bigint }[]>`
    (SELECT day, media_total_bytes AS total FROM ops_daily_measurements
      WHERE day >= ${utcDay(new Date(now.getTime() - 30 * DAY_MS))}::date ORDER BY day ASC LIMIT 1)
    UNION ALL
    (SELECT day, media_total_bytes AS total FROM ops_daily_measurements
      WHERE day >= ${utcDay(new Date(now.getTime() - 30 * DAY_MS))}::date ORDER BY day DESC LIMIT 1)`;
  const [first, last] = growthRows;
  const days = first && last ? (last.day.getTime() - first.day.getTime()) / DAY_MS : 0;
  const growth =
    first && last && days > 0 ? Math.round(Number(last.total - first.total) / days) : null;

  const since = sinceEventId
    ? (
        await ctx.prisma.$queryRaw<{ created_at: Date; id: string }[]>`
          SELECT created_at, id FROM ops_alert_events WHERE id = ${sinceEventId}::uuid`
      )[0]
    : undefined;
  // `sinceEventId` verilirse o olaydan sonraki **en eski** 100 olay seçilir (K8 küçük 5): en yeni 100
  // seçilseydi aradaki eski olaylar atlanır, panel bir sonraki istekte en yeni kimlikten devam ettiği
  // için onları hiç görmezdi. Panel 100 olay alırsa en yeni kimlikle yeniden sorar. Yanıt her durumda
  // yeniden eskiye sıralıdır. Kimlik verilmezse (veya bilinmiyorsa) en yeni 100 olay.
  const events = await ctx.prisma.$queryRaw<
    { id: string; alert_key: string; value: Prisma.Decimal | null; created_at: Date }[]
  >`
    SELECT id, alert_key, value, created_at FROM (
      SELECT id, alert_key, value, created_at FROM ops_alert_events
      ${
        since
          ? Prisma.sql`WHERE (created_at, id) > (${since.created_at}, ${since.id}::uuid)
                        ORDER BY created_at ASC, id ASC`
          : Prisma.sql`ORDER BY created_at DESC, id DESC`
      }
       LIMIT ${OPS_STATUS_EVENTS_MAX}) e
     ORDER BY created_at DESC, id DESC`;

  const counters = await ctx.prisma.$queryRaw<{ counter_key: string; count: number }[]>`
    SELECT counter_key, count FROM ops_daily_counters
     WHERE day = ${utcDay(now)}::date AND count > 0`;
  const counter = (key: string) => counters.find((c) => c.counter_key === key)?.count ?? 0;
  const rateLimitedToday: Record<string, number> = {};
  for (const c of counters) {
    if (c.counter_key.startsWith('rate_limited:')) {
      rateLimitedToday[c.counter_key.slice('rate_limited:'.length)] = c.count;
    }
  }

  return {
    generatedAt: now.toISOString(),
    disk: { usedPercent: await diskUsedPercent(mediaDir) },
    mediaQuota: {
      usedBytes: usage.totalBytes,
      limitBytes: ctx.config.mediaQuotaBytes,
      usedPercent: quotaPercent(usage, ctx.config.mediaQuotaBytes),
      shareBytes: usage.shareBytes,
    },
    growth: { mediaBytesPerDay30d: growth },
    email: {
      day: dayIn(ctx.config.emailDayTz, now),
      sent: email.total,
      limit: ctx.config.emailDailyLimit,
      usedPercent: round2((email.total / ctx.config.emailDailyLimit) * 100),
      registrationSent: email.registration,
    },
    registrationStrictMode: strict?.on === true,
    events: events.map((e) => ({
      id: e.id,
      alertKey: e.alert_key,
      value: e.value === null ? null : Number(e.value),
      createdAt: e.created_at.toISOString(),
    })),
    rateLimitedToday,
    uploadFailedToday: {
      system: counter(OPS_COUNTERS.uploadFailedSystem),
      sweep: counter(OPS_COUNTERS.uploadFailedSweep),
      crash: counter(OPS_COUNTERS.uploadFailedCrash),
      crashUser: counter(OPS_COUNTERS.uploadFailedCrashUser),
    },
    cleanupToday: {
      done: counter(OPS_COUNTERS.cleanupDone),
      failed: {
        device: counter(OPS_COUNTERS.cleanupFailedDevice),
        rejected: counter(OPS_COUNTERS.cleanupFailedRejected),
        quota: counter(OPS_COUNTERS.cleanupFailedQuota),
        timeout: counter(OPS_COUNTERS.cleanupFailedTimeout),
        crash: counter(OPS_COUNTERS.cleanupFailedCrash),
        crashUser: counter(OPS_COUNTERS.cleanupFailedCrashUser),
        system: counter(OPS_COUNTERS.cleanupFailedSystem),
        // Rev. 1.8.1'den beri yazılmaz (hep 0); alan uyum için kalır.
        sweep: counter('cleanup_failed_sweep'),
      },
    },
  };
}

export async function opsRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/ops/status', { config: { auth: 'panel' } }, async (request: FastifyRequest) => {
    const limit = await ctx.limiter.hit(RULES.opsStatusIpMin, request.ip);
    if (!panelKeyMatches(ctx.config.panelKey, request.headers.authorization)) {
      throw new ApiError('NOT_FOUND');
    }
    if (!limit.allowed) {
      await ctx.limiter.recordRejection(RULES.opsStatusIpMin.name);
      throw rateLimitedError(limit.retryAfterSeconds);
    }
    const query = parseOrThrow(opsStatusQuerySchema, request.query);
    return buildStatus(ctx, request.log, ctx.media.root, query.sinceEventId);
  });
}
