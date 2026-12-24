// Hesap ve oturumdaki kullanıcı uçları (sözleşme bölüm 5 ve 6). İstek şemaları `strict`tir:
// bilinmeyen alan `400 VALIDATION_ERROR` (1.5).
import { z } from 'zod';
import { activitySchema, consentActionSchema } from '../enums.ts';
import { avatarIdSchema } from '../avatars.ts';
import { cityIdSchema } from '../cities.ts';
import {
  birthDateSchema,
  displayNameSchema,
  identifierSchema,
  passwordSchema,
  sessionTokenSchema,
  timeZoneSchema,
  timestampSchema,
  userEmailSchema,
  usernameSchema,
  uuidSchema,
  verificationCodeSchema,
} from '../primitives.ts';
import { locationConsentSchema, meSchema, preferencesSchema } from '../types.ts';

/**
 * Belge ve metin sürümlerinin üst sınırı (rev. 1.9.2, Kugisaki K4 K-1): sürümler küçük tam sayılardır;
 * sınır veritabanının `INTEGER` kolonunu taşırmayı (`500`) önler. Aşan değer `400 VALIDATION_ERROR`.
 */
export const DOCUMENT_VERSION_MAX = 10_000;

const documentVersionSchema = z.number().int().positive().max(DOCUMENT_VERSION_MAX);

// ---------- 5. Oturumsuz akışlar ----------

/** 5.1 `POST /api/v1/auth/register` isteği. */
export const registerRequestSchema = z.strictObject({
  email: userEmailSchema,
  username: usernameSchema,
  displayName: displayNameSchema,
  password: passwordSchema,
  birthDate: birthDateSchema,
  timeZone: timeZoneSchema,
  acceptedLegal: z.strictObject({
    TERMS_OF_USE: documentVersionSchema,
    COMMUNITY_GUIDELINES: documentVersionSchema,
  }),
});
export type RegisterRequest = z.input<typeof registerRequestSchema>;

/** 5.1, 5.3, 5.6 `202`: her yolda aynı biçim (1.11). */
export const challengeResponseSchema = z.strictObject({
  challengeId: uuidSchema,
  resendAvailableAt: timestampSchema,
  codeTtlSeconds: z.number().int().positive(),
});
export type ChallengeResponse = z.infer<typeof challengeResponseSchema>;

/**
 * 5.2 `POST /api/v1/auth/verify-email` isteği. `password` hesabın şifresidir (rev. 1.9.2, Ö-3): başkasının
 * e-postasıyla açılan hesabı, kodu giren e-posta sahibi saldırganın şifresiyle doğrulayıp devralamasın.
 */
export const verifyEmailRequestSchema = z.strictObject({
  challengeId: uuidSchema,
  code: verificationCodeSchema,
  password: passwordSchema,
});
export type VerifyEmailRequest = z.input<typeof verifyEmailRequestSchema>;

/** 5.2 ve 5.4 `200`: jeton, bitiş ve `Me`. */
export const sessionResponseSchema = z.strictObject({
  token: sessionTokenSchema,
  expiresAt: timestampSchema,
  me: meSchema,
});
export type SessionResponse = z.infer<typeof sessionResponseSchema>;

/** 5.3 `POST /api/v1/auth/verify-email/resend` isteği (`previousChallengeId` isteğe bağlı). */
export const resendVerificationRequestSchema = z.strictObject({
  email: userEmailSchema,
  previousChallengeId: uuidSchema.optional(),
});
export type ResendVerificationRequest = z.input<typeof resendVerificationRequestSchema>;

/** 5.4 `POST /api/v1/auth/login` isteği. */
export const loginRequestSchema = z.strictObject({
  identifier: identifierSchema,
  password: passwordSchema,
});
export type LoginRequest = z.input<typeof loginRequestSchema>;

/** 5.6 `POST /api/v1/auth/password-reset/request` isteği. */
export const passwordResetRequestSchema = z.strictObject({
  email: userEmailSchema,
});
export type PasswordResetRequest = z.input<typeof passwordResetRequestSchema>;

/** 5.7 `POST /api/v1/auth/password-reset/confirm` isteği (`204`). Önce biçim, sonra kod. */
export const passwordResetConfirmRequestSchema = z.strictObject({
  challengeId: uuidSchema,
  code: verificationCodeSchema,
  newPassword: passwordSchema,
});
export type PasswordResetConfirmRequest = z.input<typeof passwordResetConfirmRequestSchema>;

/** 5.8 `POST /api/v1/auth/account-deletion` (şifreyle, oturumsuz; `204`). `confirm` yalnız `true`. */
export const accountDeletionRequestSchema = z.strictObject({
  identifier: identifierSchema,
  password: passwordSchema,
  confirm: z.literal(true),
});
export type AccountDeletionRequest = z.input<typeof accountDeletionRequestSchema>;

// ---------- 6. Oturumdaki kullanıcı ----------

/** 6.1 `GET /api/v1/me`, 6.2 ve 6.4 `200`: `{ me }`. */
export const meResponseSchema = z.strictObject({ me: meSchema });
export type MeResponse = z.infer<typeof meResponseSchema>;

/** 6.2 `PATCH /api/v1/me` isteği (ilk sürümde tek alan). */
export const updateMeRequestSchema = z.strictObject({
  displayName: displayNameSchema,
});
export type UpdateMeRequest = z.input<typeof updateMeRequestSchema>;

/** 6.3 `PUT /api/v1/me/password` isteği (`204`). */
export const changePasswordRequestSchema = z.strictObject({
  currentPassword: passwordSchema,
  newPassword: passwordSchema,
});
export type ChangePasswordRequest = z.input<typeof changePasswordRequestSchema>;

/**
 * 6.4 `POST /api/v1/me/legal-acceptances` isteği. Yalnız bekleyen belgeler de gönderilebilir;
 * başka alan yok (`birthDate` dahil, S-226 = B).
 */
export const legalAcceptancesRequestSchema = z.strictObject({
  accepted: z.strictObject({
    TERMS_OF_USE: documentVersionSchema.optional(),
    COMMUNITY_GUIDELINES: documentVersionSchema.optional(),
  }),
});
export type LegalAcceptancesRequest = z.input<typeof legalAcceptancesRequestSchema>;

/**
 * 6.5 `PATCH /api/v1/me/preferences` isteği. Gönderilmeyen alan değişmez.
 * `cityId` ve `lastActivity` için `null` = sil. `avatarId` için `null` REDDEDİLİR
 * (seçim kaldırılamaz, rev. 1.7); değer tam sayı 1..20 olmalıdır.
 */
export const updatePreferencesRequestSchema = z.strictObject({
  cityId: cityIdSchema.nullable().optional(),
  lastActivity: activitySchema.nullable().optional(),
  avatarId: avatarIdSchema.optional(),
});
export type UpdatePreferencesRequest = z.input<typeof updatePreferencesRequestSchema>;

/** 6.5 `200`. */
export const preferencesResponseSchema = z.strictObject({ preferences: preferencesSchema });
export type PreferencesResponse = z.infer<typeof preferencesResponseSchema>;

/** 6.6 `PUT /api/v1/me/location-consent` isteği. */
export const locationConsentRequestSchema = z.strictObject({
  action: consentActionSchema,
  textVersion: documentVersionSchema,
});
export type LocationConsentRequest = z.input<typeof locationConsentRequestSchema>;

/** 6.6 `200`. */
export const locationConsentResponseSchema = z.strictObject({
  locationConsent: locationConsentSchema,
});
export type LocationConsentResponse = z.infer<typeof locationConsentResponseSchema>;

/** 6.7 `POST /api/v1/me/account-deletion` isteği (`204`). */
export const meAccountDeletionRequestSchema = z.strictObject({
  password: passwordSchema,
  confirm: z.literal(true),
});
export type MeAccountDeletionRequest = z.input<typeof meAccountDeletionRequestSchema>;

/** Rozet sayıları en çok 100'e kadar sayılır (6.8; istemci "99+" gösterir). */
export const BADGE_COUNT_CAP = 100;

/** 6.8 `GET /api/v1/badges` `200`. `openModerationCases` rol `USER`'da `null`. */
export const badgesResponseSchema = z.strictObject({
  pendingFriendRequests: z.number().int().nonnegative(),
  unreadNotifications: z.number().int().nonnegative().max(BADGE_COUNT_CAP),
  openModerationCases: z.number().int().nonnegative().max(BADGE_COUNT_CAP).nullable(),
});
export type BadgesResponse = z.infer<typeof badgesResponseSchema>;
