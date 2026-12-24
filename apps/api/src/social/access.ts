// Arkadaşlık, engel ve paylaşım görünürlüğünün tek tanımı (şema 4.1, 4.3, 4.5; sözleşme 7, 9.1,
// 12.4, 13). Yetki her istekte veritabanından hesaplanır, önbellek yoktur ("erişim anında kalkar").
// Akış, profil, tekil paylaşım, beğeni, medya ve bildirim süzgeci aynı SQL parçalarını kullanır.
import { SAMPLE_ACCOUNT_EMAIL_DOMAIN, type Relationship, type UserSummary } from '@kombin/contract';
import { Prisma, type PrismaClient, type Tx } from '../db.ts';

export type Db = PrismaClient | Tx;

/** İki kişi arasında (iki yönde) engel var mı? `a`, `b` SQL ifadeleri. */
export function blockedSql(a: Prisma.Sql, b: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (SELECT 1 FROM user_blocks b
    WHERE (b.blocker_id = ${a} AND b.blocked_id = ${b})
       OR (b.blocker_id = ${b} AND b.blocked_id = ${a}))`;
}

/** İki kişi arkadaş mı? (PK araması, sıralı çift.) */
export function friendsSql(a: Prisma.Sql, b: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (SELECT 1 FROM friendships f
    WHERE f.user_low_id = LEAST(${a}, ${b}) AND f.user_high_id = GREATEST(${a}, ${b}))`;
}

export const uuidParam = (id: string): Prisma.Sql => Prisma.sql`${id}::uuid`;

/**
 * Şema 4.1, sahibi olmayan bakan kişi için: paylaşım `READY` + `NORMAL`, yazar arkadaş ve askıda
 * değil, engel yok, bakan paylaşımı şikayet etmemiş (`hidden_shares`). `s` paylaşım takma adıdır.
 */
export function friendCanSeeShareSql(me: string, s = 's'): Prisma.Sql {
  const share = Prisma.raw(s);
  const author = Prisma.sql`${share}.author_id`;
  const viewer = uuidParam(me);
  return Prisma.sql`(${share}.status = 'READY' AND ${share}.visibility = 'NORMAL'
    AND ${friendsSql(author, viewer)}
    AND EXISTS (SELECT 1 FROM users au WHERE au.id = ${author} AND au.suspended_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM hidden_shares h WHERE h.user_id = ${viewer} AND h.share_id = ${share}.id)
    AND NOT ${blockedSql(author, viewer)})`;
}

/** Bakan kişi paylaşımı görebilir mi (sahibi her durumda; 4.1)? */
export function canSeeShareSql(me: string, s = 's'): Prisma.Sql {
  return Prisma.sql`(${Prisma.raw(s)}.author_id = ${me}::uuid OR ${friendCanSeeShareSql(me, s)})`;
}

/**
 * Şema 4.3 beğeni süzgeci (`l` = `share_likes`, `lu` = beğenen `users`): beğenen şu an paylaşımı
 * görmeye yetkili (yazarın kendisi veya arkadaşı, askıda değil, paylaşımı şikayet etmemiş) ve bakan
 * kişiyle arasında engel yok. Sayı, liste ve bildirim satırı aynı süzgeci kullanır.
 */
export function likerVisibleSql(me: string, shareId: Prisma.Sql, authorId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(lu.suspended_at IS NULL
    AND (l.user_id = ${authorId} OR ${friendsSql(Prisma.sql`l.user_id`, authorId)})
    AND NOT EXISTS (SELECT 1 FROM hidden_shares hl WHERE hl.user_id = l.user_id AND hl.share_id = ${shareId})
    AND NOT ${blockedSql(uuidParam(me), Prisma.sql`l.user_id`)})`;
}

/** Bir paylaşımın bakana göre süzülmüş beğeni sayısı (alt sorgu; `s` takma adı). */
export function likeCountSql(me: string, s = 's'): Prisma.Sql {
  const share = Prisma.raw(s);
  return Prisma.sql`(SELECT count(*)::int FROM share_likes l JOIN users lu ON lu.id = l.user_id
    WHERE l.share_id = ${share}.id
      AND ${likerVisibleSql(me, Prisma.sql`${share}.id`, Prisma.sql`${share}.author_id`)})`;
}

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
}

export const toSummary = (row: UserRow): UserSummary => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name,
});

/**
 * Mağaza deneme hesabının örnek arkadaşları (`create-review-account`, karar 49; sözleşme 19.1):
 * e-posta adresi teslim edilemeyen bu alandadır. Şema sütunu yoktur; ayrım e-posta alanından yapılır.
 * Alan `@kombin/contract`'tadır: kayıt, kod yeniden gönderme ve sıfırlama isteği bu alanı `400` ile
 * reddeder (`userEmailSchema`, rev. 1.12.7), bu yüzden gerçek kişi bu alanla hesap açamaz.
 */
export { SAMPLE_ACCOUNT_EMAIL_DOMAIN };

/** `u` (users) örnek hesap mı? */
export function sampleAccountSql(u: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(${u}.email LIKE ${`%@${SAMPLE_ACCOUNT_EMAIL_DOMAIN}`})`;
}

/**
 * Bakana görünen kullanıcı (7.2 `404` koşulları): var, doğrulanmış, askıda değil, iki yönde engel
 * yok; örnek hesapsa (karar 49) bakan onun arkadaşı. Kendisi her zaman görünür. 7.2, 7.3 ve 7.8 bu
 * tanımı kullanır: deneme hesabı dışındaki kişiler örnek hesabı göremez ve istek gönderemez.
 */
export async function findVisibleUser(db: Db, me: string, userId: string): Promise<UserRow | null> {
  const rows = await db.$queryRaw<UserRow[]>`
    SELECT u.id, u.username, u.display_name FROM users u
     WHERE u.id = ${userId}::uuid AND u.email_verified_at IS NOT NULL AND u.suspended_at IS NULL
       AND NOT ${blockedSql(uuidParam(me), Prisma.sql`u.id`)}
       AND (u.id = ${me}::uuid OR NOT ${sampleAccountSql(Prisma.sql`u`)}
            OR ${friendsSql(uuidParam(me), Prisma.sql`u.id`)})`;
  return rows[0] ?? null;
}

export async function areFriends(db: Db, a: string, b: string): Promise<boolean> {
  const rows = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT ${friendsSql(uuidParam(a), uuidParam(b))} AS ok`;
  return rows[0]?.ok === true;
}

/** Bakana göre ilişki (bölüm 2 `Relationship`), birden çok kişi için tek sorguda. */
export async function relationshipsOf(
  db: Db,
  me: string,
  userIds: readonly string[],
): Promise<Map<string, Relationship>> {
  const result = new Map<string, Relationship>();
  if (userIds.length === 0) return result;
  const rows = await db.$queryRaw<
    { id: string; friend: boolean; sent: string | null; received: string | null }[]
  >`
    SELECT x.id,
           ${friendsSql(uuidParam(me), Prisma.sql`x.id`)} AS friend,
           (SELECT r.id FROM friend_requests r WHERE r.sender_id = ${me}::uuid
               AND r.recipient_id = x.id AND r.status = 'PENDING') AS sent,
           (SELECT r.id FROM friend_requests r WHERE r.sender_id = x.id
               AND r.recipient_id = ${me}::uuid AND r.status = 'PENDING') AS received
      FROM unnest(${[...userIds]}::uuid[]) AS x(id)`;
  for (const row of rows) {
    if (row.friend) result.set(row.id, { status: 'FRIEND', requestId: null });
    else if (row.sent) result.set(row.id, { status: 'REQUEST_SENT', requestId: row.sent });
    else if (row.received) {
      result.set(row.id, { status: 'REQUEST_RECEIVED', requestId: row.received });
    } else result.set(row.id, { status: 'NONE', requestId: null });
  }
  return result;
}

/** Arkadaşlık/engel işlemlerinin çift kilidi (sözleşme 1.10, ad alanı 2001). */
export async function pairLock(tx: Tx, a: string, b: string): Promise<void> {
  await tx.$queryRaw`
    SELECT pg_advisory_xact_lock(2001, hashtext(LEAST(${a}::uuid, ${b}::uuid)::text
                                             || GREATEST(${a}::uuid, ${b}::uuid)::text))::text`;
}
