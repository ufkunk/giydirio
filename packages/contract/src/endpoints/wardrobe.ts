// Gardırop ve medya uçları (sözleşme bölüm 8 ve 9). İstek şemaları `strict`tir (1.5). Çok değerli
// sorgu parametreleri virgülle ayrılır (`category=TOP,BOTTOM`).
import { z } from 'zod';
import {
  activitySchema,
  itemCategorySchema,
  itemColorSchema,
  itemViewSchema,
  mediaSizeSchema,
  processingStatusSchema,
  seasonSchema,
} from '../enums.ts';
import { META_LIMITS, PAGINATION } from '../limits.ts';
import { uuidSchema } from '../primitives.ts';
import { pageSchema, wardrobeItemSchema } from '../types.ts';

/** 8.1 `sourceHash` metin parçası ve 8.2 dizisi: 64 küçük harf hex (SHA-256). */
export const sourceHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** 8.2 `duplicate-check` en çok 50 özet (toplu seçim sınırı). */
export const DUPLICATE_CHECK_MAX = META_LIMITS.batchSelect;
/** 8.3 `ids` en çok 50. */
export const WARDROBE_IDS_MAX = 50;
/** 8.6 `itemIds` en çok 300 (gardırop kotası). */
export const BULK_UPDATE_MAX = META_LIMITS.wardrobeItems;

const commaList = <T extends z.ZodType<unknown, string>>(item: T, max: number) =>
  z
    .string()
    .min(1)
    .transform((value) => value.split(','))
    .pipe(z.array(item).min(1).max(max));

const booleanParam = z.enum(['true', 'false']).transform((value) => value === 'true');

/** 8.1 ve 8.3/8.4/8.5/8.10/8.11 tek parça yanıtı. */
export const wardrobeItemResponseSchema = z.strictObject({ item: wardrobeItemSchema });
export type WardrobeItemResponse = z.infer<typeof wardrobeItemResponseSchema>;

/** 8.2 isteği ve yanıtı. */
export const duplicateCheckRequestSchema = z.strictObject({
  sourceHashes: z.array(sourceHashSchema).min(1).max(DUPLICATE_CHECK_MAX),
});
export const duplicateCheckResponseSchema = z.strictObject({
  existing: z.array(sourceHashSchema),
});
export type DuplicateCheckResponse = z.infer<typeof duplicateCheckResponseSchema>;

/**
 * 8.3 sorgusu. `ids` verilince diğer süzgeçler ve sayfalama yok sayılır. Varsayılan `status`
 * süzgeci `PROCESSING,READY`.
 */
export const wardrobeListQuerySchema = z.strictObject({
  category: commaList(itemCategorySchema, 6).optional(),
  color: itemColorSchema.optional(),
  season: seasonSchema.optional(),
  dirty: booleanParam.optional(),
  tagged: booleanParam.optional(),
  status: commaList(processingStatusSchema, 3).optional(),
  ids: commaList(uuidSchema, WARDROBE_IDS_MAX).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(PAGINATION.wardrobe.min)
    .max(PAGINATION.wardrobe.max)
    .default(PAGINATION.wardrobe.defaultLimit),
});
export type WardrobeListQuery = z.infer<typeof wardrobeListQuerySchema>;
export const wardrobeListResponseSchema = pageSchema(wardrobeItemSchema);

const tagArray = <T extends z.ZodType>(item: T, max: number) =>
  z
    .array(item)
    .max(max)
    .refine((values) => new Set(values).size === values.length);

/** 8.5 isteği: en az bir alan; dizi alanları tamamen değiştirir. */
export const updateWardrobeItemRequestSchema = z
  .strictObject({
    category: itemCategorySchema.optional(),
    colors: tagArray(itemColorSchema, 2).optional(),
    seasons: tagArray(seasonSchema, 3).optional(),
    activities: tagArray(activitySchema, 6).optional(),
    isDirty: z.boolean().optional(),
    preferredView: itemViewSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0);
export type UpdateWardrobeItemRequest = z.infer<typeof updateWardrobeItemRequestSchema>;

const bulkTagChange = <T extends z.ZodType>(item: T, max: number) =>
  z.strictObject({
    mode: z.enum(['ADD', 'REMOVE', 'REPLACE']),
    values: tagArray(item, max),
  });

/** 8.6 isteği. */
export const bulkUpdateRequestSchema = z.strictObject({
  itemIds: z
    .array(uuidSchema)
    .min(1)
    .max(BULK_UPDATE_MAX)
    .refine((ids) => new Set(ids).size === ids.length),
  changes: z
    .strictObject({
      seasons: bulkTagChange(seasonSchema, 3).optional(),
      activities: bulkTagChange(activitySchema, 6).optional(),
      category: itemCategorySchema.optional(),
      colors: tagArray(itemColorSchema, 2).optional(),
      isDirty: z.boolean().optional(),
    })
    .refine((changes) => Object.keys(changes).length > 0),
});
export type BulkUpdateRequest = z.infer<typeof bulkUpdateRequestSchema>;
export const bulkUpdateResponseSchema = z.strictObject({
  updated: z.number().int().nonnegative(),
  items: z.array(wardrobeItemSchema),
});

/** 8.7 yanıtı. */
export const markAllCleanResponseSchema = z.strictObject({
  updated: z.number().int().nonnegative(),
});

/** 8.9 yanıtı. */
export const wardrobeStatsResponseSchema = z.strictObject({
  total: z.number().int().nonnegative(),
  limit: z.literal(META_LIMITS.wardrobeItems),
  untagged: z.number().int().nonnegative(),
  dirty: z.number().int().nonnegative(),
  processing: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});
export type WardrobeStatsResponse = z.infer<typeof wardrobeStatsResponseSchema>;

/** 9.1 yol parametreleri (biçimi bozuk kimlik ve geçersiz boyut `404`). */
export const mediaPathSchema = z.strictObject({
  mediaId: uuidSchema,
  size: mediaSizeSchema,
});
