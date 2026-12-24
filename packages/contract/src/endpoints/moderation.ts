// Şikayet (15.1), moderasyon (16.x) ve panel durumu (4.3). İstek şemaları `strict`tir (1.5); yanıt
// şemaları da `strict`tir: moderatöre dönen yanıtta şikayet edenin kimliği veya e-posta gibi fazla
// alan testte yakalanır (16.2 "Şikayet edenin kimliği hiçbir alanda yoktur").
import { z } from 'zod';
import { itemCategorySchema } from '../enums.ts';
import { PAGINATION } from '../limits.ts';
import { reportDescriptionSchema, timestampSchema, uuidSchema } from '../primitives.ts';
import { mediaRefSchema, pageQuerySchema, pageSchema } from '../types.ts';

// ---------- Enum'lar (şema `ReportReason`, `CaseTargetType`, `CaseOutcome`, `ConflictFlag`) ----------

/** Paylaşım şikayeti nedenleri (15.1; şema `reports_reason_chk`). */
export const SHARE_REPORT_REASONS = [
  'NUDITY_SEXUAL',
  'HARASSMENT',
  'HATE_SPEECH',
  'VIOLENCE',
  'SPAM',
  'OTHER',
] as const;
export const shareReportReasonSchema = z.enum(SHARE_REPORT_REASONS);

/** Kullanıcı şikayeti nedenleri (15.1). */
export const USER_REPORT_REASONS = [
  'INAPPROPRIATE_NAME',
  'INAPPROPRIATE_SHARES',
  'HARASSMENT',
  'SPAM_OR_FAKE_ACCOUNT',
  'OTHER',
] as const;
export const userReportReasonSchema = z.enum(USER_REPORT_REASONS);

/** Şema `ReportReason` (iki listenin birleşimi, şemadaki sırayla). */
export const REPORT_REASONS = [
  'NUDITY_SEXUAL',
  'HARASSMENT',
  'HATE_SPEECH',
  'VIOLENCE',
  'SPAM',
  'INAPPROPRIATE_NAME',
  'INAPPROPRIATE_SHARES',
  'SPAM_OR_FAKE_ACCOUNT',
  'OTHER',
] as const;
export const reportReasonSchema = z.enum(REPORT_REASONS);
export type ReportReason = z.infer<typeof reportReasonSchema>;

export const CASE_TARGET_TYPES = ['SHARE', 'USER'] as const;
export const caseTargetTypeSchema = z.enum(CASE_TARGET_TYPES);
export type CaseTargetType = z.infer<typeof caseTargetTypeSchema>;

export const CASE_OUTCOMES = [
  'DISMISSED',
  'SHARE_REMOVED',
  'ACCOUNT_SUSPENDED',
  'CONTENT_DELETED',
] as const;
export const caseOutcomeSchema = z.enum(CASE_OUTCOMES);
export type CaseOutcome = z.infer<typeof caseOutcomeSchema>;

export const CONFLICT_FLAGS = ['NONE', 'ABOUT_SELF', 'OWN_REPORT'] as const;
export const conflictFlagSchema = z.enum(CONFLICT_FLAGS);
export type ConflictFlag = z.infer<typeof conflictFlagSchema>;

/** 16.2 `availableActions` (yetkisiz eylemin düğmesi gösterilmez). */
export const MODERATION_ACTIONS = ['DISMISS', 'REMOVE_SHARE', 'SUSPEND'] as const;
export const moderationActionSchema = z.enum(MODERATION_ACTIONS);
export type ModerationActionName = z.infer<typeof moderationActionSchema>;

// ---------- 15.1 Şikayet ----------

/** `description` isteğe bağlı (yoksa `""`), 0-500 code point, çok satırlı metin kuralı (1.5). */
const descriptionField = reportDescriptionSchema.optional();

/**
 * 15.1 isteği. Neden hedef türüyle uyuşmazsa `400 VALIDATION_ERROR` (ayrık birleşim). Paylaşım
 * şikayetinde `userId`, kullanıcı şikayetinde `shareId` verilirse `not_allowed`.
 */
export const reportRequestSchema = z.discriminatedUnion('targetType', [
  z.strictObject({
    targetType: z.literal('SHARE'),
    shareId: uuidSchema,
    reason: shareReportReasonSchema,
    description: descriptionField,
  }),
  z.strictObject({
    targetType: z.literal('USER'),
    userId: uuidSchema,
    reason: userReportReasonSchema,
    description: descriptionField,
  }),
]);
export type ReportRequest = z.input<typeof reportRequestSchema>;

/** 15.1 `201`. */
export const reportResponseSchema = z.strictObject({
  status: z.literal('RECEIVED'),
  offerBlock: z.boolean(),
});
export type ReportResponse = z.infer<typeof reportResponseSchema>;

// ---------- 16. Moderasyon ----------

/** 16.1, 16.6 sayfa sorgusu (1-50, 20). */
export const moderationPageQuerySchema = pageQuerySchema(PAGINATION.default);

const reasonCountSchema = z.strictObject({
  reason: reportReasonSchema,
  count: z.number().int().positive(),
});

const caseCoreFields = {
  id: uuidSchema,
  targetType: caseTargetTypeSchema,
  targetUsername: z.string(),
  firstReportAt: timestampSchema,
  /** `firstReportAt + 24 saat`. */
  deadlineAt: timestampSchema,
  reportCount: z.number().int().positive(),
  autoHidden: z.boolean(),
  contentDeleted: z.boolean(),
  conflictFlag: conflictFlagSchema,
};

/** 16.1 öğesi. */
export const moderationCaseSummarySchema = z.strictObject({
  ...caseCoreFields,
  reasons: z.array(reasonCountSchema).min(1),
});
export type ModerationCaseSummary = z.infer<typeof moderationCaseSummarySchema>;

/** 16.1 `200` (eskiden yeniye). */
export const moderationCasesResponseSchema = pageSchema(moderationCaseSummarySchema);
export type ModerationCasesResponse = z.infer<typeof moderationCasesResponseSchema>;

/** 16.2 paylaşım içeriği (açıklama, fotoğraf, parça kopyaları; gardırop yok). */
export const moderationShareSchema = z.strictObject({
  id: uuidSchema,
  caption: z.string(),
  createdAt: timestampSchema,
  photo: mediaRefSchema.nullable(),
  items: z.array(
    z.strictObject({
      copy: mediaRefSchema,
      category: itemCategorySchema,
      position: z.number().int().nonnegative(),
    }),
  ),
});
export type ModerationShare = z.infer<typeof moderationShareSchema>;

/** 16.2 rapor satırı: şikayet edenin kimliği YOK. */
export const moderationReportSchema = z.strictObject({
  reason: reportReasonSchema,
  description: z.string(),
  createdAt: timestampSchema,
  /** Yalnız kullanıcı kaydında dolu (şikayet anında son 30 günde şikayet edene gönderilen istek). */
  friendRequests30d: z.number().int().nonnegative().nullable(),
});

/** 16.2 `200`. */
export const moderationCaseDetailResponseSchema = z.strictObject({
  case: z.strictObject({
    ...caseCoreFields,
    /**
     * Rev. 1.12.3: hedef hesabın (paylaşım kaydında paylaşanın) şu anki rolü `MODERATOR` mü. Sahibin
     * askı onayındaki "Moderatörlük yetkisi de kalkar." cümlesi için; hedef silinmişse, `USER` veya
     * `OWNER` ise `false`.
     */
    targetIsModerator: z.boolean(),
    share: moderationShareSchema.nullable(),
    user: z
      .strictObject({
        username: z.string(),
        displayName: z.string(),
        shares: z.array(moderationShareSchema),
      })
      .nullable(),
    reports: z.array(moderationReportSchema).min(1),
    availableActions: z.array(moderationActionSchema),
  }),
});
export type ModerationCaseDetailResponse = z.infer<typeof moderationCaseDetailResponseSchema>;

/** 16.3-16.5 `200`. */
export const moderationCaseResultResponseSchema = z.strictObject({
  case: z.strictObject({
    id: uuidSchema,
    status: z.literal('RESOLVED'),
    outcome: caseOutcomeSchema,
    resolvedAt: timestampSchema,
  }),
});
export type ModerationCaseResultResponse = z.infer<typeof moderationCaseResultResponseSchema>;

/** 16.6 öğesi. */
export const suspendedUserSchema = z.strictObject({
  userId: uuidSchema,
  username: z.string(),
  displayName: z.string(),
  suspendedAt: timestampSchema,
  suspendedByUsername: z.string().nullable(),
  /** rev. 1.12.10: askıya alan moderatör hesabını sildi (ad `null`; panelde "silinmiş moderatör"). */
  suspendedByDeleted: z.boolean(),
  canUnsuspend: z.boolean(),
});

/** 16.6 `200` (en yeni askıdan eskiye). */
export const suspendedUsersResponseSchema = pageSchema(suspendedUserSchema);
export type SuspendedUsersResponse = z.infer<typeof suspendedUsersResponseSchema>;

// ---------- 4.3 Panel durumu ----------

/** 4.3 sorgusu: `sinceEventId` isteğe bağlı UUID. */
export const opsStatusQuerySchema = z.strictObject({
  sinceEventId: uuidSchema.optional(),
});

/** Panelin okuduğu olayların en çok sayısı (4.3). */
export const OPS_STATUS_EVENTS_MAX = 100;

const percentSchema = z.number().min(0);

/** 4.3 `200` (kişisel veri yok, yalnız sayılar). */
export const opsStatusResponseSchema = z.strictObject({
  generatedAt: timestampSchema,
  disk: z.strictObject({ usedPercent: percentSchema.nullable() }),
  mediaQuota: z.strictObject({
    usedBytes: z.number().int().nonnegative(),
    limitBytes: z.number().int().positive(),
    usedPercent: percentSchema,
    shareBytes: z.number().int().nonnegative(),
  }),
  growth: z.strictObject({ mediaBytesPerDay30d: z.number().int().nullable() }),
  email: z.strictObject({
    day: z.string(),
    sent: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    usedPercent: percentSchema,
    registrationSent: z.number().int().nonnegative(),
  }),
  registrationStrictMode: z.boolean(),
  events: z
    .array(
      z.strictObject({
        id: uuidSchema,
        alertKey: z.string(),
        value: z.number().nullable(),
        createdAt: timestampSchema,
      }),
    )
    .max(OPS_STATUS_EVENTS_MAX),
  rateLimitedToday: z.record(z.string(), z.number().int().positive()),
  uploadFailedToday: z.strictObject({
    system: z.number().int().nonnegative(),
    sweep: z.number().int().nonnegative(),
    crash: z.number().int().nonnegative(),
    crashUser: z.number().int().nonnegative(),
  }),
  cleanupToday: z.strictObject({
    done: z.number().int().nonnegative(),
    failed: z.strictObject({
      device: z.number().int().nonnegative(),
      rejected: z.number().int().nonnegative(),
      quota: z.number().int().nonnegative(),
      timeout: z.number().int().nonnegative(),
      crash: z.number().int().nonnegative(),
      crashUser: z.number().int().nonnegative(),
      system: z.number().int().nonnegative(),
      sweep: z.number().int().nonnegative(),
    }),
  }),
});
export type OpsStatusResponse = z.infer<typeof opsStatusResponseSchema>;
