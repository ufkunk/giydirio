// K6 uçları: 10.1 hava, 11.1-11.4 öneri ve geri bildirim, 12.1-12.2 "Giydiklerim". Bütün uçlar
// oturumludur; yalnız oturum sahibinin parçaları ve kayıtları okunur/yazılır (başkasınınki `404`).
import {
  findCity,
  likedOutfitsQuerySchema,
  outfitFeedbackRequestSchema,
  outfitKeySchema,
  suggestionsRequestSchema,
  wearLogRequestSchema,
  wearLogsQuerySchema,
  weatherRequestSchema,
  type LikedOutfit,
  type OutfitFeedbackResponse,
  type WeatherResponse,
  type WearLogResponse,
} from '@kombin/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { locationConsentOf } from '../auth/me.ts';
import { isKnownTimeZone, todayIn } from '../auth/dates.ts';
import type { AppContext } from '../context.ts';
import { Prisma } from '../db.ts';
import { ApiError, assertNoBody, parseOrThrow } from '../errors.ts';
import { LOCATION_CONSENT_TEXT_VERSION, WEATHER_ATTRIBUTION } from '../legal/documents.ts';
import { decodeTimeCursor, encodeTimeCursor } from '../lib/cursor.ts';
import { withTx } from '../lib/tx.ts';
import { bySlot, lockOutfitItems, outfitKey, toOutfitItem } from '../outfits/outfit.ts';
import { suggest } from '../outfits/suggest.ts';
import { loadWearLogs } from '../outfits/wear-logs.ts';
import { RULES } from '../rate-limit/rules.ts';
import { ITEM_INCLUDE } from '../wardrobe/items.ts';
import { summarizeDay } from '../weather/summary.ts';

function userOf(request: FastifyRequest): string {
  if (!request.auth) throw new ApiError('UNAUTHORIZED');
  return request.auth.userId;
}

function requireTimeZone(timeZone: string): void {
  if (!isKnownTimeZone(timeZone)) throw new ApiError('INVALID_TIME_ZONE');
}

const LIKED_CURSOR = 'l1';
const WEAR_LOG_CURSOR = 'g1';

export async function outfitRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  // ---------- 10.1 Hava ----------
  // Konum yalnız gövdede; hiçbir log satırına, hata ayrıntısına veya veritabanına yazılmaz (1.12).
  app.post('/weather', { config: { auth: 'session' } }, async (request) => {
    const userId = userOf(request);
    const body = parseOrThrow(weatherRequestSchema, request.body);
    requireTimeZone(body.timeZone);
    let coords: { lat: number; lon: number };
    if (body.location) {
      const consent = await locationConsentOf(ctx.prisma, userId);
      if (
        consent.status !== 'GRANTED' ||
        (consent.textVersion ?? 0) < LOCATION_CONSENT_TEXT_VERSION
      ) {
        throw new ApiError('LOCATION_CONSENT_REQUIRED');
      }
      coords = body.location;
    } else {
      const city = findCity(body.cityId!);
      if (!city) throw new ApiError('UNKNOWN_CITY');
      coords = city;
    }
    await ctx.limiter.consume(RULES.weatherUserHour, userId);
    const { forecast, fetchedAt } = await ctx.weather.forecast(coords.lat, coords.lon);
    const day = summarizeDay(forecast, body.timeZone, ctx.clock.now());
    return {
      weather: {
        ...day,
        timeZone: body.timeZone,
        source: body.location ? 'LOCATION' : 'CITY',
        cityId: body.location ? null : body.cityId!,
        fetchedAt: fetchedAt.toISOString(),
        attribution: WEATHER_ATTRIBUTION,
      },
    } satisfies WeatherResponse;
  });

  // ---------- 11.1 Öneri ----------
  app.post('/suggestions', { config: { auth: 'session' } }, async (request) => {
    const userId = userOf(request);
    const body = parseOrThrow(suggestionsRequestSchema, request.body);
    requireTimeZone(body.timeZone);
    return suggest(ctx, userId, body);
  });

  // ---------- 11.2 Geri bildirim ----------
  app.put('/outfit-feedback', { config: { auth: 'session' } }, async (request) => {
    const userId = userOf(request);
    const body = parseOrThrow(outfitFeedbackRequestSchema, request.body);
    const now = ctx.clock.now();
    const key = await withTx(ctx.prisma, async (tx) => {
      const rows = await lockOutfitItems(tx, userId, body.itemIds);
      const hex = outfitKey(rows.map((r) => ({ id: r.id, category: r.category! }))).toString('hex');
      // Aynı karar yinelenirse `updated_at` değişmez (idempotent; "Beğenmedim" kilidi uzamaz).
      const [feedback] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO outfit_feedback (user_id, outfit_key, verdict, created_at, updated_at)
        VALUES (${userId}::uuid, decode(${hex}, 'hex'), ${body.verdict}::"OutfitVerdict", ${now}, ${now})
        ON CONFLICT (user_id, outfit_key) DO UPDATE
          SET updated_at = CASE WHEN outfit_feedback.verdict = EXCLUDED.verdict
                                THEN outfit_feedback.updated_at ELSE EXCLUDED.updated_at END,
              verdict = EXCLUDED.verdict
        RETURNING id`;
      await tx.$executeRaw`DELETE FROM outfit_feedback_items WHERE feedback_id = ${feedback!.id}::uuid`;
      await tx.outfitFeedbackItem.createMany({
        data: rows.map((r) => ({
          feedbackId: feedback!.id,
          wardrobeItemId: r.id,
          slot: r.category!,
        })),
      });
      return hex;
    });
    return { outfitKey: key, verdict: body.verdict } satisfies OutfitFeedbackResponse;
  });

  // ---------- 11.3 Geri bildirimi kaldırma ----------
  app.delete(
    '/outfit-feedback/:outfitKey',
    { config: { auth: 'session' } },
    async (request, reply) => {
      const userId = userOf(request);
      assertNoBody(request.body); // "Gövde yok" (1.5)
      const { outfitKey: key } = request.params as { outfitKey: string };
      if (!outfitKeySchema.safeParse(key).success) throw new ApiError('NOT_FOUND');
      await ctx.prisma.$executeRaw`
        DELETE FROM outfit_feedback WHERE user_id = ${userId}::uuid AND outfit_key = decode(${key}, 'hex')`;
      return reply.code(204).send();
    },
  );

  // ---------- 11.4 Beğendiğim kombinler ----------
  app.get('/outfit-feedback/liked', { config: { auth: 'session' } }, async (request) => {
    const userId = userOf(request);
    const query = parseOrThrow(likedOutfitsQuerySchema, request.query);
    let cursorFilter = Prisma.empty;
    if (query.cursor !== undefined) {
      const cursor = decodeTimeCursor(LIKED_CURSOR, query.cursor);
      if (!cursor) throw new ApiError('INVALID_CURSOR');
      cursorFilter = Prisma.sql`AND (updated_at, id) < (${cursor.at}, ${cursor.id}::uuid)`;
    }
    const rows = await ctx.prisma.$queryRaw<{ id: string; key: string; updated_at: Date }[]>`
      SELECT id, encode(outfit_key, 'hex') AS key, updated_at FROM outfit_feedback
       WHERE user_id = ${userId}::uuid AND verdict = 'LIKE' ${cursorFilter}
       ORDER BY updated_at DESC, id DESC
       LIMIT ${query.limit + 1}`;
    const page = rows.slice(0, query.limit);
    const items = await ctx.prisma.outfitFeedbackItem.findMany({
      where: { feedbackId: { in: page.map((r) => r.id) } },
      include: { wardrobeItem: { include: ITEM_INCLUDE } },
    });
    const last = page.at(-1);
    return {
      items: page.map((row): LikedOutfit => ({
        outfitKey: row.key,
        items: items
          .filter((i) => i.feedbackId === row.id)
          .map((i) => toOutfitItem(i.wardrobeItem, i.slot))
          .sort(bySlot),
        likedAt: row.updated_at.toISOString(),
      })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeTimeCursor(LIKED_CURSOR, last.updated_at, last.id)
          : null,
    };
  });

  // ---------- 12.1 "Bunu giydim" ----------
  app.post('/wear-logs', { config: { auth: 'session' } }, async (request, reply) => {
    const userId = userOf(request);
    const body = parseOrThrow(wearLogRequestSchema, request.body);
    requireTimeZone(body.timeZone);
    const now = ctx.clock.now();
    const localDate = todayIn(body.timeZone, now);
    const c = body.conditions;
    const tempMaxC = c.type === 'WEATHER' ? Math.round(c.tempMaxC * 10) / 10 : null;
    const precipitation = c.type === 'WEATHER' ? c.precipitation : null;
    const manualSeason = c.type === 'MANUAL' ? c.season : null;
    const { id, created } = await withTx(ctx.prisma, async (tx) => {
      // Kirli parça engel değildir (12.1); sıra `wardrobe_items` → `wear_logs` (1.10).
      const rows = await lockOutfitItems(tx, userId, body.itemIds);
      const hex = outfitKey(rows.map((r) => ({ id: r.id, category: r.category! }))).toString('hex');
      const inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO wear_logs (user_id, local_date, outfit_key, activity, temp_max_c, precipitation,
                               manual_season, created_at)
        VALUES (${userId}::uuid, ${localDate}::date, decode(${hex}, 'hex'),
                ${body.activity}::"Activity", ${tempMaxC}::numeric, ${precipitation}::boolean,
                ${manualSeason}::"Season", ${now})
        ON CONFLICT (user_id, local_date, outfit_key) DO NOTHING
        RETURNING id`;
      if (inserted[0]) {
        await tx.wearLogItem.createMany({
          data: rows.map((r) => ({
            wearLogId: inserted[0]!.id,
            wardrobeItemId: r.id,
            slot: r.category!,
          })),
        });
        return { id: inserted[0].id, created: true };
      }
      const [existing] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM wear_logs
         WHERE user_id = ${userId}::uuid AND local_date = ${localDate}::date
           AND outfit_key = decode(${hex}, 'hex')`;
      if (!existing) throw new ApiError('INTERNAL_ERROR');
      return { id: existing.id, created: false };
    });
    const { logs } = await loadWearLogs(ctx.prisma, userId, { ids: [id], limit: 1 });
    if (!logs[0]) throw new ApiError('NOT_FOUND');
    return reply.code(created ? 201 : 200).send({ wearLog: logs[0] } satisfies WearLogResponse);
  });

  // ---------- 12.2 Giydiklerim ----------
  app.get('/wear-logs', { config: { auth: 'session' } }, async (request) => {
    const userId = userOf(request);
    const query = parseOrThrow(wearLogsQuerySchema, request.query);
    let cursor;
    if (query.cursor !== undefined) {
      cursor = decodeTimeCursor(WEAR_LOG_CURSOR, query.cursor) ?? undefined;
      if (!cursor) throw new ApiError('INVALID_CURSOR');
    }
    const { logs, rows } = await loadWearLogs(ctx.prisma, userId, {
      ...(cursor ? { cursor } : {}),
      limit: query.limit + 1,
    });
    const page = logs.slice(0, query.limit);
    const last = rows[query.limit - 1];
    return {
      items: page,
      nextCursor:
        rows.length > query.limit && last
          ? encodeTimeCursor(WEAR_LOG_CURSOR, last.created_at, last.id)
          : null,
    };
  });
}
