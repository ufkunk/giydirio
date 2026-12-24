// Hava, öneri, öneri geri bildirimi ve "Giydiklerim" uçları (sözleşme 10, 11, 12.1, 12.2). İstek
// şemaları `strict`tir (1.5). Konum yalnız 10.1'in gövdesinde gider (1.12).
import { z } from 'zod';
import { activitySchema, processingStatusSchema, seasonSchema } from '../enums.ts';
import { cityIdSchema } from '../cities.ts';
import { PAGINATION } from '../limits.ts';
import {
  localDateSchema,
  outfitKeySchema,
  timeZoneSchema,
  timestampSchema,
  uuidSchema,
} from '../primitives.ts';
import {
  conditionsSchema,
  outfitItemSchema,
  pageQuerySchema,
  pageSchema,
  weatherSchema,
} from '../types.ts';

// ---------- 10. Hava ----------

/**
 * Koordinat (10.1): istemci `coarsenLocation` ile kabalaştırıp gönderir; sunucu aynı kuralı yeniden
 * uygular (KOMBIN-HAVA-01). Değer hiçbir hata ayrıntısına yazılmaz.
 */
export const coordinatesSchema = z.strictObject({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});

/** 10.1 isteği: `location` veya `cityId`'den **tam olarak biri** + `timeZone`. */
export const weatherRequestSchema = z
  .strictObject({
    location: coordinatesSchema.optional(),
    cityId: cityIdSchema.optional(),
    timeZone: timeZoneSchema,
  })
  .superRefine((body, ctx) => {
    if ((body.location === undefined) === (body.cityId === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: [body.location === undefined ? 'location' : 'cityId'],
        message: 'location veya cityId (tam olarak biri)',
      });
    }
  });
export type WeatherRequest = z.input<typeof weatherRequestSchema>;

export const weatherResponseSchema = z.strictObject({ weather: weatherSchema });
export type WeatherResponse = z.infer<typeof weatherResponseSchema>;

// ---------- 11. Öneri ve geri bildirim ----------

export const SUGGESTION_MODES = ['INITIAL', 'MORE'] as const;
export const suggestionModeSchema = z.enum(SUGGESTION_MODES);

/** 11.1 isteği. `mode` verilmezse `INITIAL`; `ignoreDislikes` ve `relaxRules` verilmezse `false`. */
export const suggestionsRequestSchema = z.strictObject({
  activity: activitySchema,
  timeZone: timeZoneSchema,
  conditions: conditionsSchema,
  mode: suggestionModeSchema.default('INITIAL'),
  ignoreDislikes: z.boolean().default(false),
  relaxRules: z.boolean().default(false),
});
export type SuggestionsRequest = z.input<typeof suggestionsRequestSchema>;

export const SUGGESTION_STATUSES = [
  'OK',
  'SINGLE',
  'EMPTY_WARDROBE',
  'INSUFFICIENT',
  'ALL_DISLIKED',
  'NO_MORE',
] as const;
export const suggestionStatusSchema = z.enum(SUGGESTION_STATUSES);
export type SuggestionStatus = z.infer<typeof suggestionStatusSchema>;

/** 11.1 `actions` (tam liste, rev. 1.6.4). İstemci tanımadığı değeri yok sayar. */
export const SUGGESTION_ACTIONS = [
  'UPLOAD_WARDROBE',
  'TAG_ITEMS',
  'ADD_ITEMS',
  'SHOW_DIRTY',
  'SHOW_DISLIKED',
] as const;
export const suggestionActionSchema = z.enum(SUGGESTION_ACTIONS);
export type SuggestionAction = z.infer<typeof suggestionActionSchema>;

export const OUTFIT_NOTES = ['NO_SHOES', 'NO_OUTERWEAR'] as const;
export const outfitNoteSchema = z.enum(OUTFIT_NOTES);
export type OutfitNote = z.infer<typeof outfitNoteSchema>;

export const OUTFIT_VERDICTS = ['LIKE', 'DISLIKE'] as const;
export const outfitVerdictSchema = z.enum(OUTFIT_VERDICTS);
export type OutfitVerdict = z.infer<typeof outfitVerdictSchema>;

/** Geçerli kombinde en çok 5 parça (üst + alt + ayakkabı + dış giyim + aksesuar). */
export const OUTFIT_MAX_ITEMS = 5;

export const suggestedOutfitSchema = z.strictObject({
  outfitKey: outfitKeySchema,
  items: z.array(outfitItemSchema).min(1).max(OUTFIT_MAX_ITEMS),
  notes: z.array(outfitNoteSchema),
  feedback: outfitVerdictSchema.nullable(),
  wornToday: z.boolean(),
});
export type SuggestedOutfit = z.infer<typeof suggestedOutfitSchema>;

export const suggestionsResponseSchema = z.strictObject({
  status: suggestionStatusSchema,
  localDate: localDateSchema,
  season: seasonSchema,
  outfits: z.array(suggestedOutfitSchema).max(3),
  message: z.string().min(1).nullable(),
  actions: z.array(suggestionActionSchema),
  canRelax: z.boolean(),
});
export type SuggestionsResponse = z.infer<typeof suggestionsResponseSchema>;

/**
 * Kombin parça listesi (11.2, 12.1): kartın bütün parçaları, aksesuar dahil. Tekrar, eksik ana parça
 * gibi kombin kuralları sunucuda `422 INVALID_OUTFIT`'tir; burada yalnız biçim ve üst sınır (10).
 */
export const outfitItemIdsSchema = z.array(uuidSchema).min(1).max(10);

/** 11.2 isteği ve yanıtı. */
export const outfitFeedbackRequestSchema = z.strictObject({
  itemIds: outfitItemIdsSchema,
  verdict: outfitVerdictSchema,
});
export type OutfitFeedbackRequest = z.input<typeof outfitFeedbackRequestSchema>;
export const outfitFeedbackResponseSchema = z.strictObject({
  outfitKey: outfitKeySchema,
  verdict: outfitVerdictSchema,
});
export type OutfitFeedbackResponse = z.infer<typeof outfitFeedbackResponseSchema>;

/** 11.4 sorgusu ve yanıtı ("Beğendiğim kombinler"). */
export const likedOutfitsQuerySchema = pageQuerySchema(PAGINATION.default);
export const likedOutfitSchema = z.strictObject({
  outfitKey: outfitKeySchema,
  items: z.array(outfitItemSchema),
  likedAt: timestampSchema,
});
export type LikedOutfit = z.infer<typeof likedOutfitSchema>;
export const likedOutfitsResponseSchema = pageSchema(likedOutfitSchema);

// ---------- 12.1, 12.2 Giydiklerim ----------

/** 12.1 isteği ("Bunu giydim"). */
export const wearLogRequestSchema = z.strictObject({
  itemIds: outfitItemIdsSchema,
  activity: activitySchema,
  timeZone: timeZoneSchema,
  conditions: conditionsSchema,
});
export type WearLogRequest = z.input<typeof wearLogRequestSchema>;

/** `WearLog` (12.1, 12.2; rev. 1.10'da bölüm 2'ye yazıldı). */
export const wearLogSchema = z.strictObject({
  id: uuidSchema,
  localDate: localDateSchema,
  activity: activitySchema,
  conditions: conditionsSchema,
  outfitKey: outfitKeySchema,
  /** Silinen parçalar görünmez (şema `wear_log_items` CASCADE). */
  items: z.array(outfitItemSchema),
  share: z.strictObject({ id: uuidSchema, status: processingStatusSchema }).nullable(),
  createdAt: timestampSchema,
});
export type WearLog = z.infer<typeof wearLogSchema>;

export const wearLogResponseSchema = z.strictObject({ wearLog: wearLogSchema });
export type WearLogResponse = z.infer<typeof wearLogResponseSchema>;

export const wearLogsQuerySchema = pageQuerySchema(PAGINATION.default);
export const wearLogsResponseSchema = pageSchema(wearLogSchema);
