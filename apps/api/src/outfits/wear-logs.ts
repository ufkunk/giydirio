// "Giydiklerim" okuma (sözleşme 12.1, 12.2; şema 3.4 `share` alanı). Silinen parçalar `wear_log_items`
// CASCADE ile listeden düşer.
import type { Conditions, Season, WearLog } from '@kombin/contract';
import { Prisma, type PrismaClient, type Tx } from '../db.ts';
import type { TimeCursor } from '../lib/cursor.ts';
import { ITEM_INCLUDE } from '../wardrobe/items.ts';
import { bySlot, toOutfitItem } from './outfit.ts';

interface WearLogRow {
  id: string;
  local_date: string;
  activity: WearLog['activity'];
  temp_max_c: number | null;
  precipitation: boolean | null;
  manual_season: Season | null;
  key: string;
  created_at: Date;
  share_id: string | null;
  share_status: 'PROCESSING' | 'READY' | 'FAILED' | null;
}

function conditionsOf(row: WearLogRow): Conditions {
  return row.temp_max_c !== null
    ? {
        type: 'WEATHER',
        tempMaxC: Number(row.temp_max_c),
        precipitation: row.precipitation === true,
      }
    : { type: 'MANUAL', season: row.manual_season ?? 'SPRING_AUTUMN' };
}

/**
 * Kullanıcının kayıtları, en yeniden eskiye (`created_at DESC, id DESC`). `ids` verilirse yalnız onlar;
 * `cursor` verilirse imleçten sonrakiler. `share`: `FAILED` olmayan varsa o, yoksa en yeni `FAILED`.
 */
export async function loadWearLogs(
  db: PrismaClient | Tx,
  userId: string,
  options: { ids?: string[]; cursor?: TimeCursor; limit: number },
): Promise<{ logs: WearLog[]; rows: WearLogRow[] }> {
  const idFilter = options.ids ? Prisma.sql`AND w.id = ANY(${options.ids}::uuid[])` : Prisma.empty;
  const cursorFilter = options.cursor
    ? Prisma.sql`AND (w.created_at, w.id) < (${options.cursor.at}, ${options.cursor.id}::uuid)`
    : Prisma.empty;
  const rows = await db.$queryRaw<WearLogRow[]>`
    SELECT w.id, w.local_date::text AS local_date, w.activity::text AS activity,
           w.temp_max_c::float8 AS temp_max_c, w.precipitation, w.manual_season::text AS manual_season,
           encode(w.outfit_key, 'hex') AS key, w.created_at,
           sh.id AS share_id, sh.status::text AS share_status
      FROM wear_logs w
      LEFT JOIN LATERAL (
        SELECT s.id, s.status FROM shares s
         WHERE s.wear_log_id = w.id
         ORDER BY (s.status = 'FAILED'), s.created_at DESC
         LIMIT 1
      ) sh ON true
     WHERE w.user_id = ${userId}::uuid ${idFilter} ${cursorFilter}
     ORDER BY w.created_at DESC, w.id DESC
     LIMIT ${options.limit}`;
  if (rows.length === 0) return { logs: [], rows };
  const items = await db.wearLogItem.findMany({
    where: { wearLogId: { in: rows.map((r) => r.id) } },
    include: { wardrobeItem: { include: ITEM_INCLUDE } },
  });
  const byLog = new Map<string, typeof items>();
  for (const item of items) {
    const list = byLog.get(item.wearLogId) ?? [];
    list.push(item);
    byLog.set(item.wearLogId, list);
  }
  const logs = rows.map((row): WearLog => ({
    id: row.id,
    localDate: row.local_date,
    activity: row.activity,
    conditions: conditionsOf(row),
    outfitKey: row.key,
    items: (byLog.get(row.id) ?? []).map((i) => toOutfitItem(i.wardrobeItem, i.slot)).sort(bySlot),
    share: row.share_id && row.share_status ? { id: row.share_id, status: row.share_status } : null,
    createdAt: row.created_at.toISOString(),
  }));
  return { logs, rows };
}
