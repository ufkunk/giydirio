// Arkadaşlık isteği, kabul/ret/geri çekme, arkadaşlıktan çıkarma ve engelleme (sözleşme 7.5,
// 7.8-7.11, 15.2-15.3; şema 3.6, 4.7). Çift işlemleri advisory kilit 2001 altında; istek gönderiminde
// önce gönderenin `users` satırı (24 saatte 50 sayımı bunun altında).
//
// Engel ile arkadaşlık tutarlılığı: engel, arkadaşlık silme ve bekleyen isteklerin iptali aynı çift
// kilidi altında tek transaction'dır; arkadaşlık kuran her yol (gönderimdeki karşılıklı kabul, 7.10)
// engeli aynı kilit altında yeniden okur. Bu yüzden engelli çift arasında arkadaşlık satırı oluşamaz;
// arkadaş listesi (7.4) ve `Me.friendCount` (6.1) ayrıca engel süzmez (iki küme aynı kalır).
import { RATE_LIMITS, type FriendRequestResponse, type UserSummary } from '@kombin/contract';
import type { AppContext } from '../context.ts';
import { Prisma, type Tx } from '../db.ts';
import { ApiError, rateLimitedError } from '../errors.ts';
import { DAY_MS } from '../lib/clock.ts';
import { withTx } from '../lib/tx.ts';
import { FRIEND_REQUEST_REJECTION } from '../rate-limit/rules.ts';
import {
  areFriends,
  blockedSql,
  findVisibleUser,
  friendsSql,
  pairLock,
  sampleAccountSql,
  toSummary,
  uuidParam,
  type UserRow,
} from './access.ts';
import { notifyRequestAccepted } from './notifications.ts';

/** İki yönde engel var mı? (Çift kilidi altında çağrılır.) */
async function isBlocked(tx: Tx, a: string, b: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ blocked: boolean }[]>`
    SELECT ${blockedSql(uuidParam(a), uuidParam(b))} AS blocked`;
  return row?.blocked === true;
}

async function insertFriendship(tx: Tx, a: string, b: string, now: Date): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO friendships (user_low_id, user_high_id, created_at)
    VALUES (LEAST(${a}::uuid, ${b}::uuid), GREATEST(${a}::uuid, ${b}::uuid), ${now})
    ON CONFLICT DO NOTHING`;
}

/** 7.8 sonucu ve durum kodu. */
export interface SendRequestResult {
  status: 200 | 201;
  body: FriendRequestResponse;
}

/** 7.8 `POST /friend-requests`. */
export async function sendFriendRequest(
  ctx: AppContext,
  me: string,
  targetId: string,
): Promise<SendRequestResult> {
  const now = ctx.clock.now();
  const outcome = await withTx(
    ctx.prisma,
    async (tx): Promise<SendRequestResult | { limited: number }> => {
      // Gönderenin satırı `FOR NO KEY UPDATE` (K7 inceleme K-2): aynı gönderenin eşzamanlı istekleri
      // sıraya girer (24 saatte 50 sayımı), ama kabul/engel/bildirim yazılarının FK denetimlerinin
      // aldığı `FOR KEY SHARE` ile çakışmaz. `FOR UPDATE` olsaydı: gönderen `users(A)`'yı tutup çift
      // kilidini beklerken, çift kilidini tutan kabulün `friendships` FK denetimi `users(A)`'yı
      // beklerdi (40P01). Sıra her iki yolda da `users` → advisory 2001'dir; kabul `users` kilitlemez.
      await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${me}::uuid FOR NO KEY UPDATE`;
      const target = await findVisibleUser(tx, me, targetId);
      if (!target) throw new ApiError('NOT_FOUND');
      if (target.id === me) throw new ApiError('CANNOT_TARGET_SELF');
      await pairLock(tx, me, targetId);
      // Engel kilit altında yeniden (K7 inceleme Ö-1): kilitten önce okunan durum eşzamanlı 15.2 ile
      // eskimiş olabilir; engel çift kilidi altında yazıldığı için burada kesinleşir. Sıra korunur: `404`.
      if (await isBlocked(tx, me, targetId)) throw new ApiError('NOT_FOUND');
      if (await areFriends(tx, me, targetId)) throw new ApiError('ALREADY_FRIENDS');

      const [mine] = await tx.$queryRaw<{ id: string; created_at: Date }[]>`
      SELECT id, created_at FROM friend_requests
       WHERE sender_id = ${me}::uuid AND recipient_id = ${targetId}::uuid AND status = 'PENDING'`;
      if (mine) {
        return {
          status: 200 as const,
          body: {
            result: 'ALREADY_SENT' as const,
            request: { id: mine.id, createdAt: mine.created_at.toISOString() },
          },
        };
      }

      // Karşı tarafın bekleyen isteği: onun isteği kabul edilir, yeni satır yazılmaz (sayılmaz).
      const accepted = await tx.$queryRaw<{ id: string }[]>`
      UPDATE friend_requests SET status = 'ACCEPTED', resolved_at = ${now}
       WHERE sender_id = ${targetId}::uuid AND recipient_id = ${me}::uuid AND status = 'PENDING'
       RETURNING id`;
      if (accepted.length > 0) {
        await insertFriendship(tx, me, targetId, now);
        await notifyRequestAccepted(tx, targetId, me, now);
        return {
          status: 200 as const,
          body: { result: 'BECAME_FRIENDS' as const, friend: toSummary(target) },
        };
      }

      // Kayan 24 saat, bütün durumlar (geri çekilen ve reddedilen dahil; şema A-2).
      const since = new Date(now.getTime() - DAY_MS);
      const [counted] = await tx.$queryRaw<{ n: number; oldest: Date | null }[]>`
      SELECT count(*)::int AS n, min(created_at) AS oldest FROM friend_requests
       WHERE sender_id = ${me}::uuid AND created_at > ${since}`;
      if ((counted?.n ?? 0) >= RATE_LIMITS.friendRequestsPer24h) {
        const oldest = counted?.oldest ?? now;
        return { limited: (oldest.getTime() + DAY_MS - now.getTime()) / 1000 };
      }

      const [created] = await tx.$queryRaw<{ id: string; created_at: Date }[]>`
      INSERT INTO friend_requests (sender_id, recipient_id, status, created_at)
      VALUES (${me}::uuid, ${targetId}::uuid, 'PENDING', ${now})
      RETURNING id, created_at`;
      return {
        status: 201 as const,
        body: {
          result: 'REQUEST_SENT' as const,
          request: { id: created!.id, createdAt: created!.created_at.toISOString() },
        },
      };
    },
  );
  if ('limited' in outcome) {
    await ctx.limiter.recordRejection(FRIEND_REQUEST_REJECTION);
    throw rateLimitedError(outcome.limited, 'FRIEND_REQUEST_LIMIT');
  }
  return outcome;
}

interface RequestRow {
  id: string;
  sender_id: string;
  recipient_id: string;
  status: string;
  sender_suspended: boolean;
}

async function requestFor(
  tx: Tx,
  requestId: string,
  where: Prisma.Sql,
): Promise<RequestRow | null> {
  const [row] = await tx.$queryRaw<RequestRow[]>`
    SELECT r.id, r.sender_id, r.recipient_id, r.status::text AS status,
           (su.suspended_at IS NOT NULL) AS sender_suspended
      FROM friend_requests r JOIN users su ON su.id = r.sender_id
     WHERE r.id = ${requestId}::uuid AND ${where}`;
  return row ?? null;
}

/** 7.9 geri çekme: yalnız gönderen; `PENDING` değilse `409`. */
export async function withdrawFriendRequest(
  ctx: AppContext,
  me: string,
  requestId: string,
): Promise<void> {
  const now = ctx.clock.now();
  await withTx(ctx.prisma, async (tx) => {
    const row = await requestFor(tx, requestId, Prisma.sql`r.sender_id = ${me}::uuid`);
    if (!row) throw new ApiError('NOT_FOUND');
    await pairLock(tx, row.sender_id, row.recipient_id);
    const updated = await tx.$executeRaw`
      UPDATE friend_requests SET status = 'WITHDRAWN', resolved_at = ${now}
       WHERE id = ${requestId}::uuid AND status = 'PENDING'`;
    if (updated === 0) throw new ApiError('REQUEST_NOT_PENDING');
  });
}

/**
 * 7.10 kabul / 7.11 ret: yalnız alıcı; gönderen askıdaysa `404` (gelen istekler listesinde de
 * görünmez). Kabulde arkadaşlık kurulur ve gönderene `FRIEND_REQUEST_ACCEPTED` yazılır.
 */
export async function resolveFriendRequest(
  ctx: AppContext,
  me: string,
  requestId: string,
  decision: 'ACCEPTED' | 'REJECTED',
): Promise<UserSummary | null> {
  const now = ctx.clock.now();
  return withTx(ctx.prisma, async (tx) => {
    const row = await requestFor(tx, requestId, Prisma.sql`r.recipient_id = ${me}::uuid`);
    if (!row || row.sender_suspended) throw new ApiError('NOT_FOUND');
    await pairLock(tx, row.sender_id, me);
    // Ek güvence (Ö-1): engel bekleyen istekleri zaten `CANCELLED` yapar; yine de engel dururken
    // arkadaşlık kurulmaz. Engelli çiftin isteği bana görünmez (`404`, 7.6 listesiyle aynı).
    if (await isBlocked(tx, me, row.sender_id)) throw new ApiError('NOT_FOUND');
    const updated = await tx.$executeRaw`
      UPDATE friend_requests SET status = ${decision}::"FriendRequestStatus", resolved_at = ${now}
       WHERE id = ${requestId}::uuid AND status = 'PENDING'`;
    if (updated === 0) throw new ApiError('REQUEST_NOT_PENDING');
    if (decision === 'REJECTED') return null;
    await insertFriendship(tx, me, row.sender_id, now);
    await notifyRequestAccepted(tx, row.sender_id, me, now);
    const [sender] = await tx.$queryRaw<UserRow[]>`
      SELECT id, username, display_name FROM users WHERE id = ${row.sender_id}::uuid`;
    return toSummary(sender!);
  });
}

/** 7.5: arkadaşlık yoksa `404`. Askıdaki arkadaştan da çıkılabilir. */
export async function unfriend(ctx: AppContext, me: string, userId: string): Promise<void> {
  await withTx(ctx.prisma, async (tx) => {
    await pairLock(tx, me, userId);
    const deleted = await tx.$executeRaw`
      DELETE FROM friendships
       WHERE user_low_id = LEAST(${me}::uuid, ${userId}::uuid)
         AND user_high_id = GREATEST(${me}::uuid, ${userId}::uuid)`;
    if (deleted === 0) throw new ApiError('NOT_FOUND');
  });
}

/**
 * 15.2: hedef var ve doğrulanmış (askıdaki de engellenebilir); kilit 2001 altında engel, arkadaşlık
 * silme ve iki yöndeki bekleyen isteklerin `CANCELLED` olması tek transaction'dadır.
 */
export async function block(
  ctx: AppContext,
  me: string,
  userId: string,
): Promise<{ created: boolean; user: UserSummary }> {
  const now = ctx.clock.now();
  return withTx(ctx.prisma, async (tx) => {
    // `findVisibleUser` bilerek kullanılmaz (sözleşme 15.2): engelleyen kişiyi engellemek, tekrar
    // engellemek (`200`) ve askıdakini engellemek mümkün olmalı. Yalnız örnek hesap kuralı (karar 49)
    // ayrıca uygulanır: aşağıda, çift kilidi altında.
    const [target] = await tx.$queryRaw<(UserRow & { sample: boolean })[]>`
      SELECT u.id, u.username, u.display_name, ${sampleAccountSql(Prisma.sql`u`)} AS sample
        FROM users u
       WHERE u.id = ${userId}::uuid AND u.email_verified_at IS NOT NULL`;
    if (!target) throw new ApiError('NOT_FOUND');
    if (target.id === me) throw new ApiError('CANNOT_TARGET_SELF');
    await pairLock(tx, me, userId);
    if (target.sample) {
      // Örnek hesap yalnız arkadaşına görünür (7.2 ile aynı); onu zaten engellemiş kişinin tekrarı
      // `200` kalır. Başkasına `404`: varlığı sızmaz, yabancının engel satırı oluşmaz.
      const [link] = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT (${friendsSql(uuidParam(me), uuidParam(userId))}
                OR EXISTS (SELECT 1 FROM user_blocks WHERE blocker_id = ${me}::uuid
                                                       AND blocked_id = ${userId}::uuid)) AS ok`;
      if (link?.ok !== true) throw new ApiError('NOT_FOUND');
    }
    const inserted = await tx.$executeRaw`
      INSERT INTO user_blocks (blocker_id, blocked_id, created_at)
      VALUES (${me}::uuid, ${userId}::uuid, ${now})
      ON CONFLICT DO NOTHING`;
    await tx.$executeRaw`
      DELETE FROM friendships
       WHERE user_low_id = LEAST(${me}::uuid, ${userId}::uuid)
         AND user_high_id = GREATEST(${me}::uuid, ${userId}::uuid)`;
    await tx.$executeRaw`
      UPDATE friend_requests SET status = 'CANCELLED', resolved_at = ${now}
       WHERE status = 'PENDING'
         AND ((sender_id = ${me}::uuid AND recipient_id = ${userId}::uuid)
           OR (sender_id = ${userId}::uuid AND recipient_id = ${me}::uuid))`;
    return { created: inserted > 0, user: toSummary(target) };
  });
}

/** 15.3: engel yoksa da başarılı; arkadaşlık geri gelmez. */
export async function unblock(ctx: AppContext, me: string, userId: string): Promise<void> {
  await withTx(ctx.prisma, async (tx) => {
    await pairLock(tx, me, userId);
    await tx.$executeRaw`
      DELETE FROM user_blocks WHERE blocker_id = ${me}::uuid AND blocked_id = ${userId}::uuid`;
  });
}
