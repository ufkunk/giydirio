// Yol önekleri, istemci başlıkları ve sürüm kontrolü (sözleşme 1.1, 1.3; mimari 8.7).
import { z } from 'zod';

export const API_PREFIX = '/api/v1';
/** Sürümsüz sağlık denetimi (4.1). */
export const HEALTH_PATH = '/api/health';

/** İstemci başlıkları (1.3). Node HTTP başlık adlarını küçük harfe çevirir. */
export const HEADERS = {
  authorization: 'authorization',
  appVersion: 'x-app-version',
  installId: 'x-install-id',
  idempotencyKey: 'idempotency-key',
  retryAfter: 'retry-after',
} as const;

/** `X-App-Version`: semver `MAJOR.MINOR.PATCH`. Biçim bozuksa sunucu başlığı yok sayar. */
export const APP_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const appVersionSchema = z.string().regex(APP_VERSION_PATTERN);

/** `KOMBIN_MIN_APP_VERSION` varsayılanı: `0.0.0` = denetim kapalı. */
export const DEFAULT_MIN_APP_VERSION = '0.0.0';

function parseVersion(version: string): [number, number, number] | null {
  const match = APP_VERSION_PATTERN.exec(version);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** İki semver'i karşılaştırır: a < b → -1, eşit → 0, a > b → 1. Biçim bozuksa hata atar. */
export function compareAppVersions(a: string, b: string): -1 | 0 | 1 {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) {
    throw new RangeError('Geçersiz sürüm biçimi (MAJOR.MINOR.PATCH bekleniyor)');
  }
  for (let i = 0; i < 3; i++) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

/**
 * İstek `426 APP_UPDATE_REQUIRED` almalı mı (1.3)? Başlık yoksa veya biçimi bozuksa denetim
 * yapılmaz (`false`). Muaf uçların listesi sunucudadır.
 */
export function requiresAppUpdate(appVersion: string | undefined, minAppVersion: string): boolean {
  if (appVersion === undefined || !APP_VERSION_PATTERN.test(appVersion)) return false;
  return compareAppVersions(appVersion, minAppVersion) < 0;
}
