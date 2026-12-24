// Rastgele değerler: oturum jetonu (1.2), doğrulama kodu (5.0), challenge kimliği.
import { randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { sha256 } from './crypto.ts';

/** 256 bit, base64url dolgusuz, 43 karakter (1.2). */
export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Sunucuda yalnız SHA-256 özeti saklanır (`sessions.token_hash`). */
export function sessionTokenHash(token: string): Uint8Array<ArrayBuffer> {
  return sha256(token);
}

/** 6 haneli, kriptografik rastgele kod (baştaki sıfırlar korunur). */
export function newVerificationCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** UUID v4, küçük harf. */
export function newId(): string {
  return randomUUID();
}

/** Sabit süreli bayt karşılaştırma (uzunluk farkı da `false`). */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Tuzak satırın `code_hmac`'i: 32 rastgele bayt (hiçbir kodun HMAC'i olamaz). */
export function randomDigest(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(randomBytes(32));
}
