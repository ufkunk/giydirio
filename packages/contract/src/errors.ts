// Hata kodları ve hata gövdesi (sözleşme 1.7, bölüm 3). Sıra sözleşmedeki tabloyla aynıdır.
// `message` kullanıcıya gösterilebilir Türkçe metindir; istemci davranışını yalnız `code` seçer.
import { z } from 'zod';

export interface ErrorCodeDefinition {
  readonly status: number;
  /** Sözleşme bölüm 3'teki metin. `null`: JSON gövdesi yok (web sayfası, ör. ORIGIN_REJECTED). */
  readonly message: string | null;
}

export const ERROR_CODES = {
  VALIDATION_ERROR: { status: 400, message: 'Gönderilen bilgiler geçersiz.' },
  INVALID_CURSOR: { status: 400, message: 'Liste yenilenmeli.' },
  INVALID_TIME_ZONE: { status: 400, message: 'Telefonunun saat dilimi tanınmadı.' },
  INVALID_CODE: { status: 400, message: 'Kod hatalı.' },
  CODE_EXPIRED: { status: 400, message: 'Kodun süresi doldu. Yeni kod iste.' },
  CODE_LOCKED: { status: 400, message: 'Çok fazla yanlış deneme. Yeni kod iste.' },
  WRONG_PASSWORD: { status: 400, message: 'Şifren hatalı.' },
  UNAUTHORIZED: { status: 401, message: 'Oturumun sona erdi, yeniden giriş yap.' },
  INVALID_CREDENTIALS: { status: 401, message: 'E-posta/kullanıcı adı veya şifre hatalı.' },
  ACCOUNT_SUSPENDED: {
    status: 403,
    message: 'Hesabın kurallara aykırılık nedeniyle askıya alındı.',
  },
  LEGAL_ACCEPTANCE_REQUIRED: {
    status: 403,
    message: 'Devam etmek için güncellenen sözleşmeyi kabul etmelisin.',
  },
  LOCATION_CONSENT_REQUIRED: {
    status: 403,
    message: 'Konumunu kullanmak için önce izin vermelisin.',
  },
  FORBIDDEN: { status: 403, message: 'Bu işlem için yetkin yok.' },
  NOT_FRIENDS: { status: 403, message: 'Paylaşımları yalnız arkadaşları görebilir.' },
  ORIGIN_REJECTED: { status: 403, message: null },
  NOT_FOUND: { status: 404, message: 'Bulunamadı.' },
  USERNAME_TAKEN: { status: 409, message: 'Bu kullanıcı adı alınmış.' },
  LEGAL_VERSION_MISMATCH: { status: 409, message: 'Sözleşme güncellendi, yeniden oku.' },
  WARDROBE_FULL: {
    status: 409,
    message: 'Gardırobun dolu (300 parça). Yeni eklemek için kullanmadığın parçaları sil.',
  },
  ALREADY_FRIENDS: { status: 409, message: 'Zaten arkadaşsınız.' },
  REQUEST_NOT_PENDING: { status: 409, message: 'Bu istek artık geçerli değil.' },
  ALREADY_SHARED: { status: 409, message: 'Bu kombini zaten paylaştın.' },
  SHARE_WINDOW_CLOSED: { status: 409, message: 'Bu kombin artık paylaşılamaz.' },
  SHARE_HIDDEN: { status: 409, message: 'Gizlenen paylaşımın açıklaması düzenlenemez.' },
  ALREADY_REPORTED: { status: 409, message: 'Bunu zaten şikayet ettin.' },
  CASE_CLOSED: { status: 409, message: 'Bu şikayet zaten sonuçlandı.' },
  ACTION_NOT_AVAILABLE: { status: 409, message: 'Bu işlem bu kayıt için yapılamaz.' },
  ITEM_STILL_PROCESSING: { status: 409, message: 'Parça henüz işleniyor.' },
  CLEANUP_CLOSED: { status: 409, message: 'Bu parçanın arka planı artık temizlenemez.' },
  CUTOUT_INVALID: { status: 422, message: 'Kesik görüntü kabul edilmedi.' },
  PAYLOAD_TOO_LARGE: { status: 413, message: 'Fotoğraf çok büyük, başka bir fotoğraf seç.' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, message: 'İstek biçimi desteklenmiyor.' },
  UNSUPPORTED_IMAGE_TYPE: {
    status: 422,
    message: 'Bu dosya türü desteklenmiyor. JPEG, PNG veya WebP seç.',
  },
  IMAGE_TOO_LARGE: {
    status: 422,
    message: 'Fotoğrafın çözünürlüğü çok yüksek, başka bir fotoğraf seç.',
  },
  AGE_RESTRICTED: {
    status: 422,
    message: 'Bu uygulamayı kullanmak için en az 16 yaşında olmalısın.',
  },
  BANNED_CONTENT: {
    status: 422,
    message: 'Bu metin topluluk kurallarına aykırı bir ifade içeriyor. Düzenleyip tekrar dene.',
  },
  CANNOT_TARGET_SELF: { status: 422, message: 'Bu işlemi kendine yapamazsın.' },
  INVALID_OUTFIT: { status: 422, message: 'Bu parçalar bir kombin oluşturmuyor.' },
  ITEM_NOT_READY: { status: 422, message: 'Parçalardan biri hazır değil.' },
  INVALID_SHARE_ITEMS: { status: 422, message: 'Seçilen parçalar bu kombinde yok.' },
  UNKNOWN_CITY: { status: 422, message: 'Şehir bulunamadı.' },
  APP_UPDATE_REQUIRED: { status: 426, message: 'Uygulamanın yeni sürümünü yükle.' },
  RATE_LIMITED: {
    status: 429,
    message: 'Çok fazla istek gönderdin, biraz sonra tekrar dene.',
  },
  LOGIN_LOCKED: {
    status: 429,
    message: 'Çok fazla hatalı deneme. 15 dakika sonra tekrar dene.',
  },
  UPLOAD_FAILURE_LIMIT: {
    status: 429,
    message: 'Son yüklemelerin işlenemedi. Bir süre sonra tekrar dene.',
  },
  UPLOAD_PROCESSING_LIMIT: {
    status: 429,
    message: 'Önceki fotoğrafların hâlâ işleniyor. Biraz sonra kendiliğinden devam edecek.',
  },
  FRIEND_REQUEST_LIMIT: {
    status: 429,
    message: 'Şimdilik istek sınırına ulaştın, daha sonra tekrar dene.',
  },
  REPORT_LIMIT: {
    status: 429,
    message: 'Şimdilik şikayet sınırına ulaştın, daha sonra tekrar dene.',
  },
  REGISTRATION_NETWORK_BLOCKED: {
    status: 429,
    message:
      'Bu ağdan şu an kayıt alınamıyor, başka bir bağlantıyla (Wi-Fi / mobil veri) dene veya biraz sonra tekrar dene.',
  },
  INTERNAL_ERROR: { status: 500, message: 'Bir şeyler ters gitti, tekrar dene.' },
  REGISTRATION_UNAVAILABLE: {
    status: 503,
    message: 'Şu an yeni kayıt alamıyoruz, daha sonra tekrar dene.',
  },
  UPLOADS_PAUSED: {
    status: 503,
    message: 'Şu an yükleme yapılamıyor, daha sonra tekrar dene.',
  },
  WEATHER_UNAVAILABLE: { status: 503, message: 'Hava bilgisi alınamadı.' },
} as const satisfies Record<string, ErrorCodeDefinition>;

export type ErrorCode = keyof typeof ERROR_CODES;

export const ERROR_CODE_LIST = Object.keys(ERROR_CODES) as [ErrorCode, ...ErrorCode[]];
export const errorCodeSchema = z.enum(ERROR_CODE_LIST);

/** `VALIDATION_ERROR` ayrıntısındaki `issue` değerleri (sözleşme 1.7). */
export const VALIDATION_ISSUES = [
  'required',
  'invalid',
  'too_short',
  'too_long',
  'not_allowed',
] as const;
export const validationIssueSchema = z.enum(VALIDATION_ISSUES);
export type ValidationIssue = z.infer<typeof validationIssueSchema>;

/** `details.fields` öğesi: yalnız alan yolu ve sorun türü; değer içermez (1.12). */
export const validationFieldSchema = z.strictObject({
  path: z.string(),
  issue: validationIssueSchema,
});
export type ValidationField = z.infer<typeof validationFieldSchema>;

/**
 * Hata gövdesi (sözleşme 1.7). `details` koda göre değişir (ör. `{ limit: 300 }`,
 * `{ retryAfterSeconds }`, `{ fields: [...] }`); burada genel kayıt olarak tanımlıdır.
 */
export const apiErrorBodySchema = z.strictObject({
  error: z.strictObject({
    code: errorCodeSchema,
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>;

/** Sözleşmedeki varsayılan mesajla hata gövdesi üretir (ORIGIN_REJECTED JSON gövdesi değildir). */
export function makeErrorBody(
  code: Exclude<ErrorCode, 'ORIGIN_REJECTED'>,
  details?: Record<string, unknown>,
): ApiErrorBody {
  const message = ERROR_CODES[code].message;
  return details === undefined
    ? { error: { code, message } }
    : { error: { code, message, details } };
}
