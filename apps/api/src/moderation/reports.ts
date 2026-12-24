// 15.1 Şikayet (KOMBIN-MODERASYON-01, -03; sözleşme 15.1, şema 3.8, 4.7). İşleme sırası sözleşmedeki
// gibidir: 400 (uçta) → görünürlük 404 → 422 → 409 → 429 → yazma. Bütün denetimler şikayet edenin
// `users` satırı kilitlendikten sonra transaction içinde yapılır; böylece aynı kişinin eşzamanlı iki
// şikayeti ne sınırı aşar ne aynı paylaşımı iki kez şikayet eder (sözleşme 15.1 adım 6.1).
//
// Kilit sırası (şema 4.7): `users` (kimlik sırasıyla) → `shares` → açık `moderation_cases`. `users`
// satırları `FOR NO KEY UPDATE` ile alınır (K7 inceleme K-2 ile aynı gerekçe): `reports.reporter_id`
// ve `report_shares` FK denetimlerinin `FOR KEY SHARE`'iyle çakışmaz. Paylaşım şikayetinde yazarın
// satırı da `shares`'tan önce `FOR KEY SHARE` ile alınır (K8 inceleme K-2).
import { RATE_LIMITS, type ReportRequest, type ReportResponse } from '@kombin/contract';
import type { AppContext } from '../context.ts';
import { Prisma, type Tx } from '../db.ts';
import { ApiError, rateLimitedError } from '../errors.ts';
import { DAY_MS } from '../lib/clock.ts';
import { withTx } from '../lib/tx.ts';
import { REPORT_REJECTION } from '../rate-limit/rules.ts';
import { blockedSql, friendCanSeeShareSql, friendsSql, uuidParam } from '../social/access.ts';

/** Paylaşım kaydında otomatik gizleme eşiği: farklı şikayetçi sayısı (KOMBIN-MODERASYON-03). */
export const AUTO_HIDE_THRESHOLD = 3;

/** Hesabı bu süreden yeni olanın şikayet sınırı düşüktür (15.1 adım 5). */
const NEW_ACCOUNT_MS = 7 * DAY_MS;

type Outcome = { offerBlock: boolean } | { limited: number };

/** Kilitli şikayet edenin kayan 24 saatteki kabul edilmiş şikayet sınırı; aşıldıysa saniye. */
async function reportLimitSeconds(tx: Tx, me: string, now: Date): Promise<number | null> {
  const since = new Date(now.getTime() - DAY_MS);
  const [row] = await tx.$queryRaw<{ n: number; oldest: Date | null; created_at: Date }[]>`
    SELECT (SELECT count(*)::int FROM reports WHERE reporter_id = u.id AND created_at > ${since}) AS n,
           (SELECT min(created_at) FROM reports WHERE reporter_id = u.id AND created_at > ${since})
             AS oldest,
           u.created_at
      FROM users u WHERE u.id = ${me}::uuid`;
  if (!row) throw new ApiError('UNAUTHORIZED');
  const limit =
    now.getTime() - row.created_at.getTime() < NEW_ACCOUNT_MS
      ? RATE_LIMITS.reportsPer24hNewAccount
      : RATE_LIMITS.reportsPer24h;
  if (row.n < limit) return null;
  const oldest = row.oldest ?? now;
  return Math.max(1, (oldest.getTime() + DAY_MS - now.getTime()) / 1000);
}

/** Benim (şikayet edenin) hedefi engelleyip engellemediğim: `offerBlock` bunun tersidir. */
async function iBlocked(tx: Tx, me: string, target: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM user_blocks
                    WHERE blocker_id = ${me}::uuid AND blocked_id = ${target}::uuid) AS ok`;
  return row?.ok === true;
}

interface OpenCase {
  id: string;
  first_report_at: Date;
  auto_hidden_at: Date | null;
}

async function shareReport(
  tx: Tx,
  me: string,
  body: Extract<ReportRequest, { targetType: 'SHARE' }>,
  now: Date,
): Promise<Outcome> {
  await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${me}::uuid FOR NO KEY UPDATE`;
  // Yazarın `users` satırı `shares`'tan önce (şema 4.7 "önce users"; K8 inceleme K-2): kayıt ve
  // eylem satırlarının `target_user_id` FK denetimi aynı kilidi alır; sonradan alınsaydı hesap
  // silme (`users` FOR UPDATE → `shares`) ile ters sırada beklenirdi. Yazar kilitsiz okunur
  // (değişmez); paylaşım bu arada silindiyse aşağıdaki kilitli okuma `404` verir.
  const [pre] = await tx.$queryRaw<{ author_id: string }[]>`
    SELECT author_id FROM shares WHERE id = ${body.shareId}::uuid`;
  if (!pre) throw new ApiError('NOT_FOUND');
  if (pre.author_id !== me) {
    await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${pre.author_id}::uuid FOR KEY SHARE`;
  }
  // Görünürlük (4.1), şikayet edenin kendi `hidden_shares` satırı hariç: o satır "zaten şikayet ettin"
  // demektir ve `409`'a gider (önce `404` dönseydi `ALREADY_REPORTED` hiç oluşmazdı). Sahibi kendi
  // paylaşımını her durumda görür; `422` aşağıda.
  const viewer = uuidParam(me);
  const [share] = await tx.$queryRaw<{ author_id: string; username: string; visibility: string }[]>`
    SELECT s.author_id, a.username, s.visibility::text AS visibility
      FROM shares s JOIN users a ON a.id = s.author_id
     WHERE s.id = ${body.shareId}::uuid
       AND (s.author_id = ${viewer}
            OR (s.status = 'READY' AND s.visibility = 'NORMAL' AND a.suspended_at IS NULL
                AND ${friendsSql(Prisma.sql`s.author_id`, viewer)}
                AND NOT ${blockedSql(Prisma.sql`s.author_id`, viewer)}))
     FOR UPDATE OF s`;
  if (!share) throw new ApiError('NOT_FOUND');
  if (share.author_id === me) throw new ApiError('CANNOT_TARGET_SELF');
  const [hidden] = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM hidden_shares
                    WHERE user_id = ${me}::uuid AND share_id = ${body.shareId}::uuid) AS ok`;
  if (hidden?.ok) throw new ApiError('ALREADY_REPORTED');
  const limited = await reportLimitSeconds(tx, me, now);
  if (limited !== null) return { limited };

  await tx.$executeRaw`
    INSERT INTO moderation_cases (target_type, share_id, target_user_id, target_username,
                                  first_report_at)
    VALUES ('SHARE', ${body.shareId}::uuid, ${share.author_id}::uuid, ${share.username}, ${now})
    ON CONFLICT (share_id) WHERE status = 'OPEN' DO NOTHING`;
  const [kase] = await tx.$queryRaw<OpenCase[]>`
    SELECT id, first_report_at, auto_hidden_at FROM moderation_cases
     WHERE share_id = ${body.shareId}::uuid AND status = 'OPEN' FOR UPDATE`;
  if (!kase) throw new Error('moderation case missing after upsert');
  await tx.$executeRaw`
    INSERT INTO reports (case_id, target_type, reporter_id, reason, description, created_at)
    VALUES (${kase.id}::uuid, 'SHARE', ${me}::uuid, ${body.reason}::"ReportReason",
            ${body.description ?? ''}, ${now})`;
  await tx.$executeRaw`
    INSERT INTO hidden_shares (user_id, share_id, created_at)
    VALUES (${me}::uuid, ${body.shareId}::uuid, ${now}) ON CONFLICT DO NOTHING`;

  const [count] = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM reports WHERE case_id = ${kase.id}::uuid`;
  const reportCount = count?.n ?? 0;
  if (reportCount >= AUTO_HIDE_THRESHOLD && share.visibility === 'NORMAL') {
    await tx.$executeRaw`
      UPDATE shares SET visibility = 'AUTO_HIDDEN', auto_hidden_at = ${now}, updated_at = ${now}
       WHERE id = ${body.shareId}::uuid`;
    await tx.$executeRaw`
      UPDATE moderation_cases SET auto_hidden_at = ${now} WHERE id = ${kase.id}::uuid`;
    await tx.$executeRaw`
      INSERT INTO moderation_actions (case_id, action, actor_type, target_user_id, target_username,
                                      case_first_report_at, report_count, created_at,
                                      retention_starts_at)
      VALUES (${kase.id}::uuid, 'AUTO_HIDE', 'SYSTEM', ${share.author_id}::uuid, ${share.username},
              ${kase.first_report_at}, ${reportCount}, ${now}, ${now})`;
  }
  return { offerBlock: !(await iBlocked(tx, me, share.author_id)) };
}

async function userReport(
  tx: Tx,
  me: string,
  body: Extract<ReportRequest, { targetType: 'USER' }>,
  now: Date,
): Promise<Outcome> {
  // Şikayet eden ve hedef kimlik sırasıyla (hedef yoksa satır kilitlenmez).
  await tx.$queryRaw`
    SELECT 1 FROM users WHERE id IN (${me}::uuid, ${body.userId}::uuid)
     ORDER BY id FOR NO KEY UPDATE`;
  // Hedef: var, doğrulanmış, askıda değil; beni engellemiş değil. Benim engellediğim şikayet edilebilir.
  const [target] = await tx.$queryRaw<{ id: string; username: string }[]>`
    SELECT u.id, u.username FROM users u
     WHERE u.id = ${body.userId}::uuid AND u.email_verified_at IS NOT NULL
       AND u.suspended_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM user_blocks b
                        WHERE b.blocker_id = u.id AND b.blocked_id = ${me}::uuid)`;
  if (!target) throw new ApiError('NOT_FOUND');
  if (target.id === me) throw new ApiError('CANNOT_TARGET_SELF');
  const [already] = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM moderation_cases c JOIN reports r ON r.case_id = c.id
                    WHERE c.target_user_id = ${target.id}::uuid AND c.target_type = 'USER'
                      AND c.status = 'OPEN' AND r.reporter_id = ${me}::uuid) AS ok`;
  if (already?.ok) throw new ApiError('ALREADY_REPORTED');
  const limited = await reportLimitSeconds(tx, me, now);
  if (limited !== null) return { limited };

  await tx.$executeRaw`
    INSERT INTO moderation_cases (target_type, target_user_id, target_username, first_report_at)
    VALUES ('USER', ${target.id}::uuid, ${target.username}, ${now})
    ON CONFLICT (target_user_id) WHERE status = 'OPEN' AND target_type = 'USER' DO NOTHING`;
  const [kase] = await tx.$queryRaw<OpenCase[]>`
    SELECT id, first_report_at, auto_hidden_at FROM moderation_cases
     WHERE target_user_id = ${target.id}::uuid AND target_type = 'USER' AND status = 'OPEN'
     FOR UPDATE`;
  if (!kase) throw new Error('moderation case missing after upsert');
  // Son 30 günde hedeften şikayet edene giden istekler (bütün durumlar; 16.2 `friendRequests30d`).
  const since = new Date(now.getTime() - 30 * DAY_MS);
  const [requests] = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM friend_requests
     WHERE sender_id = ${target.id}::uuid AND recipient_id = ${me}::uuid AND created_at > ${since}`;
  const [report] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO reports (case_id, target_type, reporter_id, reason, description,
                         friend_requests_30d, created_at)
    VALUES (${kase.id}::uuid, 'USER', ${me}::uuid, ${body.reason}::"ReportReason",
            ${body.description ?? ''}, ${requests?.n ?? 0}, ${now})
    RETURNING id`;
  // O an bana görünen paylaşımları (4.1): moderatör kayıtta yalnız bunları görür (16.2, 9.1).
  await tx.$executeRaw`
    INSERT INTO report_shares (report_id, share_id)
    SELECT ${report!.id}::uuid, s.id FROM shares s
     WHERE s.author_id = ${target.id}::uuid AND ${friendCanSeeShareSql(me)}`;
  return { offerBlock: !(await iBlocked(tx, me, target.id)) };
}

/** 15.1 `POST /reports`: gövde uçta doğrulanmış olarak gelir. */
export async function createReport(
  ctx: AppContext,
  me: string,
  body: ReportRequest,
): Promise<ReportResponse> {
  const now = ctx.clock.now();
  const outcome = await withTx(ctx.prisma, (tx) =>
    body.targetType === 'SHARE' ? shareReport(tx, me, body, now) : userReport(tx, me, body, now),
  );
  if ('limited' in outcome) {
    await ctx.limiter.recordRejection(REPORT_REJECTION);
    throw rateLimitedError(outcome.limited, 'REPORT_LIMIT');
  }
  return { status: 'RECEIVED', offerBlock: outcome.offerBlock };
}
