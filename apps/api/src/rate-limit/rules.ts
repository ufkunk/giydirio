// Hız sınırı kuralları (sözleşme 1.9, mimari 4.3, şema 3.2 "Kural kataloğu"). Kural adları şemadaki
// katalogla aynıdır; `ops_daily_counters` anahtarı `rate_limited:<kural>` (şema 3.9). Yeni uçlar
// kendi kurallarını buraya ekler (K4-K8). K4'te eklenen ve katalogda olmayan tek ad
// `register_block_hour` (sıkı modun "/24 bloğundan son 1 saatte 10 kayıt" sayımı; şemaya not).
import { RATE_LIMITS } from '@kombin/contract';
import type { RateLimitKeyType } from '../generated/prisma/enums.ts';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../lib/clock.ts';

export type RateWindow = 'minute' | 'hour' | 'day';

export interface RateLimitRule {
  /** Şema `rate_limit_counters.rule` (`^[a-z0-9_]{1,35}$`). */
  readonly name: string;
  readonly keyType: RateLimitKeyType;
  /** Sabit pencere: dakika / saat / UTC gün (şema 3.2 `window_start`). */
  readonly window: RateWindow;
  /** Pencerede izin verilen en çok istek; aşan istek reddedilir. */
  readonly limit: number;
}

/** Şema `rate_limit_counters_rule_format_chk`. */
export const RULE_NAME_PATTERN = /^[a-z0-9_]{1,35}$/;

const rule = (
  name: string,
  keyType: RateLimitKeyType,
  window: RateWindow,
  limit: number,
): RateLimitRule => ({ name, keyType, window, limit });

export const RULES = {
  /** Oturumsuz uçlar genel: IP başına dakikada 60 (5.x, `GET /meta`, hata kaydı, web sayfaları). */
  unauthIpMin: rule('unauth_ip_min', 'IP', 'minute', RATE_LIMITS.unauthenticatedPerMinutePerIp),
  /** `POST /client-errors`: IP başına saatte 20 (17.1, mimari 8.4). */
  clientErrorsIpHour: rule(
    'client_errors_ip_hour',
    'IP',
    'hour',
    RATE_LIMITS.clientErrorsPerHourPerIp,
  ),

  // ---------- K4: hesap (5.x) ----------
  /** Oturumlu uçlar genel (medya hariç): kullanıcı başına dakikada 600. */
  userGeneralMin: rule(
    'user_general_min',
    'USER',
    'minute',
    RATE_LIMITS.authenticatedPerMinutePerUser,
  ),
  registerIpHour: rule('register_ip_hour', 'IP', 'hour', RATE_LIMITS.registerPerHourPerIp),
  registerInstallHour: rule(
    'register_install_hour',
    'INSTALL',
    'hour',
    RATE_LIMITS.registerPerHourPerInstall,
  ),
  /** Sıkı mod tetiği: son saatte 30 kayıt e-postası (eşik, kapı değil; mimari 4.3). */
  registerEmailGlobalHour: rule('register_email_global_hour', 'GLOBAL', 'hour', 30),
  registerStrictIpDay: rule(
    'register_strict_ip_day',
    'IP',
    'day',
    RATE_LIMITS.registerStrictModePerDayPerIp,
  ),
  registerStrictInstallDay: rule(
    'register_strict_install_day',
    'INSTALL',
    'day',
    RATE_LIMITS.registerStrictModePerDayPerInstall,
  ),
  /** Sıkı modda: son 1 saatte 10+ kayıt isteği gelen /24 bloğu 24 sa engellenir. Her kayıtta sayılır. */
  registerBlockHour: rule('register_block_hour', 'IP_BLOCK_24', 'hour', 10),
  codeEmailIpDay: rule(
    'code_email_ip_day',
    'TARGET_EMAIL_IP',
    'day',
    RATE_LIMITS.codeEmailsPerDayPerTargetIp,
  ),
  codeEmailIpHour: rule(
    'code_email_ip_hour',
    'TARGET_EMAIL_IP',
    'hour',
    RATE_LIMITS.codesPerHourPerTargetIp,
  ),
  codeEmailDay: rule('code_email_day', 'TARGET_EMAIL', 'day', RATE_LIMITS.codesPerDayPerTarget),
  /** "Zaten hesabın var" / "hesap açılamıyor" 24 saatte 1 (UTC gün penceresi). */
  accountNoticeEmailDay: rule('account_notice_email_day', 'TARGET_EMAIL', 'day', 1),
  /** Kod kilidi bilgi e-postası günde 1 (mimari 4.2). */
  codeLockNoticeDay: rule('code_lock_notice_day', 'TARGET_EMAIL', 'day', 1),
  resetEmailIpHour: rule(
    'reset_email_ip_hour',
    'TARGET_EMAIL_IP',
    'hour',
    RATE_LIMITS.passwordResetPerHourPerTargetIp,
  ),
  resetIpHour: rule('reset_ip_hour', 'IP', 'hour', RATE_LIMITS.passwordResetPerHourPerIp),
  codeWrongIpHour: rule('code_wrong_ip_hour', 'IP', 'hour', RATE_LIMITS.wrongCodesPerHourPerIp),
  loginFailAccount: rule(
    'login_fail_account',
    'ACCOUNT',
    'hour',
    RATE_LIMITS.loginFailuresPerHourPerAccountAlert,
  ),
  loginAlertAccountDay: rule('login_alert_account_day', 'ACCOUNT', 'day', 1),
  passwordCheckUserHour: rule(
    'password_check_user_hour',
    'USER',
    'hour',
    RATE_LIMITS.wrongCurrentPasswordPerHourPerUser,
  ),

  // ---------- K5: yükleme ve medya (8.1, 8.10, 9.1) ----------
  /** Dosya sayacı (8.1, 8.10, 12.3 ortak): kullanıcı başına dakikada 120. */
  uploadFilesMin: rule('upload_files_min', 'USER', 'minute', RATE_LIMITS.uploadFilesPerMinute),
  /** Alınan bayt (ortak): saatte 524.288.000; koşullu bayt ayırmasıyla sayılır (8.1). */
  uploadBytesHour: rule('upload_bytes_hour', 'USER', 'hour', RATE_LIMITS.uploadBytesPerHour),
  /** Günlük içerik kaynaklı `FAILED` (8.1 "Başarısızlık"); yükleme anında okunur, worker artırır. */
  uploadFailedDay: rule('upload_failed_day', 'USER', 'day', RATE_LIMITS.uploadFailuresPerDay),
  /** Çökme freni sayacı (8.1 "Çökme freni"): eşik 2; isteği reddetmez. */
  uploadCrashDay: rule('upload_crash_day', 'USER', 'day', 2),
  // ---------- K6: hava (10.1) ----------
  /** Kullanıcı başına saatte 30 hava isteği (önbellekten dönenler dahil; 1.9). */
  weatherUserHour: rule('weather_user_hour', 'USER', 'hour', RATE_LIMITS.weatherPerHourPerUser),

  // ---------- K7: arama ve paylaşım (7.1, 12.3) ----------
  /** Kullanıcı adı araması: dakikada 30 (1.9). */
  userSearchMin: rule('user_search_min', 'USER', 'minute', RATE_LIMITS.userSearchPerMinute),
  /** Kullanıcı adı araması: günde 300 (UTC günü; rev. 1.1). */
  userSearchDay: rule('user_search_day', 'USER', 'day', RATE_LIMITS.userSearchPerDay),
  /** Saatte 30 yeni paylaşım (`200` dönen tekrarlar sayılmaz; mimari rev. 2.5). */
  shareCreateHour: rule('share_create_hour', 'USER', 'hour', RATE_LIMITS.sharesPerHour),

  // ---------- K8: panel durumu (4.3) ----------
  /** `GET /ops/status`: IP başına dakikada 10 (anahtar doğru da yanlış da sayılır). */
  opsStatusIpMin: rule('ops_status_ip_min', 'IP', 'minute', RATE_LIMITS.opsStatusPerMinutePerIp),

  /** Medya okuma (9.1): kullanıcı başına dakikada 1.500, API belleğinde (ayrı sayaç). */
  mediaReadsMin: rule('media_reads_min', 'USER', 'minute', RATE_LIMITS.mediaReadsPerMinutePerUser),
} as const satisfies Record<string, RateLimitRule>;

/** `429 UPLOAD_PROCESSING_LIMIT` reddinin panel anahtarı (sayım tablolardan; 1.9, rev. 1.4). */
export const UPLOAD_PROCESSING_REJECTION = 'upload_processing';

/**
 * `429 FRIEND_REQUEST_LIMIT` reddinin panel anahtarı (7.8). Sayım `friend_requests` tablosundan
 * yapılır (kayan 24 saat, geri çekilenler dahil; şema A-2), `rate_limit_counters` kuralı değildir.
 */
export const FRIEND_REQUEST_REJECTION = 'friend_request_24h';

/**
 * `429 REPORT_LIMIT` reddinin panel anahtarı (15.1). Sayım `reports` tablosundan yapılır (kayan 24
 * saat, yalnız kabul edilen şikayetler; K8), `rate_limit_counters` kuralı değildir.
 */
export const REPORT_REJECTION = 'report_24h';

/**
 * Kilitli (blocked_until) kurallar: sayaç eşiğe ulaşınca satır `blocked_until` alır (şema 3.2
 * "Giriş kilidi", "Kayıt sıkı modu"). `auth/locks.ts` yazar ve okur.
 */
export const LOCK_RULES = {
  /** Art arda 5 hatalı → tanımlayıcı + IP 15 dk (gün penceresi, başarılı giriş siler). */
  loginFailIdentifierIp: {
    name: 'login_fail_identifier_ip',
    keyType: 'IDENTIFIER_IP',
    window: 'day',
    threshold: RATE_LIMITS.loginFailuresBeforeLock,
    blockMs: RATE_LIMITS.loginLockMinutes * MINUTE_MS,
    resetOnBlock: true,
  },
  /** IP başına saatte 30 hatalı → 15 dk. */
  loginFailIp: {
    name: 'login_fail_ip',
    keyType: 'IP',
    window: 'hour',
    threshold: RATE_LIMITS.loginFailuresPerHourPerIp,
    blockMs: RATE_LIMITS.loginLockMinutes * MINUTE_MS,
    resetOnBlock: false,
  },
} as const satisfies Record<
  string,
  {
    name: string;
    keyType: RateLimitKeyType;
    window: RateWindow;
    threshold: number;
    blockMs: number;
    resetOnBlock: boolean;
  }
>;

export type LockRule = (typeof LOCK_RULES)[keyof typeof LOCK_RULES];

/** Engel/durum satırları (pencere = engelin başladığı an; şema 3.2 kayıt sıkı modu). */
export const STATE_RULES = {
  registerStrictMode: { name: 'register_strict_mode', keyType: 'GLOBAL' },
  registerStrictIp: { name: 'register_strict_ip', keyType: 'IP' },
  registerStrictBlock: { name: 'register_strict_block', keyType: 'IP_BLOCK_24' },
} as const satisfies Record<string, { name: string; keyType: RateLimitKeyType }>;

export type StateRule = (typeof STATE_RULES)[keyof typeof STATE_RULES];

const WINDOW_MS: Readonly<Record<RateWindow, number>> = {
  minute: MINUTE_MS,
  hour: HOUR_MS,
  day: DAY_MS,
};

/**
 * Sabit pencerenin başı ve sonu (UTC). Dakika, saat ve gün sınırları epoch'a göre tam bölündüğü için
 * UTC dakika/saat/gün başıyla aynıdır. Satırın silinme anı (`expires_at`) pencerenin sonudur;
 * IP özetli satırlar böylece en çok 24 saat yaşar (şema 3.2 CHECK).
 */
export function windowBounds(window: RateWindow, now: Date): { start: Date; end: Date } {
  const size = WINDOW_MS[window];
  const start = Math.floor(now.getTime() / size) * size;
  return { start: new Date(start), end: new Date(start + size) };
}
