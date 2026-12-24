import { createHash, createHmac } from 'node:crypto';

/** HMAC-SHA256 (32 bayt). Sayaç anahtarları ve kurulum özetleri (şema 3.2 `key_hash`). */
export function hmacSha256(key: string, value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(createHmac('sha256', key).update(value, 'utf8').digest());
}

/** SHA-256 (32 bayt). */
export function sha256(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(createHash('sha256').update(value, 'utf8').digest());
}
