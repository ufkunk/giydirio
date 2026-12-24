// Temel değer şemaları ve metin kuralları (sözleşme 1.5, 1.6).
import { z } from 'zod';
import { FIELD_LIMITS } from './limits.ts';

// ---------- Metin normalleştirme (1.5) ----------

/** Unicode NFC + baştaki/sondaki boşluğu kırpma. Şifrelere uygulanmaz. */
export function normalizeText(value: string): string {
  return value.normalize('NFC').trim();
}

/** Çok satırlı alanlar (`caption`, şikayet `description`): ayrıca `\r\n` ve `\r` → `\n`. */
export function normalizeMultilineText(value: string): string {
  return normalizeText(value.replace(/\r\n?/g, '\n'));
}

/** Uzunluk Unicode karakter (code point) olarak sayılır (1.5). */
export function codePointLength(value: string): number {
  let count = 0;
  for (const _ of value) count++;
  return count;
}

const FORBIDDEN_INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const ZWJ = '‍';

/**
 * Görünmez ve yön karakterleri (1.5): `Cc`, `Cf`, `Zl`, `Zp` reddedilir.
 * İstisnalar: ZWJ (U+200D, emoji dizileri) her zaman; `\n` yalnız çok satırlı alanlarda.
 */
export function hasForbiddenInvisibleChars(
  value: string,
  options: { multiline: boolean },
): boolean {
  for (const ch of value) {
    if (!FORBIDDEN_INVISIBLE.test(ch)) continue;
    if (ch === ZWJ) continue;
    if (options.multiline && ch === '\n') continue;
    return true;
  }
  return false;
}

/** Code point uzunluğu denetimi; zod'un `too_small`/`too_big` sorunlarını üretir. */
export function codePointLengthBetween(min: number, max: number) {
  return (value: string, ctx: z.RefinementCtx) => {
    const length = codePointLength(value);
    if (length < min) {
      ctx.addIssue({
        code: 'too_small',
        origin: 'string',
        minimum: min,
        inclusive: true,
        input: value,
      });
    } else if (length > max) {
      ctx.addIssue({
        code: 'too_big',
        origin: 'string',
        maximum: max,
        inclusive: true,
        input: value,
      });
    }
  };
}

// ---------- Kimlikler, zaman (1.6) ----------

/** Dışarı görünen kimlikler: UUID v4, küçük harf (1.6, mimari 6.6). */
export const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const uuidSchema = z.string().regex(UUID_V4_PATTERN);

/** ISO 8601, UTC, milisaniyeli: "2026-12-09T08:15:30.123Z". */
export const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const timestampSchema = z.string().regex(TIMESTAMP_PATTERN);

const LOCAL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` biçiminde ve takvimde var olan bir gün mü? */
export function isValidCalendarDate(value: string): boolean {
  const match = LOCAL_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/** Yerel tarih "YYYY-MM-DD" (1.6). */
export const localDateSchema = z.string().refine(isValidCalendarDate);

/** `outfitKey`: 64 karakter küçük harf hex (1.6, şema 3.4). */
export const outfitKeySchema = z.string().regex(/^[0-9a-f]{64}$/);

// ---------- Alan kuralları (1.5 tablo) ----------

/** `email`: 3-254 karakter, `local@domain`; `trim().toLowerCase()` ile saklanır ve karşılaştırılır. */
export const emailSchema = z
  .string()
  .transform((value) => normalizeText(value).toLowerCase())
  .superRefine(codePointLengthBetween(FIELD_LIMITS.email.min, FIELD_LIMITS.email.max))
  .refine((value) => /^[^\s@]+@[^\s@]+$/u.test(value));

/**
 * Mağaza deneme hesabının örnek arkadaşlarına ayrılmış, teslim edilemeyen e-posta alanı (sözleşme
 * 19.1, karar 49). Şemada örnek hesap sütunu yoktur; örnek hesap bu alandan tanınır. Bu yüzden kimse
 * bu alanla kayıt olamaz ve kod isteyemez (rev. 1.12.7, K9 K-2).
 */
export const SAMPLE_ACCOUNT_EMAIL_DOMAIN = 'ornek.invalid';

/** E-posta bu ayrılmış alanda mı (normalize edilmiş, küçük harfli değer)? */
export function isSampleAccountEmail(email: string): boolean {
  return email.endsWith(`@${SAMPLE_ACCOUNT_EMAIL_DOMAIN}`);
}

/**
 * Kullanıcının yazdığı e-posta (5.1 kayıt, 5.3 kod yeniden gönderme, 5.6 ve web 18.2 sıfırlama):
 * `emailSchema` + ayrılmış örnek alanı reddedilir (`400 VALIDATION_ERROR`).
 */
export const userEmailSchema = emailSchema.refine((value) => !isSampleAccountEmail(value));

/** `username`: `^[A-Za-z0-9_]{3,20}$`, yazıldığı biçimde saklanır. */
export const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
export const usernameSchema = z
  .string()
  .transform(normalizeText)
  .refine((value) => USERNAME_PATTERN.test(value));

/** `identifier` (giriş, şifreyle silme): `@` içeriyorsa e-posta, yoksa kullanıcı adı (1.5). */
export function identifierKind(identifier: string): 'EMAIL' | 'USERNAME' {
  return identifier.includes('@') ? 'EMAIL' : 'USERNAME';
}

export const identifierSchema = z
  .string()
  .transform(normalizeText)
  .refine((value) =>
    identifierKind(value) === 'EMAIL'
      ? emailSchema.safeParse(value).success
      : USERNAME_PATTERN.test(value),
  );

/** `displayName`: 1-40; harf (\p{L}, \p{M}), rakam, boşluk ve `. ' _ -`; en az bir harf veya rakam. */
const DISPLAY_NAME_CHARS = /^[\p{L}\p{M}\p{Nd} .'_-]+$/u;
const LETTER_OR_DIGIT = /[\p{L}\p{Nd}]/u;
export const displayNameSchema = z
  .string()
  .transform(normalizeText)
  .superRefine(codePointLengthBetween(FIELD_LIMITS.displayName.min, FIELD_LIMITS.displayName.max))
  .refine((value) => DISPLAY_NAME_CHARS.test(value) && LETTER_OR_DIGIT.test(value));

/** `password`, `newPassword`: 8-128 karakter; başka kural yok; kırpılmaz, normalleştirilmez. */
export const passwordSchema = z
  .string()
  .superRefine(codePointLengthBetween(FIELD_LIMITS.password.min, FIELD_LIMITS.password.max));

/**
 * `birthDate`: `YYYY-MM-DD`, geçerli takvim günü, 1900-01-01'den önce değil.
 * "Bugünden sonra değil" denetimi istekteki `timeZone`'a bağlı olduğu için sunucudadır (5.1).
 */
export const birthDateSchema = localDateSchema.refine(
  (value) => value >= FIELD_LIMITS.birthDateMin,
);

/**
 * `timeZone`: IANA adı. Listede olup olmadığını sunucu denetler (`400 INVALID_TIME_ZONE`,
 * `VALIDATION_ERROR` değil); burada yalnız boş olmayan dizedir.
 */
export const timeZoneSchema = z.string().min(1);

/** `caption`: 0-2.200; çok satırlı; görünmez karakter kuralı. */
export const captionSchema = z
  .string()
  .transform(normalizeMultilineText)
  .superRefine(codePointLengthBetween(FIELD_LIMITS.caption.min, FIELD_LIMITS.caption.max))
  .refine((value) => !hasForbiddenInvisibleChars(value, { multiline: true }));

/** Şikayet `description`: 0-500; çok satırlı; görünmez karakter kuralı. */
export const reportDescriptionSchema = z
  .string()
  .transform(normalizeMultilineText)
  .superRefine(
    codePointLengthBetween(FIELD_LIMITS.reportDescription.min, FIELD_LIMITS.reportDescription.max),
  )
  .refine((value) => !hasForbiddenInvisibleChars(value, { multiline: true }));

/** Doğrulama/sıfırlama kodu: tam 6 rakam (5.2, 5.7). */
export const verificationCodeSchema = z.string().regex(/^\d{6}$/);

/** Oturum jetonu: base64url, dolgusuz, 43 karakter (1.2). */
export const sessionTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
