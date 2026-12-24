// Ortak veri tipleri (sözleşme bölüm 2). Yanıt şemaları `strict`tir: sözleşmede olmayan alan
// (ör. başkasının yanıtında `avatarId` veya `friendCount`) testlerde yakalanır (6.1 (h), 6.5 (g)).
import { z } from 'zod';
import {
  acceptanceDocumentSchema,
  activitySchema,
  cleanupStatusSchema,
  itemCategorySchema,
  itemColorSchema,
  itemViewSchema,
  locationConsentStatusSchema,
  mediaSizeSchema,
  processingStatusSchema,
  relationshipStatusSchema,
  roleSchema,
  seasonSchema,
  shareVisibilitySchema,
  weatherSourceSchema,
} from './enums.ts';
import type { Season } from './enums.ts';
import { avatarIdSchema } from './avatars.ts';
import { localDateSchema, timestampSchema, uuidSchema } from './primitives.ts';
import { FIELD_LIMITS, META_LIMITS } from './limits.ts';

export const userSummarySchema = z.strictObject({
  id: uuidSchema,
  username: z.string(),
  displayName: z.string(),
});
export type UserSummary = z.infer<typeof userSummarySchema>;

export const relationshipSchema = z.strictObject({
  status: relationshipStatusSchema,
  requestId: uuidSchema.nullable(),
});
export type Relationship = z.infer<typeof relationshipSchema>;

/** Adres istemcide kurulur: `/api/v1/media/{mediaId}/{small|large}`. */
export const mediaRefSchema = z.strictObject({
  mediaId: uuidSchema,
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  sizes: z.array(mediaSizeSchema).min(1),
});
export type MediaRef = z.infer<typeof mediaRefSchema>;

/**
 * Tercihler (`user_preferences`; satır yoksa hepsi null). Yanıt şeması: `avatarId` burada
 * `null` olabilir ("henüz seçilmedi"); istekte `null` kabul edilmez (bkz. account.ts).
 */
export const preferencesSchema = z.strictObject({
  cityId: z.number().int().positive().nullable(),
  lastActivity: activitySchema.nullable(),
  avatarId: avatarIdSchema.nullable(),
});
export type Preferences = z.infer<typeof preferencesSchema>;

export const locationConsentSchema = z.strictObject({
  status: locationConsentStatusSchema,
  textVersion: z.number().int().positive().nullable(),
  updatedAt: timestampSchema.nullable(),
});
export type LocationConsent = z.infer<typeof locationConsentSchema>;

export const pendingAlertSchema = z.strictObject({
  notificationId: uuidSchema,
  type: z.literal('SHARE_REMOVED'),
  createdAt: timestampSchema,
});
export type PendingAlert = z.infer<typeof pendingAlertSchema>;

/** Oturum sahibinin kendi bilgisi (6.1). `avatarId` ve `friendCount` yalnız burada döner. */
export const meSchema = z.strictObject({
  id: uuidSchema,
  username: z.string(),
  displayName: z.string(),
  email: z.string(),
  role: roleSchema,
  createdAt: timestampSchema,
  legal: z.strictObject({
    pendingDocuments: z.array(acceptanceDocumentSchema),
    firstAcceptance: z.boolean(),
  }),
  preferences: preferencesSchema,
  locationConsent: locationConsentSchema,
  pendingAlerts: z.array(pendingAlertSchema),
  friendCount: z.number().int().nonnegative(),
});
export type Me = z.infer<typeof meSchema>;

/** `tempMaxC` aralığı (şema `wear_logs_temp_range_chk`, `shares_temp_range_chk`; rev. 1.10). */
export const TEMP_MAX_RANGE_C = { min: -80, max: 70 } as const;

/** Öneri ve "Bunu giydim"de günün koşulu. */
export const conditionsSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('WEATHER'),
    tempMaxC: z.number().min(TEMP_MAX_RANGE_C.min).max(TEMP_MAX_RANGE_C.max),
    precipitation: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('MANUAL'),
    season: seasonSchema,
  }),
]);
export type Conditions = z.infer<typeof conditionsSchema>;

/** Mevsim eşikleri (bölüm 2 `Weather.season`): ≥22 Yaz, 12..21.9 İlkbahar/Sonbahar, <12 Kış. */
export const SEASON_THRESHOLDS_C = { summerMin: 22, springAutumnMin: 12 } as const;

/** Günün en yüksek sıcaklığından mevsim (öneride kullanılan tek sıcaklık kuralı). */
export function seasonFromTempMax(tempMaxC: number): Season {
  if (tempMaxC >= SEASON_THRESHOLDS_C.summerMin) return 'SUMMER';
  if (tempMaxC >= SEASON_THRESHOLDS_C.springAutumnMin) return 'SPRING_AUTUMN';
  return 'WINTER';
}

export const weatherSchema = z.strictObject({
  localDate: localDateSchema,
  timeZone: z.string(),
  source: weatherSourceSchema,
  cityId: z.number().int().positive().nullable(),
  tempNowC: z.number(),
  tempMinC: z.number(),
  tempMaxC: z.number(),
  precipitation: z.boolean(),
  symbol: z.string(),
  conditionText: z.string(),
  season: seasonSchema,
  fetchedAt: timestampSchema,
  attribution: z.string(),
});
export type Weather = z.infer<typeof weatherSchema>;

export const wardrobeItemSchema = z.strictObject({
  id: uuidSchema,
  clientUploadId: uuidSchema,
  status: processingStatusSchema,
  photo: mediaRefSchema.nullable(),
  cleanupStatus: cleanupStatusSchema.nullable(),
  preferredView: itemViewSchema,
  activeView: itemViewSchema.nullable(),
  cutout: mediaRefSchema.nullable(),
  category: itemCategorySchema.nullable(),
  /** 0-2 (etiketliyse 1-2). */
  colors: z.array(itemColorSchema).max(FIELD_LIMITS.itemColors.max),
  seasons: z.array(seasonSchema),
  /** Boş = her aktiviteye uygun. */
  activities: z.array(activitySchema),
  suggestedColor: itemColorSchema.nullable(),
  isTagged: z.boolean(),
  isDirty: z.boolean(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type WardrobeItem = z.infer<typeof wardrobeItemSchema>;

export const outfitItemSchema = z.strictObject({
  itemId: uuidSchema,
  slot: itemCategorySchema,
  photo: mediaRefSchema.nullable(),
  cleanupStatus: cleanupStatusSchema,
  activeView: itemViewSchema,
  cutout: mediaRefSchema.nullable(),
});
export type OutfitItem = z.infer<typeof outfitItemSchema>;

export const shareSchema = z.strictObject({
  id: uuidSchema,
  author: userSummarySchema,
  caption: z.string(),
  activity: activitySchema,
  conditions: conditionsSchema,
  status: processingStatusSchema,
  photo: mediaRefSchema.nullable(),
  items: z
    .array(
      z.strictObject({
        copy: mediaRefSchema,
        category: itemCategorySchema,
        position: z.number().int().nonnegative(),
      }),
    )
    .max(META_LIMITS.shareItemCopies),
  likeCount: z.number().int().nonnegative(),
  likedByMe: z.boolean(),
  createdAt: timestampSchema,
  own: z
    .strictObject({
      visibility: shareVisibilitySchema,
      canEditCaption: z.boolean(),
      wearLogId: uuidSchema.nullable(),
    })
    .nullable(),
});
export type Share = z.infer<typeof shareSchema>;

/**
 * Liste uçlarının sorgusu (1.8): `?limit=&cursor=`. Sorgu dizesinden geldiği için `limit`
 * sayıya çevrilir. Gardırop listesi (8.3) `PAGINATION.wardrobe` ile çağırır.
 */
export function pageQuerySchema(bounds: { min: number; max: number; defaultLimit: number }) {
  return z.strictObject({
    limit: z.coerce.number().int().min(bounds.min).max(bounds.max).default(bounds.defaultLimit),
    cursor: z.string().min(1).optional(),
  });
}

/** İmleçli liste yanıtı (1.8): `{ items, nextCursor }`, `null` = son sayfa. */
export function pageSchema<T extends z.ZodType>(item: T) {
  return z.strictObject({
    items: z.array(item),
    nextCursor: z.string().min(1).nullable(),
  });
}
