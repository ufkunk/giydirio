// Kullanıcılar ve arkadaşlık (7), paylaşım (12.3-12.6), akış ve beğeni (13), bildirimler (14),
// engelleme (15.2-15.4). İstek şemaları `strict`tir (1.5); yanıt şemaları da `strict`tir, böylece
// başkasına dönen yanıtta `friendCount`, `avatarId` veya e-posta gibi fazla alan testte yakalanır.
import { z } from 'zod';
import { FIELD_LIMITS, PAGINATION } from '../limits.ts';
import { captionSchema, timestampSchema, uuidSchema } from '../primitives.ts';
import {
  mediaRefSchema,
  pageQuerySchema,
  pageSchema,
  relationshipSchema,
  shareSchema,
  userSummarySchema,
} from '../types.ts';

// ---------- 7. Kullanıcılar ve arkadaşlık ----------

/** 7.1 sorgusu: `q` 3-20 karakter. `[A-Za-z0-9_]` dışı karakter biçim hatası değildir (sonuç boş). */
export const userSearchQuerySchema = z.strictObject({
  q: z.string().min(FIELD_LIMITS.username.min).max(FIELD_LIMITS.username.max),
});

export const userWithRelationshipSchema = z.strictObject({
  user: userSummarySchema,
  relationship: relationshipSchema,
});

/** 7.1 `200` (sayfasız, en çok 20). */
export const userSearchResponseSchema = z.strictObject({
  items: z.array(userWithRelationshipSchema).max(PAGINATION.userSearchMaxResults),
});
export type UserSearchResponse = z.infer<typeof userSearchResponseSchema>;

/** 7.2 `200`. Arkadaş sayısı dönmez (`isMe: true` iken de; 6.1 `friendCount`). */
export const userProfileResponseSchema = z.strictObject({
  user: userSummarySchema,
  relationship: relationshipSchema,
  isMe: z.boolean(),
});
export type UserProfileResponse = z.infer<typeof userProfileResponseSchema>;

/** Varsayılan sayfa sorgusu (1-50, 20): 7.3, 7.4, 7.6, 7.7, 13.1, 13.4, 14.1, 15.4. */
export const socialPageQuerySchema = pageQuerySchema(PAGINATION.default);

/** 7.3 profil ızgarası ve 13.1 akış öğeleri. */
export const sharesPageResponseSchema = pageSchema(shareSchema);

/** 7.4 `200`. */
export const friendsResponseSchema = pageSchema(
  z.strictObject({ user: userSummarySchema, since: timestampSchema }),
);
export type FriendsResponse = z.infer<typeof friendsResponseSchema>;

/** 7.6 `200`. */
export const incomingRequestsResponseSchema = pageSchema(
  z.strictObject({ id: uuidSchema, sender: userSummarySchema, createdAt: timestampSchema }),
);
export type IncomingRequestsResponse = z.infer<typeof incomingRequestsResponseSchema>;

/** 7.7 `200`. */
export const outgoingRequestsResponseSchema = pageSchema(
  z.strictObject({ id: uuidSchema, recipient: userSummarySchema, createdAt: timestampSchema }),
);
export type OutgoingRequestsResponse = z.infer<typeof outgoingRequestsResponseSchema>;

/** 7.8, 15.2 isteği. */
export const targetUserRequestSchema = z.strictObject({ userId: uuidSchema });
export type TargetUserRequest = z.input<typeof targetUserRequestSchema>;

const sentRequestSchema = z.strictObject({ id: uuidSchema, createdAt: timestampSchema });

/** 7.8 yanıtı: `201 REQUEST_SENT`, `200 ALREADY_SENT`, `200 BECAME_FRIENDS`. */
export const friendRequestResponseSchema = z.discriminatedUnion('result', [
  z.strictObject({ result: z.literal('REQUEST_SENT'), request: sentRequestSchema }),
  z.strictObject({ result: z.literal('ALREADY_SENT'), request: sentRequestSchema }),
  z.strictObject({ result: z.literal('BECAME_FRIENDS'), friend: userSummarySchema }),
]);
export type FriendRequestResponse = z.infer<typeof friendRequestResponseSchema>;

/** 7.10 `200`. */
export const acceptFriendRequestResponseSchema = z.strictObject({ friend: userSummarySchema });
export type AcceptFriendRequestResponse = z.infer<typeof acceptFriendRequestResponseSchema>;

// ---------- 12.3-12.6 Paylaşım ----------

/**
 * 12.3 `itemIds` metin parçası: JSON dizi, en çok 10 UUID, yinelenen yok (`[]` = "Tümünü gizle").
 * Biçim hatası `400 VALIDATION_ERROR` (rev. 1.6.7 (iv)).
 */
export const shareItemIdsSchema = z
  .array(uuidSchema)
  .max(FIELD_LIMITS.shareItemIds.max)
  .refine((ids) => new Set(ids).size === ids.length);

/** 12.3 metin parçaları (dosyadan önce). `caption` isteğe bağlı. */
export const createShareFieldsSchema = z.strictObject({
  wearLogId: uuidSchema,
  caption: captionSchema.optional(),
  itemIds: z
    .string()
    .transform((value, ctx) => {
      try {
        return JSON.parse(value) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'JSON değil' });
        return z.NEVER;
      }
    })
    .pipe(shareItemIdsSchema),
});
export type CreateShareFields = z.output<typeof createShareFieldsSchema>;

/** 12.3, 12.4, 12.5 `{ share }`. */
export const shareResponseSchema = z.strictObject({ share: shareSchema });
export type ShareResponse = z.infer<typeof shareResponseSchema>;

/** 12.5 isteği. */
export const updateShareRequestSchema = z.strictObject({ caption: captionSchema });
export type UpdateShareRequest = z.input<typeof updateShareRequestSchema>;

// ---------- 13. Akış ve beğeni ----------

export const FEED_EMPTY_REASONS = ['NO_FRIENDS', 'NO_SHARES'] as const;
export const feedEmptyReasonSchema = z.enum(FEED_EMPTY_REASONS);

/** 13.1 `200`: `emptyReason` yalnız ilk sayfa tamamen boşsa dolu. */
export const feedResponseSchema = z.strictObject({
  items: z.array(shareSchema),
  nextCursor: z.string().min(1).nullable(),
  emptyReason: feedEmptyReasonSchema.nullable(),
});
export type FeedResponse = z.infer<typeof feedResponseSchema>;

/** 13.2, 13.3 `200`. */
export const likeResponseSchema = z.strictObject({
  liked: z.boolean(),
  likeCount: z.number().int().nonnegative(),
});
export type LikeResponse = z.infer<typeof likeResponseSchema>;

/** 13.4 `200`. */
export const likesResponseSchema = pageSchema(
  z.strictObject({ user: userSummarySchema, likedAt: timestampSchema }),
);
export type LikesResponse = z.infer<typeof likesResponseSchema>;

// ---------- 14. Bildirimler ----------

const notificationBase = {
  id: uuidSchema,
  sortAt: timestampSchema,
  read: z.boolean(),
};
const notificationShareSchema = z.strictObject({ id: uuidSchema, thumbnail: mediaRefSchema });

/** 14.1 öğesi. Bilinmeyen `type` istemcide atlanır (1.1). */
export const notificationSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...notificationBase,
    type: z.literal('SHARE_LIKE'),
    share: notificationShareSchema,
    likers: z.strictObject({
      count: z.number().int().positive(),
      recent: z.array(userSummarySchema).min(1).max(2),
    }),
  }),
  z.strictObject({
    ...notificationBase,
    type: z.literal('FRIEND_NEW_SHARE'),
    actor: userSummarySchema,
    share: notificationShareSchema,
  }),
  z.strictObject({
    ...notificationBase,
    type: z.literal('FRIEND_REQUEST_ACCEPTED'),
    actor: userSummarySchema,
  }),
  z.strictObject({ ...notificationBase, type: z.literal('SHARE_REMOVED') }),
]);
export type NotificationItem = z.infer<typeof notificationSchema>;

export const notificationsResponseSchema = pageSchema(notificationSchema);
export type NotificationsResponse = z.infer<typeof notificationsResponseSchema>;

/** 14.2 tek istekte en çok 100 kimlik. */
export const NOTIFICATION_READ_MAX = 100;

/** 14.2 isteği: `{ ids }` (1-100) veya `{ all: true }`. */
export const notificationsReadRequestSchema = z.union([
  z.strictObject({ ids: z.array(uuidSchema).min(1).max(NOTIFICATION_READ_MAX) }),
  z.strictObject({ all: z.literal(true) }),
]);
export type NotificationsReadRequest = z.input<typeof notificationsReadRequestSchema>;

// ---------- 15.2-15.4 Engelleme ----------

/** 15.2 `201`/`200`. */
export const blockResponseSchema = z.strictObject({ blocked: userSummarySchema });
export type BlockResponse = z.infer<typeof blockResponseSchema>;

/** 15.4 `200`. */
export const blocksResponseSchema = pageSchema(
  z.strictObject({ user: userSummarySchema, blockedAt: timestampSchema }),
);
export type BlocksResponse = z.infer<typeof blocksResponseSchema>;
