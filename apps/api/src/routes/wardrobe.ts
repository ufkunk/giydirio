// Bölüm 8: gardırop. Yalnız sahibin parçaları; başkasının parçası her uçta `404` (moderatör dahil).
// Dosyalı uçlar (8.1, 8.10) ve gövdesiz 8.11 ayrı bir kapsamda kayıtlıdır: orada Fastify gövdeyi
// okumaz (boş ayrıştırıcı), çünkü sözleşme sınırları, kotayı ve kapasiteyi gövdeden ÖNCE denetler.
import {
  bulkUpdateRequestSchema,
  duplicateCheckRequestSchema,
  META_LIMITS,
  updateWardrobeItemRequestSchema,
  UUID_V4_PATTERN,
  wardrobeListQuerySchema,
  type BulkUpdateRequest,
  type DuplicateCheckResponse,
  type WardrobeStatsResponse,
} from '@kombin/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.ts';
import type { Prisma, Tx } from '../db.ts';
import { ApiError, assertNoBody, errorLogFields, parseOrThrow } from '../errors.ts';
import { withTx } from '../lib/tx.ts';
import { handleCleanupFailure, handleCutoutUpload } from '../wardrobe/cutout.ts';
import { countOnDelete, itemAttempt } from '../wardrobe/deleted-crash.ts';
import {
  computeTagged,
  decodeCursor,
  encodeCursor,
  findOwnItem,
  ITEM_INCLUDE,
  toWardrobeItem,
} from '../wardrobe/items.ts';
import { crashClosure } from '../wardrobe/transitions.ts';
import { handleUpload } from '../wardrobe/upload.ts';

function userOf(request: FastifyRequest): string {
  if (!request.auth) throw new ApiError('UNAUTHORIZED');
  return request.auth.userId;
}

/** Yol kimliği küçük harfli UUID v4 değilse `404` (var olup olmadığı belli edilmez; 1.6). */
function itemIdOf(request: FastifyRequest): string {
  const { itemId } = request.params as { itemId: string };
  if (!UUID_V4_PATTERN.test(itemId)) throw new ApiError('NOT_FOUND');
  return itemId;
}

/** 8.8 adım 2'deki yeniden denetim başarısız: transaction baştan (en çok 2 yeniden deneme). */
class DeleteRetry extends Error {}
const DELETE_MAX_ATTEMPTS = 3;

/** 8.8 adım 0: yalnız bu parçayı içeren giydiklerim kayıtları. */
async function soleWearLogs(db: Tx | AppContext['prisma'], userId: string, itemId: string) {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT wl.id FROM wear_logs wl
      JOIN wear_log_items wli ON wli.wear_log_id = wl.id AND wli.wardrobe_item_id = ${itemId}::uuid
     WHERE wl.user_id = ${userId}::uuid
       AND NOT EXISTS (SELECT 1 FROM wear_log_items o
                        WHERE o.wear_log_id = wl.id AND o.wardrobe_item_id <> ${itemId}::uuid)
     ORDER BY wl.id`;
  return rows.map((row) => row.id);
}

function applyTagChange<T extends string>(
  current: readonly T[],
  change: { mode: 'ADD' | 'REMOVE' | 'REPLACE'; values: readonly T[] } | undefined,
): T[] {
  if (!change) return [...current];
  if (change.mode === 'REPLACE') return [...change.values];
  if (change.mode === 'ADD')
    return [...current, ...change.values.filter((v) => !current.includes(v))];
  return current.filter((v) => !change.values.includes(v));
}

function bulkData(
  item: Prisma.WardrobeItemGetPayload<object>,
  changes: BulkUpdateRequest['changes'],
  now: Date,
): Prisma.WardrobeItemUpdateInput {
  const category = changes.category ?? item.category;
  const colors = changes.colors ?? item.colors;
  const seasons = applyTagChange(item.seasons, changes.seasons);
  const activities = applyTagChange(item.activities, changes.activities);
  return {
    category,
    colors,
    seasons,
    activities,
    ...(changes.isDirty === undefined ? {} : { isDirty: changes.isDirty }),
    isTagged: computeTagged({ category, colors, seasons }),
    updatedAt: now,
  };
}

export async function wardrobeRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  // ---------- Dosyalı ve gövdesiz uçlar: gövde uçta, sınırlardan sonra okunur ----------
  await app.register(async (raw) => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser('*', (_request, _payload, done) => done(null, undefined));
    // Yanıt gövde tam okunmadan dönüyorsa (gövdeden önceki ret, akışı kesilen 413) bağlantı kapanır:
    // Node okunmayan gövdeyi bağlantıyı yeniden kullanmak için sonuna kadar okumaya çalışmasın
    // (parçalı aktarımda sonsuz olabilir). `complete` light-my-request'te yoktur (`undefined`).
    raw.addHook('onSend', (request, reply, payload, done) => {
      if (request.raw.complete === false) void reply.header('connection', 'close');
      done(null, payload);
    });

    // 8.1
    raw.post('/wardrobe/items', { config: { auth: 'session' } }, async (request, reply) =>
      handleUpload(ctx, request, reply, userOf(request)),
    );
    // 8.10
    raw.put(
      '/wardrobe/items/:itemId/cutout',
      { config: { auth: 'session' } },
      async (request, reply) => handleCutoutUpload(ctx, request, reply, userOf(request)),
    );
    // 8.11
    raw.post(
      '/wardrobe/items/:itemId/cleanup-failure',
      { config: { auth: 'session' } },
      async (request, reply) => handleCleanupFailure(ctx, request, reply, userOf(request)),
    );
  });

  // 8.2
  app.post('/wardrobe/items/duplicate-check', { config: { auth: 'session' } }, async (request) => {
    const userId = userOf(request);
    const body = parseOrThrow(duplicateCheckRequestSchema, request.body);
    const hashes = [...new Set(body.sourceHashes)];
    const rows = await ctx.prisma.wardrobeItem.findMany({
      where: {
        ownerId: userId,
        status: { not: 'FAILED' },
        sourceHash: { in: hashes.map((h) => new Uint8Array(Buffer.from(h, 'hex'))) },
      },
      select: { sourceHash: true },
    });
    const found = new Set(rows.map((r) => Buffer.from(r.sourceHash!).toString('hex')));
    return { existing: hashes.filter((h) => found.has(h)) } satisfies DuplicateCheckResponse;
  });

  // 8.3
  app.get('/wardrobe/items', { config: { auth: 'session' } }, async (request) => {
    const userId = userOf(request);
    const query = parseOrThrow(wardrobeListQuerySchema, request.query);
    const order: Prisma.WardrobeItemOrderByWithRelationInput[] = [
      { createdAt: 'desc' },
      { id: 'desc' },
    ];
    if (query.ids) {
      // Yükleme yoklaması: diğer süzgeçler ve sayfalama yok sayılır (FAILED dahil).
      const rows = await ctx.prisma.wardrobeItem.findMany({
        where: { ownerId: userId, id: { in: query.ids.map((id) => id.toLowerCase()) } },
        include: ITEM_INCLUDE,
        orderBy: order,
      });
      return { items: rows.map(toWardrobeItem), nextCursor: null };
    }
    const where: Prisma.WardrobeItemWhereInput = {
      ownerId: userId,
      status: { in: query.status ?? ['PROCESSING', 'READY'] },
      ...(query.category ? { category: { in: query.category } } : {}),
      ...(query.color ? { colors: { has: query.color } } : {}),
      ...(query.season ? { seasons: { has: query.season } } : {}),
      ...(query.dirty === undefined ? {} : { isDirty: query.dirty }),
      ...(query.tagged === undefined ? {} : { isTagged: query.tagged }),
    };
    if (query.cursor !== undefined) {
      const cursor = decodeCursor(query.cursor);
      if (!cursor) throw new ApiError('INVALID_CURSOR');
      where.OR = [
        { createdAt: { lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { lt: cursor.id } },
      ];
    }
    const rows = await ctx.prisma.wardrobeItem.findMany({
      where,
      include: ITEM_INCLUDE,
      orderBy: order,
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map(toWardrobeItem),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
    };
  });

  // 8.4
  app.get('/wardrobe/items/:itemId', { config: { auth: 'session' } }, async (request) => {
    const row = await findOwnItem(ctx.prisma, userOf(request), itemIdOf(request));
    if (!row) throw new ApiError('NOT_FOUND');
    return { item: toWardrobeItem(row) };
  });

  // 8.5: FAILED → 404; preferredView yalnız READY'de (PROCESSING → istek bütünüyle 409).
  app.patch('/wardrobe/items/:itemId', { config: { auth: 'session' } }, async (request) => {
    const userId = userOf(request);
    const itemId = itemIdOf(request);
    const body = parseOrThrow(updateWardrobeItemRequestSchema, request.body);
    await withTx(ctx.prisma, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM wardrobe_items
         WHERE id = ${itemId}::uuid AND owner_id = ${userId}::uuid FOR UPDATE`;
      if (locked.length === 0) throw new ApiError('NOT_FOUND');
      const item = await tx.wardrobeItem.findUniqueOrThrow({ where: { id: itemId } });
      if (item.status === 'FAILED') throw new ApiError('NOT_FOUND');
      if (body.preferredView !== undefined && item.status !== 'READY') {
        throw new ApiError('ITEM_STILL_PROCESSING');
      }
      const category = body.category ?? item.category;
      const colors = body.colors ?? item.colors;
      const seasons = body.seasons ?? item.seasons;
      await tx.wardrobeItem.update({
        where: { id: itemId },
        data: {
          ...body,
          isTagged: computeTagged({ category, colors, seasons }),
          updatedAt: ctx.clock.now(),
        },
      });
    });
    const row = await findOwnItem(ctx.prisma, userId, itemId);
    if (!row) throw new ApiError('NOT_FOUND');
    return { item: toWardrobeItem(row) };
  });

  // 8.6: atomik; biri yoksa, başkasınınsa veya FAILED ise hiçbiri değişmez.
  app.post('/wardrobe/items/bulk-update', { config: { auth: 'session' } }, async (request) => {
    const userId = userOf(request);
    const body = parseOrThrow(bulkUpdateRequestSchema, request.body);
    const ids = body.itemIds.map((id) => id.toLowerCase());
    const updated = await withTx(ctx.prisma, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM wardrobe_items
         WHERE id = ANY(${ids}::uuid[]) AND owner_id = ${userId}::uuid AND status <> 'FAILED'
         ORDER BY id FOR UPDATE`;
      const found = new Set(locked.map((row) => row.id));
      const missing = ids.filter((id) => !found.has(id));
      if (missing.length > 0) throw new ApiError('NOT_FOUND', { itemIds: missing });
      const items = await tx.wardrobeItem.findMany({ where: { id: { in: ids } } });
      const now = ctx.clock.now();
      for (const item of items) {
        await tx.wardrobeItem.update({
          where: { id: item.id },
          data: bulkData(item, body.changes, now),
        });
      }
      return items.length;
    });
    const rows = await ctx.prisma.wardrobeItem.findMany({
      where: { ownerId: userId, id: { in: ids } },
      include: ITEM_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return { updated, items: rows.map(toWardrobeItem) };
  });

  // 8.7
  app.post('/wardrobe/items/mark-all-clean', { config: { auth: 'session' } }, async (request) => {
    const userId = userOf(request);
    assertNoBody(request.body); // "Gövde yok" (1.5)
    const result = await ctx.prisma.wardrobeItem.updateMany({
      where: { ownerId: userId, isDirty: true, status: { not: 'FAILED' } },
      data: { isDirty: false, updatedAt: ctx.clock.now() },
    });
    return { updated: result.count };
  });

  // 8.8: tek transaction, 1.10 kilit sırası (paylaşımlar → parça → geri bildirim → giydiklerim →
  // en son parça; medya cascade ve trigger son adım). Durum 404 sebebi değildir.
  app.delete('/wardrobe/items/:itemId', { config: { auth: 'session' } }, async (request, reply) => {
    const userId = userOf(request);
    assertNoBody(request.body);
    const itemId = itemIdOf(request);
    for (let attempt = 1; ; attempt++) {
      const wearLogs = await soleWearLogs(ctx.prisma, userId, itemId);
      try {
        const braked = await withTx(ctx.prisma, async (tx) => {
          if (wearLogs.length > 0) {
            await tx.$queryRaw`
              SELECT id FROM shares WHERE wear_log_id = ANY(${wearLogs}::uuid[]) ORDER BY id FOR UPDATE`;
          }
          const [locked] = await tx.$queryRaw<
            {
              status: string;
              open_attempts: number;
              cleanup_status: string | null;
              cutout_open_attempts: number;
            }[]
          >`
            SELECT status::text AS status, open_attempts, cleanup_status::text AS cleanup_status,
                   cutout_open_attempts
              FROM wardrobe_items
             WHERE id = ${itemId}::uuid AND owner_id = ${userId}::uuid FOR UPDATE`;
          if (!locked) throw new ApiError('NOT_FOUND');
          const again = await soleWearLogs(tx, userId, itemId);
          if (again.some((id) => !wearLogs.includes(id))) {
            // Yeni kayıt paylaşıma bağlıysa kilitlenmemiş paylaşım var: baştan.
            const shared = await tx.$queryRaw<{ id: string }[]>`
              SELECT id FROM shares WHERE wear_log_id = ANY(${again}::uuid[])
                AND NOT (wear_log_id = ANY(${wearLogs}::uuid[]))`;
            if (shared.length > 0) throw new DeleteRetry();
          }
          await tx.$executeRaw`
            DELETE FROM outfit_feedback WHERE id IN (
              SELECT feedback_id FROM outfit_feedback_items WHERE wardrobe_item_id = ${itemId}::uuid)`;
          if (again.length > 0) {
            await tx.$executeRaw`DELETE FROM wear_logs WHERE id = ANY(${again}::uuid[])`;
          }
          // Çökmüş kaydın silinmesi: sayaçlar medya cascade'inden önce (1.10).
          const attempt = itemAttempt(locked);
          const brake =
            attempt !== null &&
            (await countOnDelete(ctx, tx, { ...attempt, recordId: itemId, ownerId: userId }));
          await tx.$executeRaw`DELETE FROM wardrobe_items WHERE id = ${itemId}::uuid`;
          return brake;
        });
        if (braked) {
          // Yanıt kapatmayı beklemez; yarıda kalırsa kalanları deneme başı freni kapatır.
          void crashClosure(ctx, userId).catch((err: unknown) =>
            request.log.error({ err: errorLogFields(err) }, 'Toplu kapatma tamamlanamadı'),
          );
        }
        return reply.code(204).send();
      } catch (err) {
        if (!(err instanceof DeleteRetry)) throw err;
        if (attempt >= DELETE_MAX_ATTEMPTS) throw new ApiError('INTERNAL_ERROR');
      }
    }
  });

  // 8.9
  app.get('/wardrobe/stats', { config: { auth: 'session' } }, async (request) => {
    const userId = userOf(request);
    const rows = await ctx.prisma.$queryRaw<Omit<WardrobeStatsResponse, 'limit'>[]>`
      SELECT count(*) FILTER (WHERE status <> 'FAILED')::int AS total,
             count(*) FILTER (WHERE status <> 'FAILED' AND NOT is_tagged)::int AS untagged,
             count(*) FILTER (WHERE status <> 'FAILED' AND is_dirty)::int AS dirty,
             count(*) FILTER (WHERE status = 'PROCESSING')::int AS processing,
             count(*) FILTER (WHERE status = 'FAILED')::int AS failed
        FROM wardrobe_items WHERE owner_id = ${userId}::uuid`;
    const stats = rows[0] ?? { total: 0, untagged: 0, dirty: 0, processing: 0, failed: 0 };
    return { ...stats, limit: META_LIMITS.wardrobeItems } satisfies WardrobeStatsResponse;
  });
}
