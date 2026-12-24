// K7 uçları (kişiler): 6.8 rozetler, 7.1-7.11 kullanıcılar ve arkadaşlık, 15.2-15.4 engelleme.
// Bütün uçlar oturumludur. Bakana görünmeyen kişi her uçta `404`'tür (1.7); yanıtlarda yalnız
// `UserSummary` (id, kullanıcı adı, görünen ad) döner, e-posta hiçbir yerde yoktur.
import {
  BADGE_COUNT_CAP,
  PAGINATION,
  socialPageQuerySchema,
  targetUserRequestSchema,
  userSearchQuerySchema,
  uuidSchema,
  type AcceptFriendRequestResponse,
  type BadgesResponse,
  type BlockResponse,
  type BlocksResponse,
  type FriendsResponse,
  type IncomingRequestsResponse,
  type OutgoingRequestsResponse,
  type UserProfileResponse,
  type UserSearchResponse,
} from '@kombin/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthSession } from '../auth/session.ts';
import type { AppContext } from '../context.ts';
import { Prisma } from '../db.ts';
import { ApiError, assertNoBody, parseOrThrow } from '../errors.ts';
import {
  decodeKeyCursor,
  decodeTimeCursor,
  encodeKeyCursor,
  encodeTimeCursor,
  type TimeCursor,
} from '../lib/cursor.ts';
import { countVisibleOpenCases } from '../moderation/visibility.ts';
import { RULES } from '../rate-limit/rules.ts';
import {
  areFriends,
  blockedSql,
  findVisibleUser,
  friendCanSeeShareSql,
  relationshipsOf,
  sampleAccountSql,
  toSummary,
  uuidParam,
  type UserRow,
} from '../social/access.ts';
import {
  block,
  resolveFriendRequest,
  sendFriendRequest,
  unblock,
  unfriend,
  withdrawFriendRequest,
} from '../social/friends.ts';
import { countUnreadNotifications } from '../social/notifications.ts';
import { shareSelectSql, toShares, type ShareRow } from '../social/shares.ts';

export function sessionOf(request: FastifyRequest): AuthSession {
  if (!request.auth) throw new ApiError('UNAUTHORIZED');
  return request.auth;
}

/** Yol parametresindeki kimlik: biçimsizse kaynak yok sayılır (`404`, 1.7). */
export function pathId(request: FastifyRequest, name: string): string {
  const value = (request.params as Record<string, unknown>)[name];
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) throw new ApiError('NOT_FOUND');
  return parsed.data;
}

export function timeCursorOf(prefix: string, cursor: string | undefined): TimeCursor | undefined {
  if (cursor === undefined) return undefined;
  const decoded = decodeTimeCursor(prefix, cursor);
  if (!decoded) throw new ApiError('INVALID_CURSOR');
  return decoded;
}

const USERNAME_PREFIX = /^[a-z0-9_]+$/;

const CURSOR = {
  profileShares: 'p1',
  friends: 'f1',
  incoming: 'i1',
  outgoing: 'o1',
  blocks: 'b1',
} as const;

export async function socialRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  // ---------- 6.8 Rozetler ----------
  app.get('/badges', { config: { auth: 'session' } }, async (request) => {
    const { userId, role } = sessionOf(request);
    const now = ctx.clock.now();
    const [pending] = await ctx.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM friend_requests r JOIN users su ON su.id = r.sender_id
       WHERE r.recipient_id = ${userId}::uuid AND r.status = 'PENDING' AND su.suspended_at IS NULL
         AND NOT ${blockedSql(uuidParam(userId), Prisma.sql`su.id`)}`;
    return {
      pendingFriendRequests: pending?.n ?? 0,
      unreadNotifications: await countUnreadNotifications(ctx.prisma, userId, now, BADGE_COUNT_CAP),
      openModerationCases: await countVisibleOpenCases(ctx.prisma, userId, role, BADGE_COUNT_CAP),
    } satisfies BadgesResponse;
  });

  // ---------- 7.1 Kullanıcı arama (örnek hesaplar hiç çıkmaz, karar 49) ----------
  app.get('/users/search', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const { q } = parseOrThrow(userSearchQuerySchema, request.query);
    await ctx.limiter.consume(RULES.userSearchMin, userId);
    await ctx.limiter.consume(RULES.userSearchDay, userId);
    const prefix = q.toLowerCase();
    if (!USERNAME_PREFIX.test(prefix)) return { items: [] } satisfies UserSearchResponse;
    const rows = await ctx.prisma.$queryRaw<UserRow[]>`
      SELECT u.id, u.username, u.display_name FROM users u
       WHERE u.username_key >= ${prefix} AND u.username_key < ${`${prefix}~`}
         AND u.id <> ${userId}::uuid
         AND u.email_verified_at IS NOT NULL AND u.suspended_at IS NULL
         AND NOT ${blockedSql(uuidParam(userId), Prisma.sql`u.id`)}
         AND NOT ${sampleAccountSql(Prisma.sql`u`)}
       ORDER BY u.username_key
       LIMIT ${PAGINATION.userSearchMaxResults}`;
    const relationships = await relationshipsOf(
      ctx.prisma,
      userId,
      rows.map((r) => r.id),
    );
    return {
      items: rows.map((row) => ({
        user: toSummary(row),
        relationship: relationships.get(row.id)!,
      })),
    } satisfies UserSearchResponse;
  });

  // ---------- 7.2 Profil ----------
  app.get('/users/:userId', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const target = await findVisibleUser(ctx.prisma, userId, pathId(request, 'userId'));
    if (!target) throw new ApiError('NOT_FOUND');
    const isMe = target.id === userId;
    const relationship = isMe
      ? { status: 'NONE' as const, requestId: null }
      : (await relationshipsOf(ctx.prisma, userId, [target.id])).get(target.id)!;
    return { user: toSummary(target), relationship, isMe } satisfies UserProfileResponse;
  });

  // ---------- 7.3 Profil ızgarası ----------
  app.get('/users/:userId/shares', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const targetId = pathId(request, 'userId');
    const query = parseOrThrow(socialPageQuerySchema, request.query);
    const cursor = timeCursorOf(CURSOR.profileShares, query.cursor);
    const target = await findVisibleUser(ctx.prisma, userId, targetId);
    if (!target) throw new ApiError('NOT_FOUND');
    const isMe = target.id === userId;
    if (!isMe && !(await areFriends(ctx.prisma, userId, target.id))) {
      throw new ApiError('NOT_FRIENDS');
    }
    const after = cursor
      ? Prisma.sql`AND (s.created_at, s.id) < (${cursor.at}, ${cursor.id}::uuid)`
      : Prisma.empty;
    const visible = isMe ? Prisma.sql`TRUE` : friendCanSeeShareSql(userId);
    const rows = await ctx.prisma.$queryRaw<ShareRow[]>`
      ${shareSelectSql(userId)}
       WHERE s.author_id = ${target.id}::uuid AND s.status = 'READY' AND ${visible} ${after}
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT ${query.limit + 1}`;
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: await toShares(ctx.prisma, userId, page),
      nextCursor:
        rows.length > query.limit && last
          ? encodeTimeCursor(CURSOR.profileShares, last.created_at, last.id)
          : null,
    };
  });

  // ---------- 7.4 Arkadaşlar ----------
  app.get('/friends', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const query = parseOrThrow(socialPageQuerySchema, request.query);
    let after = Prisma.empty;
    if (query.cursor !== undefined) {
      const cursor = decodeKeyCursor(CURSOR.friends, query.cursor);
      if (!cursor) throw new ApiError('INVALID_CURSOR');
      after = Prisma.sql`AND (u.display_name COLLATE "tr-TR-x-icu", u.id)
                            > (${cursor.key} COLLATE "tr-TR-x-icu", ${cursor.id}::uuid)`;
    }
    // Kişi kümesi `Me.friendCount` (6.1) ile aynı: askıdaki arkadaşlar görünmez.
    const rows = await ctx.prisma.$queryRaw<(UserRow & { since: Date })[]>`
      SELECT u.id, u.username, u.display_name, f.since FROM (
        SELECT user_high_id AS id, created_at AS since FROM friendships WHERE user_low_id = ${userId}::uuid
        UNION ALL
        SELECT user_low_id, created_at FROM friendships WHERE user_high_id = ${userId}::uuid
      ) f JOIN users u ON u.id = f.id
      WHERE u.suspended_at IS NULL ${after}
      ORDER BY u.display_name COLLATE "tr-TR-x-icu", u.id
      LIMIT ${query.limit + 1}`;
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({ user: toSummary(row), since: row.since.toISOString() })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeKeyCursor(CURSOR.friends, last.display_name, last.id)
          : null,
    } satisfies FriendsResponse;
  });

  // ---------- 7.5 Arkadaşlıktan çıkarma ----------
  app.delete('/friends/:userId', { config: { auth: 'session' } }, async (request, reply) => {
    const { userId } = sessionOf(request);
    assertNoBody(request.body);
    await unfriend(ctx, userId, pathId(request, 'userId'));
    return reply.code(204).send();
  });

  // ---------- 7.6 / 7.7 Bekleyen istekler ----------
  const requestList = async (request: FastifyRequest, direction: 'incoming' | 'outgoing') => {
    const { userId } = sessionOf(request);
    const query = parseOrThrow(socialPageQuerySchema, request.query);
    const prefix = direction === 'incoming' ? CURSOR.incoming : CURSOR.outgoing;
    const cursor = timeCursorOf(prefix, query.cursor);
    const after = cursor
      ? Prisma.sql`AND (r.created_at, r.id) < (${cursor.at}, ${cursor.id}::uuid)`
      : Prisma.empty;
    const [mine, other] =
      direction === 'incoming'
        ? [Prisma.sql`r.recipient_id`, Prisma.sql`r.sender_id`]
        : [Prisma.sql`r.sender_id`, Prisma.sql`r.recipient_id`];
    const rows = await ctx.prisma.$queryRaw<(UserRow & { request_id: string; created_at: Date })[]>`
      SELECT r.id AS request_id, r.created_at, u.id, u.username, u.display_name
        FROM friend_requests r JOIN users u ON u.id = ${other}
       WHERE ${mine} = ${userId}::uuid AND r.status = 'PENDING' AND u.suspended_at IS NULL
         AND NOT ${blockedSql(uuidParam(userId), Prisma.sql`u.id`)} ${after}
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT ${query.limit + 1}`;
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      page,
      nextCursor:
        rows.length > query.limit && last
          ? encodeTimeCursor(prefix, last.created_at, last.request_id)
          : null,
    };
  };

  app.get('/friend-requests/incoming', { config: { auth: 'session' } }, async (request) => {
    const { page, nextCursor } = await requestList(request, 'incoming');
    return {
      items: page.map((row) => ({
        id: row.request_id,
        sender: toSummary(row),
        createdAt: row.created_at.toISOString(),
      })),
      nextCursor,
    } satisfies IncomingRequestsResponse;
  });

  app.get('/friend-requests/outgoing', { config: { auth: 'session' } }, async (request) => {
    const { page, nextCursor } = await requestList(request, 'outgoing');
    return {
      items: page.map((row) => ({
        id: row.request_id,
        recipient: toSummary(row),
        createdAt: row.created_at.toISOString(),
      })),
      nextCursor,
    } satisfies OutgoingRequestsResponse;
  });

  // ---------- 7.8 İstek gönderme ----------
  app.post('/friend-requests', { config: { auth: 'session' } }, async (request, reply) => {
    const { userId } = sessionOf(request);
    const body = parseOrThrow(targetUserRequestSchema, request.body);
    const result = await sendFriendRequest(ctx, userId, body.userId);
    return reply.code(result.status).send(result.body);
  });

  // ---------- 7.9 Geri çekme ----------
  app.delete(
    '/friend-requests/:requestId',
    { config: { auth: 'session' } },
    async (request, reply) => {
      const { userId } = sessionOf(request);
      assertNoBody(request.body);
      await withdrawFriendRequest(ctx, userId, pathId(request, 'requestId'));
      return reply.code(204).send();
    },
  );

  // ---------- 7.10 Kabul ----------
  app.post(
    '/friend-requests/:requestId/accept',
    { config: { auth: 'session' } },
    async (request) => {
      const { userId } = sessionOf(request);
      assertNoBody(request.body);
      const friend = await resolveFriendRequest(
        ctx,
        userId,
        pathId(request, 'requestId'),
        'ACCEPTED',
      );
      return { friend: friend! } satisfies AcceptFriendRequestResponse;
    },
  );

  // ---------- 7.11 Ret ----------
  app.post(
    '/friend-requests/:requestId/reject',
    { config: { auth: 'session' } },
    async (request, reply) => {
      const { userId } = sessionOf(request);
      assertNoBody(request.body);
      await resolveFriendRequest(ctx, userId, pathId(request, 'requestId'), 'REJECTED');
      return reply.code(204).send();
    },
  );

  // ---------- 15.2 Engelleme ----------
  app.post('/blocks', { config: { auth: 'session' } }, async (request, reply) => {
    const { userId } = sessionOf(request);
    const body = parseOrThrow(targetUserRequestSchema, request.body);
    const result = await block(ctx, userId, body.userId);
    return reply
      .code(result.created ? 201 : 200)
      .send({ blocked: result.user } satisfies BlockResponse);
  });

  // ---------- 15.3 Engeli kaldırma ----------
  app.delete('/blocks/:userId', { config: { auth: 'session' } }, async (request, reply) => {
    const { userId } = sessionOf(request);
    assertNoBody(request.body);
    await unblock(ctx, userId, pathId(request, 'userId'));
    return reply.code(204).send();
  });

  // ---------- 15.4 Engellediklerim ----------
  app.get('/blocks', { config: { auth: 'session' } }, async (request) => {
    const { userId } = sessionOf(request);
    const query = parseOrThrow(socialPageQuerySchema, request.query);
    const cursor = timeCursorOf(CURSOR.blocks, query.cursor);
    const after = cursor
      ? Prisma.sql`AND (b.created_at, b.blocked_id) < (${cursor.at}, ${cursor.id}::uuid)`
      : Prisma.empty;
    const rows = await ctx.prisma.$queryRaw<(UserRow & { created_at: Date })[]>`
      SELECT u.id, u.username, u.display_name, b.created_at
        FROM user_blocks b JOIN users u ON u.id = b.blocked_id
       WHERE b.blocker_id = ${userId}::uuid ${after}
       ORDER BY b.created_at DESC, b.blocked_id DESC
       LIMIT ${query.limit + 1}`;
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        user: toSummary(row),
        blockedAt: row.created_at.toISOString(),
      })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeTimeCursor(CURSOR.blocks, last.created_at, last.id)
          : null,
    } satisfies BlocksResponse;
  });
}
