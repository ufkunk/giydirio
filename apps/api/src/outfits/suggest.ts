// 11.1 `POST /suggestions`: veritabanından girdiyi okur, motoru çalıştırır, yan etkileri yazar
// (`user_preferences.last_activity`, dönen kombinler `outfit_impressions`'a). Avatar okunmaz (6.5 (i)).
import {
  needsOuterwear,
  seasonOfConditions,
  DISLIKE_LOCK_MS,
  type SuggestionsResponse,
  type suggestionsRequestSchema,
} from '@kombin/contract';
import type { z } from 'zod';
import { todayIn } from '../auth/dates.ts';
import type { AppContext } from '../context.ts';
import { withTx } from '../lib/tx.ts';
import { ITEM_INCLUDE } from '../wardrobe/items.ts';
import { runEngine } from './engine.ts';
import { bySlot, toOutfitItem } from './outfit.ts';

type SuggestionsBody = z.output<typeof suggestionsRequestSchema>;

/** Yalnız entegrasyon testlerinin verdiği gözlemci (sözleşme 6.5 "Test kancası"). */
export interface TestHooks {
  onSuggestionCandidates?(userId: string, candidateItemIds: string[], outfitKeys: string[]): void;
}

export async function suggest(
  ctx: AppContext,
  userId: string,
  body: SuggestionsBody,
): Promise<SuggestionsResponse> {
  const now = ctx.clock.now();
  const localDate = todayIn(body.timeZone, now);
  const season = seasonOfConditions(body.conditions);

  const rows = await ctx.prisma.wardrobeItem.findMany({
    where: { ownerId: userId, status: 'READY' },
    include: ITEM_INCLUDE,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  // Yalnız motorun kullandığı geri bildirimler: "Beğendim"ler ve kilidi sürmekte olan "Beğenmedim"ler
  // (süresi dolmuşlar okunmaz; K6 inceleme K-2). Parça kimlikleri yalnız "Beğendim" için toplanır.
  const lockFrom = new Date(now.getTime() - DISLIKE_LOCK_MS);
  const feedback = await ctx.prisma.$queryRaw<
    { key: string; verdict: 'LIKE' | 'DISLIKE'; updated_at: Date; item_ids: string[] }[]
  >`
    SELECT encode(f.outfit_key, 'hex') AS key, f.verdict::text AS verdict, f.updated_at,
           COALESCE(array_agg(fi.wardrobe_item_id::text) FILTER (WHERE fi.wardrobe_item_id IS NOT NULL),
                    '{}') AS item_ids
      FROM outfit_feedback f
      LEFT JOIN outfit_feedback_items fi ON fi.feedback_id = f.id AND f.verdict = 'LIKE'
     WHERE f.user_id = ${userId}::uuid
       AND (f.verdict = 'LIKE' OR f.updated_at > ${lockFrom})
     GROUP BY f.id`;
  const shown = await ctx.prisma.$queryRaw<{ key: string; shown_at: Date }[]>`
    SELECT encode(outfit_key, 'hex') AS key, shown_at FROM outfit_impressions
     WHERE user_id = ${userId}::uuid AND local_date = ${localDate}::date`;

  const dislikedBeforeToday = new Set<string>();
  const dislikedToday = new Set<string>();
  const dislikedTodayAt = new Map<string, number>();
  const likedBeforeToday: string[][] = [];
  for (const f of feedback) {
    const sameDay = todayIn(body.timeZone, f.updated_at) >= localDate;
    if (f.verdict === 'DISLIKE') {
      (sameDay ? dislikedToday : dislikedBeforeToday).add(f.key);
      if (sameDay) dislikedTodayAt.set(f.key, f.updated_at.getTime());
    } else if (!sameDay) {
      likedBeforeToday.push(f.item_ids);
    }
  }
  // `INITIAL` yedek zinciri (11.1): her "Beğenmedim"in yedeği o andan önce gösterilmemiş kombinlerden.
  const shownTodayAt = new Map(shown.map((s) => [s.key, s.shown_at.getTime()]));

  const result = runEngine({
    items: rows,
    activity: body.activity,
    season,
    outerwearNeeded: needsOuterwear(body.conditions),
    conditionsType: body.conditions.type,
    relaxRules: body.relaxRules,
    mode: body.mode,
    ignoreDislikes: body.ignoreDislikes,
    seedBase: `${userId}|${localDate}`,
    dislikedBeforeToday,
    dislikedToday,
    likedBeforeToday,
    shownToday: new Set(shownTodayAt.keys()),
    dislikedTodayAt,
    shownTodayAt,
  });
  const keys = result.outfits.map((o) => o.key);

  await withTx(ctx.prisma, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO user_preferences (user_id, last_activity, updated_at)
      VALUES (${userId}::uuid, ${body.activity}::"Activity", ${now})
      ON CONFLICT (user_id) DO UPDATE
        SET last_activity = EXCLUDED.last_activity, updated_at = EXCLUDED.updated_at`;
    if (keys.length > 0) {
      await tx.$executeRaw`
        INSERT INTO outfit_impressions (user_id, local_date, outfit_key, shown_at)
        SELECT ${userId}::uuid, ${localDate}::date, decode(k, 'hex'), ${now}
          FROM unnest(${keys}::text[]) AS k
        ON CONFLICT DO NOTHING`;
    }
  });

  const worn =
    keys.length === 0
      ? []
      : await ctx.prisma.$queryRaw<{ key: string }[]>`
          SELECT encode(outfit_key, 'hex') AS key FROM wear_logs
           WHERE user_id = ${userId}::uuid AND local_date = ${localDate}::date
             AND outfit_key = ANY(SELECT decode(k, 'hex') FROM unnest(${keys}::text[]) AS k)`;
  const wornKeys = new Set(worn.map((w) => w.key));
  // Kartın `feedback` alanı: dönen kombinlerin mevcut kaydı (kilidi dolmuş "Beğenmedim" dahil).
  const verdictRows =
    keys.length === 0
      ? []
      : await ctx.prisma.$queryRaw<{ key: string; verdict: 'LIKE' | 'DISLIKE' }[]>`
          SELECT encode(outfit_key, 'hex') AS key, verdict::text AS verdict FROM outfit_feedback
           WHERE user_id = ${userId}::uuid
             AND outfit_key = ANY(SELECT decode(k, 'hex') FROM unnest(${keys}::text[]) AS k)`;
  const verdicts = new Map(verdictRows.map((v) => [v.key, v.verdict]));
  const byId = new Map(rows.map((row) => [row.id, row]));

  ctx.testHooks?.onSuggestionCandidates?.(userId, result.candidateItemIds, keys);

  return {
    status: result.status,
    localDate,
    season,
    outfits: result.outfits.map((outfit) => ({
      outfitKey: outfit.key,
      items: outfit.items.map((item) => toOutfitItem(byId.get(item.id)!)).sort(bySlot),
      notes: outfit.notes,
      feedback: verdicts.get(outfit.key) ?? null,
      wornToday: wornKeys.has(outfit.key),
    })),
    message: result.message,
    actions: result.actions,
    canRelax: result.canRelax,
  };
}
