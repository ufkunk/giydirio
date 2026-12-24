// `Idempotency-Key` ve `X-Install-Id` (sözleşme 1.3, 1.10). Yönetici kararı (K1): başlık doğrulamadan
// önce küçük harfe çevrilir. Kurulum kimliği düz saklanmaz: HMAC-SHA256(KOMBIN_IP_HMAC_KEY,
// 'cleanup:' ‖ kimlik) (şema 3.3 `uploader_install_hash`); log satırına yazılmaz (1.12).
import { HEADERS, UUID_V4_PATTERN } from '@kombin/contract';
import type { FastifyRequest } from 'fastify';
import { validationError } from '../errors.ts';
import { hmacSha256 } from '../lib/crypto.ts';

function headerValue(request: FastifyRequest, name: string): string | undefined {
  const raw = request.headers[name];
  return typeof raw === 'string' ? raw : undefined;
}

/** Başlıktaki UUID v4 (küçük harfe çevrilmiş); yoksa `undefined`, bozuksa `null`. */
export function headerUuid(request: FastifyRequest, name: string): string | null | undefined {
  const raw = headerValue(request, name);
  if (raw === undefined) return undefined;
  const value = raw.trim().toLowerCase();
  return UUID_V4_PATTERN.test(value) ? value : null;
}

/** Zorunlu başlık: yoksa veya bozuksa `400 VALIDATION_ERROR` (alan yolu başlık adı, değer yok). */
export function requiredHeaderUuid(request: FastifyRequest, name: string, label: string): string {
  const value = headerUuid(request, name);
  if (value === undefined) throw validationError([{ path: label, issue: 'required' }]);
  if (value === null) throw validationError([{ path: label, issue: 'invalid' }]);
  return value;
}

export function idempotencyKey(request: FastifyRequest): string {
  return requiredHeaderUuid(request, HEADERS.idempotencyKey, 'Idempotency-Key');
}

/** Kurulum özeti (32 bayt). */
export function installHash(hmacKey: string, installId: string): Uint8Array<ArrayBuffer> {
  return hmacSha256(hmacKey, `cleanup:${installId}`);
}
