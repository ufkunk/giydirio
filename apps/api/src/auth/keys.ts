// Kişisel değerlerin özetleri (şema 3.2). Hiçbir tabloda e-posta (`users` dışında), IP, tanımlayıcı
// veya kod düz durmaz.
import type { AppConfig } from '../context.ts';
import { hmacSha256 } from '../lib/crypto.ts';
import { normalizeIp } from '../rate-limit/limiter.ts';

type Keys = Pick<AppConfig, 'ipHmacKey' | 'codeHmacKey' | 'emailBlockHmacKey'>;

/** `verification_codes.target_email_hmac`, `code_ip_lockouts`, `code_email_blocks`, `email_code_cap_streaks`. */
export function targetEmailHmac(keys: Keys, email: string): Uint8Array<ArrayBuffer> {
  return hmacSha256(keys.codeHmacKey, `email:${email}`);
}

/** `verification_codes.requester_ip_hmac`, `code_ip_lockouts.requester_ip_hmac`. */
export function requesterIpHmac(keys: Keys, ip: string): Uint8Array<ArrayBuffer> {
  return hmacSha256(keys.ipHmacKey, normalizeIp(ip));
}

/** Kodun özeti; challenge kimliğine bağlıdır (aynı kod başka challenge'da eşleşmez). */
export function codeHmac(keys: Keys, challengeId: string, code: string): Uint8Array<ArrayBuffer> {
  return hmacSha256(keys.codeHmacKey, `code:${challengeId}:${code}`);
}

/** `email_block_list.email_hmac` (mimari 4.2). */
export function emailBlockHmac(keys: Keys, email: string): Uint8Array<ArrayBuffer> {
  return hmacSha256(keys.emailBlockHmacKey, email);
}

/** İki parçalı sayaç anahtarı (`IDENTIFIER_IP`, `TARGET_EMAIL_IP`; şema 3.2 `key_hash`). */
export function pairKey(value: string, ip: string): string {
  return `${value}\u0000${normalizeIp(ip)}`;
}

/**
 * Eşit iş dolgusunun anahtar öneki (1.11): bir yol sayaç yazarken öbürü yazmıyorsa, yazmayan yol aynı
 * kurala aynı yazıyı bu önekli anahtara yapar (commit süresi hesabın varlığını sızdırmasın). Özeti
 * gerçek anahtarınkinden farklıdır (`GLOBAL` türünde de, `RateLimiter.keyHash`): gerçek sayacı artırmaz,
 * sınır, sıkı mod veya e-posta doğurmaz. Tek okunduğu yer 5.4'tür: dolgu sayacı 50'ye varınca yalnız
 * bir dolgu yazısı daha yapılır. Satır, süresi dolunca saatlik temizlikte silinir.
 */
export const EQUAL_WORK_PAD = 'esit-is:';

/** /24 bloğu (IPv4) veya /64 öneki (IPv6): kayıt sıkı modu (mimari 4.3). */
export function networkBlockKey(ip: string): string {
  const n = normalizeIp(ip);
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(n);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  const parts = n.split(':');
  return `${parts.slice(0, 4).join(':')}::/64`;
}
