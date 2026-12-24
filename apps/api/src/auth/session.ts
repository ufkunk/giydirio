// Oturum jetonu (sözleşme 1.2, mimari 4.1): opak 256 bit jeton, yalnız SHA-256 özeti saklanır.
// Normal hesap 90 gün kayan (son kullanım en çok saatte bir yazılır), moderatör/sahip girişten 14 gün
// mutlak. Doğrulama her istekte tek sorgudur (oturum + kullanıcı + yasal kabul durumu), önbellek yok.
import { SESSION, type Role } from '@kombin/contract';
import type { PrismaClient, Tx } from '../db.ts';
import { DAY_MS, HOUR_MS } from '../lib/clock.ts';
import { newSessionToken, sessionTokenHash } from '../lib/tokens.ts';
import { LEGAL_DOCUMENT_VERSIONS } from '../legal/documents.ts';

const SLIDING_MS = SESSION.slidingDays * DAY_MS;
const PRIVILEGED_MS = SESSION.privilegedAbsoluteDays * DAY_MS;
/** `last_used_at` en çok saatte bir güncellenir (1.2). */
export const SESSION_TOUCH_INTERVAL_MS = HOUR_MS;

const BEARER_PATTERN = /^Bearer ([A-Za-z0-9_-]{43})$/;

export interface AuthSession {
  sessionId: string;
  userId: string;
  role: Role;
  /** Kabul edilmesi gereken belge var mı (1.4 "Yasal kabul bekliyor"). */
  legalPending: boolean;
}

/** `Authorization` başlığındaki jeton; yoksa veya biçimi bozuksa `null`. */
export function bearerToken(header: string | undefined): string | null {
  if (typeof header !== 'string') return null;
  return BEARER_PATTERN.exec(header)?.[1] ?? null;
}

export function isPrivileged(role: Role): boolean {
  return role === 'MODERATOR' || role === 'OWNER';
}

/** Yeni oturum (5.2, 5.4). Dönen `expiresAt` yanıttaki bitiştir. */
export async function createSession(
  tx: Tx | PrismaClient,
  userId: string,
  role: Role,
  now: Date,
): Promise<{ token: string; expiresAt: Date }> {
  const token = newSessionToken();
  const privileged = isPrivileged(role);
  const expiresAt = new Date(now.getTime() + (privileged ? PRIVILEGED_MS : SLIDING_MS));
  await tx.session.create({
    data: {
      userId,
      tokenHash: sessionTokenHash(token),
      createdAt: now,
      lastUsedAt: now,
      expiresAt,
      absoluteExpiresAt: privileged ? expiresAt : null,
    },
  });
  return { token, expiresAt };
}

/**
 * Jetonu doğrular. Geçersiz, bilinmeyen, süresi dolmuş veya askıdaki hesabın jetonu `null`
 * (askıya alma oturumları zaten siler; ek güvence). Kayan süre saatte bir uzatılır.
 */
export async function authenticate(
  prisma: PrismaClient,
  token: string,
  now: Date,
): Promise<AuthSession | null> {
  const hash = sessionTokenHash(token);
  const rows = await prisma.$queryRaw<
    {
      session_id: string;
      user_id: string;
      role: Role;
      last_used_at: Date;
      legal_pending: boolean;
    }[]
  >`
    SELECT s.id AS session_id, s.user_id, u.role::text AS role, s.last_used_at,
           (COALESCE((SELECT max(version) FROM legal_acceptances
                       WHERE user_id = u.id AND document = 'TERMS_OF_USE'), 0) < ${LEGAL_DOCUMENT_VERSIONS.TERMS_OF_USE}
            OR COALESCE((SELECT max(version) FROM legal_acceptances
                          WHERE user_id = u.id AND document = 'COMMUNITY_GUIDELINES'), 0) < ${LEGAL_DOCUMENT_VERSIONS.COMMUNITY_GUIDELINES}
           ) AS legal_pending
      FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ${hash} AND s.expires_at > ${now} AND u.suspended_at IS NULL`;
  const row = rows[0];
  if (!row) return null;
  if (now.getTime() - row.last_used_at.getTime() >= SESSION_TOUCH_INTERVAL_MS) {
    const slid = new Date(now.getTime() + SLIDING_MS);
    await prisma.$executeRaw`
      UPDATE sessions
         SET last_used_at = ${now},
             expires_at = CASE WHEN absolute_expires_at IS NULL THEN ${slid}::timestamptz
                               ELSE LEAST(${slid}::timestamptz, absolute_expires_at) END
       WHERE id = ${row.session_id}::uuid`;
  }
  return {
    sessionId: row.session_id,
    userId: row.user_id,
    role: row.role,
    legalPending: row.legal_pending,
  };
}

/** Çıkış (5.5): yalnız bu jetonun oturumu. Jeton bilinmiyorsa hiçbir şey olmaz. */
export async function deleteSessionByToken(prisma: PrismaClient, token: string): Promise<boolean> {
  const count = await prisma.$executeRaw`
    DELETE FROM sessions WHERE token_hash = ${sessionTokenHash(token)}`;
  return count > 0;
}
