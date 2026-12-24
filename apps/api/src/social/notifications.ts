// Bildirimler (sözleşme 14, 6.8; şema 3.7). Satırlar yazılırken süzülmez; **okuma anı süzgeci** liste
// ve rozet sayısında aynıdır (A-13): görünmeyen paylaşımın `FRIEND_NEW_SHARE`'i, yetkili beğeneni
// kalmamış `SHARE_LIKE`, aktörü askıda/engelli `FRIEND_REQUEST_ACCEPTED` görünmez ama silinmez
// (gizleme kalkınca geri gelir). `SHARE_REMOVED` K8'de yazılır, burada yalnız listelenir.
import type { MediaRef, NotificationItem, UserSummary } from '@kombin/contract';
import { Prisma, type Tx } from '../db.ts';
import { DAY_MS, MINUTE_MS } from '../lib/clock.ts';
import { blockedSql, friendCanSeeShareSql, likerVisibleSql, uuidParam, type Db } from './access.ts';

/**
 * 90 günden eski bildirim yoktur (14.1): satırları günlük temizlik işi `cleanup.daily` (19.2) siler
 * (K8'de gelecek); o zamana kadar ve sonrasında okumada da süzülür (liste ve 6.8 rozeti).
 */
export const NOTIFICATION_TTL_MS = 90 * DAY_MS;
/** `SHARE_LIKE` satırı bu süreden eskiyse yeni beğeni onu öne alır (13.2, rev. 1.1). */
export const LIKE_BUMP_MS = 10 * MINUTE_MS;

/**
 * `SHARE_LIKE` beğenen süzgeci: 13.4 süzgeci (bakan = alıcı) + yazarın kendi beğenisi sayılmaz
 * (kendi paylaşımını beğenmek bildirim üretmez; "Ali K. ve 2 kişi" metnine yazar girmez).
 */
function likeNotifierSql(me: string): Prisma.Sql {
  return Prisma.sql`(l.user_id <> ${me}::uuid
    AND ${likerVisibleSql(me, Prisma.sql`l.share_id`, Prisma.sql`ls.author_id`)})`;
}

/** `n` (notifications), `s` (shares, LEFT), `pm` (paylaşım fotoğrafı, LEFT), `au` (aktör, LEFT). */
function visibleNotificationSql(me: string, now: Date): Prisma.Sql {
  const since = new Date(now.getTime() - NOTIFICATION_TTL_MS);
  return Prisma.sql`(n.recipient_id = ${me}::uuid AND n.sort_at > ${since} AND CASE n.type
    WHEN 'FRIEND_NEW_SHARE' THEN pm.id IS NOT NULL AND au.id IS NOT NULL
      AND s.author_id = n.actor_id AND ${friendCanSeeShareSql(me, 's')}
    WHEN 'SHARE_LIKE' THEN pm.id IS NOT NULL AND EXISTS (
      SELECT 1 FROM share_likes l JOIN users lu ON lu.id = l.user_id JOIN shares ls ON ls.id = l.share_id
       WHERE l.share_id = n.share_id AND ${likeNotifierSql(me)})
    WHEN 'FRIEND_REQUEST_ACCEPTED' THEN au.id IS NOT NULL AND au.suspended_at IS NULL
      AND NOT ${blockedSql(uuidParam(me), Prisma.sql`au.id`)}
    WHEN 'SHARE_REMOVED' THEN TRUE
    ELSE FALSE END)`;
}

const FROM_SQL = Prisma.sql`FROM notifications n
  LEFT JOIN users au ON au.id = n.actor_id
  LEFT JOIN shares s ON s.id = n.share_id
  LEFT JOIN media_files pm ON pm.share_id = n.share_id AND pm.processed_at IS NOT NULL`;

interface NotificationRow {
  id: string;
  type: NotificationItem['type'];
  sort_at: Date;
  read_at: Date | null;
  share_id: string | null;
  actor_id: string | null;
  actor_username: string | null;
  actor_display_name: string | null;
  photo_id: string | null;
  photo_width: number | null;
  photo_height: number | null;
}

export interface NotificationPage {
  items: NotificationItem[];
  last: { at: Date; id: string } | null;
  hasMore: boolean;
}

/** 14.1 sayfası (`sort_at DESC, id DESC`). */
export async function listNotifications(
  db: Db,
  me: string,
  now: Date,
  limit: number,
  cursor: { at: Date; id: string } | undefined,
): Promise<NotificationPage> {
  const after = cursor
    ? Prisma.sql`AND (n.sort_at, n.id) < (${cursor.at}, ${cursor.id}::uuid)`
    : Prisma.empty;
  const rows = await db.$queryRaw<NotificationRow[]>`
    SELECT n.id, n.type::text AS type, n.sort_at, n.read_at, n.share_id, n.actor_id,
           au.username AS actor_username, au.display_name AS actor_display_name,
           pm.id AS photo_id, pm.width AS photo_width, pm.height AS photo_height
      ${FROM_SQL}
     WHERE ${visibleNotificationSql(me, now)} ${after}
     ORDER BY n.sort_at DESC, n.id DESC
     LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  const likeShares = page.filter((r) => r.type === 'SHARE_LIKE').map((r) => r.share_id!);
  const likers = await likersOf(db, me, likeShares);
  const items = page
    .map((row) => toItem(row, likers))
    .filter((item): item is NotificationItem => item !== null);
  const last = page.at(-1);
  return {
    items,
    last: last ? { at: last.sort_at, id: last.id } : null,
    hasMore: rows.length > limit,
  };
}

/** 6.8 `unreadNotifications`: aynı süzgeç, okunmamış, en çok `cap`. */
export async function countUnreadNotifications(
  db: Db,
  me: string,
  now: Date,
  cap: number,
): Promise<number> {
  const [row] = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM (
      SELECT 1 ${FROM_SQL}
       WHERE ${visibleNotificationSql(me, now)} AND n.read_at IS NULL
       LIMIT ${cap}) x`;
  return row?.n ?? 0;
}

interface LikerRow {
  share_id: string;
  id: string;
  username: string;
  display_name: string;
  cnt: number;
  rn: number;
}

async function likersOf(
  db: Db,
  me: string,
  shareIds: readonly string[],
): Promise<Map<string, { count: number; recent: UserSummary[] }>> {
  const result = new Map<string, { count: number; recent: UserSummary[] }>();
  if (shareIds.length === 0) return result;
  const rows = await db.$queryRaw<LikerRow[]>`
    SELECT x.share_id, x.id, x.username, x.display_name, x.cnt, x.rn FROM (
      SELECT l.share_id, lu.id, lu.username, lu.display_name,
             count(*) OVER (PARTITION BY l.share_id)::int AS cnt,
             row_number() OVER (PARTITION BY l.share_id ORDER BY l.created_at DESC, l.user_id DESC)::int AS rn
        FROM share_likes l JOIN users lu ON lu.id = l.user_id JOIN shares ls ON ls.id = l.share_id
       WHERE l.share_id = ANY(${[...shareIds]}::uuid[]) AND ${likeNotifierSql(me)}) x
     WHERE x.rn <= 2
     ORDER BY x.share_id, x.rn`;
  for (const row of rows) {
    const entry = result.get(row.share_id) ?? { count: row.cnt, recent: [] };
    entry.recent.push({ id: row.id, username: row.username, displayName: row.display_name });
    result.set(row.share_id, entry);
  }
  return result;
}

function thumbnailOf(row: NotificationRow): MediaRef {
  return {
    mediaId: row.photo_id!,
    width: row.photo_width,
    height: row.photo_height,
    sizes: ['small', 'large'],
  };
}

function actorOf(row: NotificationRow): UserSummary {
  return { id: row.actor_id!, username: row.actor_username!, displayName: row.actor_display_name! };
}

function toItem(
  row: NotificationRow,
  likers: Map<string, { count: number; recent: UserSummary[] }>,
): NotificationItem | null {
  const base = { id: row.id, sortAt: row.sort_at.toISOString(), read: row.read_at !== null };
  switch (row.type) {
    case 'SHARE_LIKE': {
      // İki sorgu aynı anlık görüntüde değildir: arada son beğeni geri alınırsa satır atlanır.
      const l = likers.get(row.share_id!);
      if (!l) return null;
      return {
        ...base,
        type: 'SHARE_LIKE',
        share: { id: row.share_id!, thumbnail: thumbnailOf(row) },
        likers: l,
      };
    }
    case 'FRIEND_NEW_SHARE':
      return {
        ...base,
        type: 'FRIEND_NEW_SHARE',
        actor: actorOf(row),
        share: { id: row.share_id!, thumbnail: thumbnailOf(row) },
      };
    case 'FRIEND_REQUEST_ACCEPTED':
      return { ...base, type: 'FRIEND_REQUEST_ACCEPTED', actor: actorOf(row) };
    default:
      return { ...base, type: 'SHARE_REMOVED' };
  }
}

/** 14.2: kimlikler (başkasınınki/olmayan sessizce yok sayılır) veya şu ana kadarki hepsi. */
export async function markRead(
  db: Db,
  me: string,
  now: Date,
  target: { ids: readonly string[] } | { all: true },
): Promise<void> {
  if ('ids' in target) {
    await db.$executeRaw`
      UPDATE notifications SET read_at = ${now}
       WHERE recipient_id = ${me}::uuid AND read_at IS NULL AND id = ANY(${[...target.ids]}::uuid[])`;
  } else {
    await db.$executeRaw`
      UPDATE notifications SET read_at = ${now}
       WHERE recipient_id = ${me}::uuid AND read_at IS NULL AND sort_at <= ${now}`;
  }
}

/**
 * 13.2: yeni beğenide yazarın `SHARE_LIKE` satırı (paylaşım başına tek). Satır varsa yalnız `sort_at`
 * 10 dakikadan eskiyse öne alınır ve okunmamış olur.
 */
export async function bumpShareLike(
  tx: Tx,
  shareId: string,
  authorId: string,
  now: Date,
): Promise<void> {
  const threshold = new Date(now.getTime() - LIKE_BUMP_MS);
  await tx.$executeRaw`
    INSERT INTO notifications (recipient_id, type, share_id, created_at, sort_at)
    VALUES (${authorId}::uuid, 'SHARE_LIKE', ${shareId}::uuid, ${now}, ${now})
    ON CONFLICT (share_id) WHERE type = 'SHARE_LIKE' DO UPDATE
      SET sort_at = EXCLUDED.sort_at, read_at = NULL
      WHERE notifications.sort_at < ${threshold}`;
}

/** 13.3: yazar dışında beğeni kalmadıysa `SHARE_LIKE` satırı silinir. */
export async function dropShareLikeIfEmpty(
  tx: Tx,
  shareId: string,
  authorId: string,
): Promise<void> {
  await tx.$executeRaw`
    DELETE FROM notifications
     WHERE type = 'SHARE_LIKE' AND share_id = ${shareId}::uuid
       AND NOT EXISTS (SELECT 1 FROM share_likes l
                        WHERE l.share_id = ${shareId}::uuid AND l.user_id <> ${authorId}::uuid)`;
}

/** 7.8 / 7.10: isteği gönderene `FRIEND_REQUEST_ACCEPTED` (aktör = kabul eden). */
export async function notifyRequestAccepted(
  tx: Tx,
  recipientId: string,
  actorId: string,
  now: Date,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO notifications (recipient_id, type, actor_id, created_at, sort_at)
    VALUES (${recipientId}::uuid, 'FRIEND_REQUEST_ACCEPTED', ${actorId}::uuid, ${now}, ${now})`;
}

/** `share.process` `READY` anında: yazarın o anki arkadaşlarına `FRIEND_NEW_SHARE` (12.3 worker). */
export async function fanOutNewShare(
  tx: Tx,
  shareId: string,
  authorId: string,
  now: Date,
): Promise<number> {
  return tx.$executeRaw`
    INSERT INTO notifications (recipient_id, type, share_id, actor_id, created_at, sort_at)
    SELECT f.id, 'FRIEND_NEW_SHARE'::"NotificationType",${shareId}::uuid, ${authorId}::uuid, ${now}, ${now}
      FROM (SELECT user_high_id AS id FROM friendships WHERE user_low_id = ${authorId}::uuid
            UNION ALL
            SELECT user_low_id FROM friendships WHERE user_high_id = ${authorId}::uuid) f
    ON CONFLICT (recipient_id, share_id) WHERE type = 'FRIEND_NEW_SHARE' DO NOTHING`;
}
