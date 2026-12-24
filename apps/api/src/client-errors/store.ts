// İstemci hata kaydı tablosu (`client_errors`, şema 3.9; sözleşme 17.1; mimari 8.4).
import type { ClientErrorRequest } from '@kombin/contract';
import { FIELD_LIMITS } from '@kombin/contract';
import type { PrismaClient, Tx } from '../db.ts';
import { DAY_MS, HOUR_MS } from '../lib/clock.ts';
import { sha256 } from '../lib/crypto.ts';
import { maskMessage, maskScreen, maskStack, maskVersion } from './mask.ts';

export const CLIENT_ERROR_LIMITS = {
  /** Aynı özet bu süre içinde gelirse yeni satır yazılmaz, sayaç artar. */
  dedupWindowMs: HOUR_MS,
  /** Tablo bu sayıyı geçmişse yeni kayıt saatlik iş çalışana kadar yazılmaz (yanıt yine 204). */
  writeCap: 20_000,
  /** Saatlik iş bu sayının üstündeki en eski satırları siler. */
  keepRows: 10_000,
  retentionMs: 30 * DAY_MS,
} as const;

export interface MaskedClientError {
  fingerprint: Uint8Array<ArrayBuffer>;
  message: string;
  stack: string;
  appVersion: string;
  osVersion: string;
  screen: string;
}

/** İstekteki alanları maskeler ve özetini (SHA-256(mesaj + yığın), maskelenmiş) çıkarır. */
export function maskClientError(input: ClientErrorRequest): MaskedClientError {
  const message = maskMessage(input.message);
  const stack = maskStack(input.stack ?? '');
  return {
    fingerprint: sha256(`${message}\u0000${stack}`),
    message,
    stack,
    appVersion: maskVersion(input.appVersion, FIELD_LIMITS.clientError.appVersion.max),
    osVersion: maskVersion(input.osVersion, FIELD_LIMITS.clientError.osVersion.max),
    screen: maskScreen(input.screen),
  };
}

export type RecordOutcome = 'inserted' | 'counted' | 'skipped';

/**
 * Kaydı yazar: aynı özet son 1 saatte varsa yalnız sayaç artar; tablo 20.000 satırı geçmişse hiçbir
 * şey yazılmaz. Satırda kullanıcı, kurulum kimliği ve IP yoktur.
 */
export async function recordClientError(
  prisma: PrismaClient,
  entry: MaskedClientError,
  now: Date,
): Promise<RecordOutcome> {
  // K1: aynı özet için eşzamanlı iki istek iki satır yazmasın. Şemada özet için benzersiz kısıt yok
  // (pencere 1 saat olduğundan kısıtla ifade edilemez); işlem boyunca özete bağlı danışma kilidi
  // alınır. Farklı özetler birbirini beklemez.
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CLIENT_ERROR_LOCK_CLASS}::int, ${fingerprintLockKey(entry.fingerprint)}::int)`;
    return recordLocked(tx, entry, now);
  });
}

/** Danışma kilidi ad alanı (iki tamsayılı biçimin ilk değeri); diğer kilitlerle çakışmasın. */
export const CLIENT_ERROR_LOCK_CLASS = 0x4b434531; // "KCE1"

function fingerprintLockKey(fingerprint: Uint8Array): number {
  return Buffer.from(fingerprint.buffer, fingerprint.byteOffset, 4).readInt32BE(0);
}

async function recordLocked(
  prisma: Tx,
  entry: MaskedClientError,
  now: Date,
): Promise<RecordOutcome> {
  const since = new Date(now.getTime() - CLIENT_ERROR_LIMITS.dedupWindowMs);
  const counted = await prisma.$executeRaw`
    UPDATE client_errors
       SET occurrence_count = occurrence_count + 1, last_seen_at = ${now}
     WHERE id = (SELECT id FROM client_errors
                  WHERE fingerprint = ${entry.fingerprint} AND first_seen_at > ${since}
                  ORDER BY first_seen_at DESC
                  LIMIT 1)`;
  if (counted > 0) return 'counted';

  // Sınırlı sayım: en çok writeCap + 1 satır okunur (tablonun tamamı sayılmaz).
  const [row] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n
      FROM (SELECT 1 FROM client_errors LIMIT ${CLIENT_ERROR_LIMITS.writeCap + 1}) AS capped`;
  if ((row?.n ?? 0) > CLIENT_ERROR_LIMITS.writeCap) return 'skipped';

  await prisma.clientError.create({
    data: {
      fingerprint: entry.fingerprint,
      message: entry.message,
      stack: entry.stack,
      appVersion: entry.appVersion,
      osVersion: entry.osVersion,
      screen: entry.screen,
      firstSeenAt: now,
      lastSeenAt: now,
    },
  });
  return 'inserted';
}

/**
 * Saatlik temizlik (`cleanup.hourly`, sözleşme 19.2): 30 günden eski satırlar ve en yeni 10.000'in
 * dışında kalan en eski satırlar silinir.
 */
export async function trimClientErrors(
  prisma: PrismaClient,
  now: Date,
): Promise<{ expired: number; overflow: number }> {
  const cutoff = new Date(now.getTime() - CLIENT_ERROR_LIMITS.retentionMs);
  const expired =
    await prisma.$executeRaw`DELETE FROM client_errors WHERE first_seen_at < ${cutoff}`;
  const overflow = await prisma.$executeRaw`
    DELETE FROM client_errors
     WHERE id IN (SELECT id FROM client_errors
                   ORDER BY first_seen_at DESC, id DESC
                   OFFSET ${CLIENT_ERROR_LIMITS.keepRows})`;
  return { expired, overflow };
}
