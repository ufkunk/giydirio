// K7 uçları (içerik): 12.3-12.6 paylaşım, 13.1-13.4 akış ve beğeni, 14.1-14.2 bildirimler.
// Görünürlük şema 4.1'in tek tanımıyla (social/access.ts) her istekte veritabanından hesaplanır;
// göremediğim paylaşım her uçta `404`'tür, `403` yalnız gördüğüm ama sahibi olmadığım paylaşımda.
import {
  notificationsReadRequestSchema,
  socialPageQuerySchema,
  updateShareRequestSchema,
  type FeedResponse,
  type LikeResponse,
  type LikesResponse,
  type NotificationsResponse,
  type ShareResponse,
} from '@kombin/contract';
import type { FastifyInstance } from 'fastify';
import { countVisibleFriends } from '../auth/me.ts';
import type { AppContext } from '../context.ts';
import { Prisma, type Tx } from '../db.ts';
import { ApiError, assertNoBody, errorLogFields, parseOrThrow } from '../errors.ts';
import { JOBS } from '../jobs/queues.ts';
import { encodeTimeCursor } from '../lib/cursor.ts';
import { withTx } from '../lib/tx.ts';
import {
  canSeeShareSql,
  likeCountSql,
  likerVisibleSql,
  toSummary,
  type UserRow,
} from '../social/access.ts';
import {
  bumpShareLike,
  dropShareLikeIfEmpty,
  listNotifications,
  markRead,
} from '../social/notifications.ts';
import { handleShareUpload } from '../social/share-upload.ts';
import { loadShare, shareSelectSql, toShares, type ShareRow } from '../social/shares.ts';
import { countOnDelete } from '../wardrobe/deleted-crash.ts';
import { crashClosure } from '../wardrobe/transitions.ts';
import { pathId, sessionOf, timeCursorOf } from './social.ts';

const CURSOR = { feed: 'a1', likes: 'k1', notifications: 'n1' } as const;

/**
 * Beğeni yazıları için paylaşım satırı: görünür ve `READY` değilse `null` (4.1 "Yazma işlemleri").
 * `FOR NO KEY UPDATE` (K7 inceleme K-1): aynı paylaşımdaki beğeni ve geri almalar birbirini sıraya
 * sokar; böylece "yazar dışında beğeni kalmadı" denetimi (SHARE_LIKE silme) eşzamanlı yeni beğenin
 * öne alma/ekleme yazısıyla yarışamaz. Şikayet/silme/gizlemenin `FOR UPDATE`'iyle de sıralanır;
 * `share_likes` FK denetiminin `FOR KEY SHARE`'iyle çakışmaz.
 */
async function lockVisibleReadyShare(
  tx: Tx,
  me: string,
  shareId: string,
): Promise<{ author_id: string } | null> {
  const [row] = await tx.$queryRaw<{ author_id: string }[]>`
    SELECT s.author_id FROM shares s
     WHERE s.id = ${shareId}::uuid AND s.status = 'READY' AND ${canSeeShareSql(me)}
     FOR NO KEY UPDATE OF s`;
  return row ?? null;
}

async function likeCount(tx: Tx, me: string, shareId: string): Promise<number> {
  const [row] = await tx.$queryRaw<{ n: number }[]>`
    SELECT ${likeCountSql(me)} AS n FROM shares s WHERE s.id = ${shareId}::uuid`;
  return row?.n ?? 0;
}

export async function shareRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  // ---------- 12.3 Paylaşım oluşturma: gövde uçta, sınırlardan sonra okunur ----------
  await app.register(async (raw) => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser('*', (_request, _payload, done) => done(null, undefined));
    raw.addHook('onSend', (request, reply, payload, done) => {
      if (request.raw.complete === false) void reply.header('connection', 'close');
      done(null, payload);
    });
    raw.post('/shares', { config: { auth: 'session' } }, async (request, reply) =>
      handleShareUpload(ctx, request, reply, sessionOf(request).userId),
    );
  });

  // ---------- 12.4 Tek paylaşım ----------
  app.get('/shares/:shareId', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const share = await loadShare(
      ctx.prisma,
      userId,
      pathId(request, 'shareId'),
      canSeeShareSql(userId),
    );
    if (!share) throw new ApiError('NOT_FOUND');
    return { share } satisfies ShareResponse;
  });

  // ---------- 12.5 Açıklama düzenleme ----------
  app.patch('/shares/:shareId', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const shareId = pathId(request, 'shareId');
    const body = parseOrThrow(updateShareRequestSchema, request.body);
    await withTx(ctx.prisma, async (tx) => {
      const [row] = await tx.$queryRaw<{ author_id: string; status: string; visibility: string }[]>`
        SELECT s.author_id, s.status::text AS status, s.visibility::text AS visibility
          FROM shares s WHERE s.id = ${shareId}::uuid AND ${canSeeShareSql(userId)}
         FOR UPDATE OF s`;
      // Sahibin henüz işlenen/başarısız paylaşımı düzenlenemez: yazma `READY` ister (4.1; rev. 1.11).
      if (!row || (row.author_id === userId && row.status !== 'READY')) {
        throw new ApiError('NOT_FOUND');
      }
      if (row.author_id !== userId) throw new ApiError('FORBIDDEN');
      if (row.visibility !== 'NORMAL') throw new ApiError('SHARE_HIDDEN');
      if (body.caption && (await ctx.bannedWords.isBanned(body.caption))) {
        throw new ApiError('BANNED_CONTENT', { field: 'caption' });
      }
      await tx.$executeRaw`
        UPDATE shares SET caption = ${body.caption}, updated_at = ${ctx.clock.now()}
         WHERE id = ${shareId}::uuid`;
    });
    const share = await loadShare(ctx.prisma, userId, shareId, canSeeShareSql(userId));
    if (!share) throw new ApiError('NOT_FOUND');
    return { share } satisfies ShareResponse;
  });

  // ---------- 12.6 Silme ----------
  app.delete('/shares/:shareId', { config: { auth: 'session' } }, async (request, reply) => {
    const { userId } = sessionOf(request);
    assertNoBody(request.body);
    const shareId = pathId(request, 'shareId');
    const now = ctx.clock.now();
    const braked = await withTx(ctx.prisma, async (tx) => {
      // Sıra `shares` → açık kayıt (şikayet ve "Paylaşımı kaldır" ile aynı; 4.7).
      const [row] = await tx.$queryRaw<
        { author_id: string; status: string; open_attempts: number }[]
      >`
        SELECT s.author_id, s.status::text AS status, s.open_attempts
          FROM shares s WHERE s.id = ${shareId}::uuid AND ${canSeeShareSql(userId)}
         FOR UPDATE OF s`;
      if (!row) throw new ApiError('NOT_FOUND');
      if (row.author_id !== userId) throw new ApiError('FORBIDDEN');
      // Kendiliğinden kapanma (şema 3.8): otomatik gizli kayıt açık kalır, diğeri CONTENT_DELETED.
      await tx.$executeRaw`
        UPDATE moderation_cases
           SET status = CASE WHEN auto_hidden_at IS NULL THEN 'RESOLVED'::"CaseStatus" ELSE status END,
               outcome = CASE WHEN auto_hidden_at IS NULL THEN 'CONTENT_DELETED'::"CaseOutcome" ELSE outcome END,
               resolved_at = CASE WHEN auto_hidden_at IS NULL THEN ${now}::timestamptz ELSE resolved_at END,
               content_deleted_at = CASE WHEN auto_hidden_at IS NULL THEN content_deleted_at
                                         ELSE ${now}::timestamptz END
         WHERE share_id = ${shareId}::uuid AND status = 'OPEN'`;
      // Çökmüş kaydın silinmesi (8.8 ile aynı kural): sayaçlar medya cascade'inden önce.
      const brake =
        row.status === 'PROCESSING' &&
        (await countOnDelete(ctx, tx, {
          job: JOBS.shareProcess,
          recordId: shareId,
          ownerId: userId,
          openAttempts: row.open_attempts,
        }));
      // Fotoğraf, kopyalar, beğeniler, bildirimler cascade (medya satırları en son, trigger).
      await tx.$executeRaw`DELETE FROM shares WHERE id = ${shareId}::uuid`;
      return brake;
    });
    if (braked) {
      // Yanıt kapatmayı beklemez; yarıda kalırsa kalanları deneme başı freni kapatır.
      void crashClosure(ctx, userId).catch((err: unknown) =>
        request.log.error({ err: errorLogFields(err) }, 'Toplu kapatma tamamlanamadı'),
      );
    }
    return reply.code(204).send();
  });

  // ---------- 13.1 Akış ----------
  app.get('/feed', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const query = parseOrThrow(socialPageQuerySchema, request.query);
    const cursor = timeCursorOf(CURSOR.feed, query.cursor);
    const after = cursor
      ? Prisma.sql`AND (s.created_at, s.id) < (${cursor.at}, ${cursor.id}::uuid)`
      : Prisma.empty;
    // Şema 4.1 "Ana akış": yazarlar = arkadaşlar + ben; listede yalnız READY (sahibinkiler de).
    const rows = await ctx.prisma.$queryRaw<ShareRow[]>`
      WITH authors AS (
        SELECT user_high_id AS id FROM friendships WHERE user_low_id = ${userId}::uuid
        UNION ALL
        SELECT user_low_id FROM friendships WHERE user_high_id = ${userId}::uuid
        UNION ALL
        SELECT ${userId}::uuid
      )
      ${shareSelectSql(userId)}
       WHERE s.status = 'READY' AND s.author_id IN (SELECT id FROM authors)
         AND ${canSeeShareSql(userId)} ${after}
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT ${query.limit + 1}`;
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    let emptyReason: FeedResponse['emptyReason'] = null;
    if (cursor === undefined && page.length === 0) {
      emptyReason =
        (await countVisibleFriends(ctx.prisma, userId)) === 0 ? 'NO_FRIENDS' : 'NO_SHARES';
    }
    return {
      items: await toShares(ctx.prisma, userId, page),
      nextCursor:
        rows.length > query.limit && last
          ? encodeTimeCursor(CURSOR.feed, last.created_at, last.id)
          : null,
      emptyReason,
    } satisfies FeedResponse;
  });

  // ---------- 13.2 / 13.3 Beğeni ----------
  app.put('/shares/:shareId/like', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    assertNoBody(request.body);
    const shareId = pathId(request, 'shareId');
    const now = ctx.clock.now();
    return withTx(ctx.prisma, async (tx) => {
      const share = await lockVisibleReadyShare(tx, userId, shareId);
      if (!share) throw new ApiError('NOT_FOUND');
      const inserted = await tx.$executeRaw`
        INSERT INTO share_likes (share_id, user_id, created_at)
        VALUES (${shareId}::uuid, ${userId}::uuid, ${now})
        ON CONFLICT DO NOTHING`;
      if (inserted > 0 && share.author_id !== userId) {
        await bumpShareLike(tx, shareId, share.author_id, now);
      }
      return {
        liked: true,
        likeCount: await likeCount(tx, userId, shareId),
      } satisfies LikeResponse;
    });
  });

  app.delete('/shares/:shareId/like', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    assertNoBody(request.body);
    const shareId = pathId(request, 'shareId');
    return withTx(ctx.prisma, async (tx) => {
      const share = await lockVisibleReadyShare(tx, userId, shareId);
      if (!share) throw new ApiError('NOT_FOUND');
      const deleted = await tx.$executeRaw`
        DELETE FROM share_likes WHERE share_id = ${shareId}::uuid AND user_id = ${userId}::uuid`;
      if (deleted > 0) await dropShareLikeIfEmpty(tx, shareId, share.author_id);
      return {
        liked: false,
        likeCount: await likeCount(tx, userId, shareId),
      } satisfies LikeResponse;
    });
  });

  // ---------- 13.4 Beğenenler ----------
  app.get('/shares/:shareId/likes', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const shareId = pathId(request, 'shareId');
    const query = parseOrThrow(socialPageQuerySchema, request.query);
    const cursor = timeCursorOf(CURSOR.likes, query.cursor);
    const [share] = await ctx.prisma.$queryRaw<{ author_id: string }[]>`
      SELECT s.author_id FROM shares s WHERE s.id = ${shareId}::uuid AND ${canSeeShareSql(userId)}`;
    if (!share) throw new ApiError('NOT_FOUND');
    const after = cursor
      ? Prisma.sql`AND (l.created_at, l.user_id) < (${cursor.at}, ${cursor.id}::uuid)`
      : Prisma.empty;
    const rows = await ctx.prisma.$queryRaw<(UserRow & { created_at: Date })[]>`
      SELECT lu.id, lu.username, lu.display_name, l.created_at
        FROM share_likes l JOIN users lu ON lu.id = l.user_id
       WHERE l.share_id = ${shareId}::uuid
         AND ${likerVisibleSql(userId, Prisma.sql`${shareId}::uuid`, Prisma.sql`${share.author_id}::uuid`)}
         ${after}
       ORDER BY l.created_at DESC, l.user_id DESC
       LIMIT ${query.limit + 1}`;
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({ user: toSummary(row), likedAt: row.created_at.toISOString() })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeTimeCursor(CURSOR.likes, last.created_at, last.id)
          : null,
    } satisfies LikesResponse;
  });

  // ---------- 14.1 Bildirimler ----------
  app.get('/notifications', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const query = parseOrThrow(socialPageQuerySchema, request.query);
    const cursor = timeCursorOf(CURSOR.notifications, query.cursor);
    const page = await listNotifications(ctx.prisma, userId, ctx.clock.now(), query.limit, cursor);
    return {
      items: page.items,
      nextCursor:
        page.hasMore && page.last
          ? encodeTimeCursor(CURSOR.notifications, page.last.at, page.last.id)
          : null,
    } satisfies NotificationsResponse;
  });

  // ---------- 14.2 Okundu ----------
  app.post('/notifications/read', { config: { auth: 'session' } }, async (request, reply) => {
    const { userId } = sessionOf(request);
    const body = parseOrThrow(notificationsReadRequestSchema, request.body);
    await markRead(ctx.prisma, userId, ctx.clock.now(), body);
    return reply.code(204).send();
  });
}
