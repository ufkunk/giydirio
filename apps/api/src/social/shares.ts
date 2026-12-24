// `Share` yanıtının kurulması (sözleşme bölüm 2, 12.4, 13.1). Beğeni sayısı ve `likedByMe` sayfa
// sorgusunda alt sorguyla hesaplanır (4.3 süzgeci). Sahibe `own` doludur; başkalarına görünürlük
// alanı hiç dönmez. `READY` olmayan paylaşımda fotoğraf ve kopyalar yoktur.
import type { Activity, Conditions, MediaRef, Season, Share } from '@kombin/contract';
import { Prisma } from '../db.ts';
import { likeCountSql, type Db } from './access.ts';

export interface ShareRow {
  id: string;
  author_id: string;
  username: string;
  display_name: string;
  caption: string;
  activity: Activity;
  temp_max_c: number | null;
  precipitation: boolean | null;
  manual_season: Season | null;
  status: 'PROCESSING' | 'READY' | 'FAILED';
  visibility: 'NORMAL' | 'AUTO_HIDDEN' | 'SUSPENSION_HIDDEN';
  wear_log_id: string | null;
  created_at: Date;
  photo_id: string | null;
  photo_width: number | null;
  photo_height: number | null;
  like_count: number;
  liked_by_me: boolean;
}

/** `SELECT` gövdesi: `FROM shares s JOIN users a` üzerine; `WHERE`/sıra çağıranda. */
export function shareSelectSql(me: string): Prisma.Sql {
  return Prisma.sql`
    SELECT s.id, s.author_id, a.username, a.display_name, s.caption, s.activity::text AS activity,
           s.temp_max_c::float8 AS temp_max_c, s.precipitation, s.manual_season::text AS manual_season,
           s.status::text AS status, s.visibility::text AS visibility, s.wear_log_id, s.created_at,
           pm.id AS photo_id, pm.width AS photo_width, pm.height AS photo_height,
           ${likeCountSql(me)} AS like_count,
           EXISTS (SELECT 1 FROM share_likes ml WHERE ml.share_id = s.id AND ml.user_id = ${me}::uuid)
             AS liked_by_me
      FROM shares s
      JOIN users a ON a.id = s.author_id
      LEFT JOIN media_files pm ON pm.share_id = s.id AND pm.processed_at IS NOT NULL`;
}

function conditionsOf(row: ShareRow): Conditions {
  return row.temp_max_c !== null
    ? {
        type: 'WEATHER',
        tempMaxC: Number(row.temp_max_c),
        precipitation: row.precipitation === true,
      }
    : { type: 'MANUAL', season: row.manual_season ?? 'SPRING_AUTUMN' };
}

interface CopyRow {
  share_id: string;
  category: Share['items'][number]['category'];
  position: number;
  media_id: string;
  width: number | null;
  height: number | null;
}

/** Satırları `Share`'e çevirir (kopyalar tek sorguda). */
export async function toShares(db: Db, me: string, rows: readonly ShareRow[]): Promise<Share[]> {
  const ready = rows.filter((r) => r.status === 'READY').map((r) => r.id);
  const copies =
    ready.length === 0
      ? []
      : await db.$queryRaw<CopyRow[]>`
          SELECT c.share_id, c.category::text AS category, c.position::int AS position,
                 m.id AS media_id, m.width, m.height
            FROM share_item_copies c
            JOIN media_files m ON m.share_item_copy_id = c.id AND m.processed_at IS NOT NULL
           WHERE c.share_id = ANY(${ready}::uuid[])
           ORDER BY c.share_id, c.position`;
  const byShare = new Map<string, CopyRow[]>();
  for (const copy of copies) {
    const list = byShare.get(copy.share_id) ?? [];
    list.push(copy);
    byShare.set(copy.share_id, list);
  }
  return rows.map((row): Share => {
    const isReady = row.status === 'READY';
    const photo: MediaRef | null =
      isReady && row.photo_id
        ? {
            mediaId: row.photo_id,
            width: row.photo_width,
            height: row.photo_height,
            sizes: ['small', 'large'],
          }
        : null;
    const own = row.author_id === me;
    return {
      id: row.id,
      author: { id: row.author_id, username: row.username, displayName: row.display_name },
      caption: row.caption,
      activity: row.activity,
      conditions: conditionsOf(row),
      status: row.status,
      photo,
      items: isReady
        ? (byShare.get(row.id) ?? []).map((c) => ({
            copy: { mediaId: c.media_id, width: c.width, height: c.height, sizes: ['small'] },
            category: c.category,
            position: c.position,
          }))
        : [],
      likeCount: row.like_count,
      likedByMe: row.liked_by_me,
      createdAt: row.created_at.toISOString(),
      own: own
        ? {
            visibility: row.visibility,
            canEditCaption: isReady && row.visibility === 'NORMAL',
            wearLogId: row.wear_log_id,
          }
        : null,
    };
  });
}

/** Tek paylaşım, bakana görünürse (`canSee` koşulu çağırandan). */
export async function loadShare(
  db: Db,
  me: string,
  shareId: string,
  where: Prisma.Sql,
): Promise<Share | null> {
  const rows = await db.$queryRaw<ShareRow[]>`
    ${shareSelectSql(me)} WHERE s.id = ${shareId}::uuid AND ${where}`;
  if (rows.length === 0) return null;
  const [share] = await toShares(db, me, rows);
  return share ?? null;
}
