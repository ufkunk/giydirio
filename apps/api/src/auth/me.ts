// `Me` (sözleşme bölüm 2, 6.1): oturum sahibinin kendi bilgisi. `legal`, `preferences`,
// `locationConsent`, `pendingAlerts` ve `friendCount` okuma anında, kilitsiz hesaplanır.
import {
  ACCEPTANCE_DOCUMENTS,
  type AcceptanceDocument,
  type Activity,
  type LocationConsent,
  type Me,
  type Role,
} from '@kombin/contract';
import type { PrismaClient, Tx } from '../db.ts';
import { LEGAL_DOCUMENT_VERSIONS } from '../legal/documents.ts';

type Db = PrismaClient | Tx;

/**
 * Arkadaş sayısı (6.1 "Sayma kuralı"): 7.4 listesiyle aynı küme (karşı tarafı askıda olmayan
 * `friendships` satırları). 7.4 (K7) aynı süzgeci bu fonksiyondan alır.
 */
export async function countVisibleFriends(db: Db, userId: string): Promise<number> {
  const [row] = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM (
      SELECT user_high_id AS id FROM friendships WHERE user_low_id = ${userId}::uuid
      UNION ALL
      SELECT user_low_id FROM friendships WHERE user_high_id = ${userId}::uuid
    ) f JOIN users u ON u.id = f.id
    WHERE u.suspended_at IS NULL`;
  return row?.n ?? 0;
}

/** Kabul edilen en yüksek sürümü güncelden küçük olan belgeler ve "hiç kabul yok" bilgisi. */
export async function legalStatus(
  db: Db,
  userId: string,
): Promise<{ pendingDocuments: AcceptanceDocument[]; firstAcceptance: boolean }> {
  const rows = await db.$queryRaw<{ document: AcceptanceDocument; version: number }[]>`
    SELECT document::text AS document, max(version)::int AS version
      FROM legal_acceptances WHERE user_id = ${userId}::uuid GROUP BY document`;
  const accepted = new Map(rows.map((r) => [r.document, r.version]));
  return {
    pendingDocuments: ACCEPTANCE_DOCUMENTS.filter(
      (doc) => (accepted.get(doc) ?? 0) < LEGAL_DOCUMENT_VERSIONS[doc],
    ),
    firstAcceptance: rows.length === 0,
  };
}

export async function locationConsentOf(db: Db, userId: string): Promise<LocationConsent> {
  const [row] = await db.$queryRaw<
    { action: 'GRANTED' | 'WITHDRAWN'; text_version: number; created_at: Date }[]
  >`
    SELECT action::text AS action, text_version, created_at FROM location_consent_events
     WHERE user_id = ${userId}::uuid ORDER BY created_at DESC, id DESC LIMIT 1`;
  if (!row) return { status: 'NONE', textVersion: null, updatedAt: null };
  return {
    status: row.action,
    textVersion: row.text_version,
    updatedAt: row.created_at.toISOString(),
  };
}

/** `Me`; kullanıcı yoksa `null` (o arada silindi). */
export async function buildMe(db: Db, userId: string): Promise<Me | null> {
  const [user] = await db.$queryRaw<
    {
      id: string;
      username: string;
      display_name: string;
      email: string;
      role: Role;
      created_at: Date;
      city_id: number | null;
      last_activity: Activity | null;
      avatar_id: number | null;
    }[]
  >`
    SELECT u.id, u.username, u.display_name, u.email, u.role::text AS role, u.created_at,
           p.city_id, p.last_activity::text AS last_activity, p.avatar_id::int AS avatar_id
      FROM users u LEFT JOIN user_preferences p ON p.user_id = u.id
     WHERE u.id = ${userId}::uuid`;
  if (!user) return null;
  // Sıralı: aynı transaction istemcisinde paralel sorgu gönderilmez.
  const legal = await legalStatus(db, userId);
  const locationConsent = await locationConsentOf(db, userId);
  const alerts = await db.$queryRaw<{ id: string; created_at: Date }[]>`
    SELECT id, created_at FROM notifications
     WHERE recipient_id = ${userId}::uuid AND type = 'SHARE_REMOVED' AND read_at IS NULL
     ORDER BY created_at, id`;
  const friendCount = await countVisibleFriends(db, userId);
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    email: user.email,
    role: user.role,
    createdAt: user.created_at.toISOString(),
    legal,
    preferences: {
      cityId: user.city_id,
      lastActivity: user.last_activity,
      avatarId: user.avatar_id,
    },
    locationConsent,
    pendingAlerts: alerts.map((a) => ({
      notificationId: a.id,
      type: 'SHARE_REMOVED' as const,
      createdAt: a.created_at.toISOString(),
    })),
    friendCount,
  };
}
