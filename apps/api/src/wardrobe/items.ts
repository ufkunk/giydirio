// Parça okuma ve yanıt biçimi (sözleşme bölüm 2 `WardrobeItem`, 8.3, 8.4). Yalnız sahibin parçaları
// okunur; başkasının parçası her uçta `404` (moderatör dahil).
import type { MediaRef, WardrobeItem } from '@kombin/contract';
import type { Prisma, PrismaClient, Tx } from '../db.ts';
import type { JobQueue } from '../jobs/enqueue.ts';

export const ITEM_INCLUDE = {
  photo: { select: { id: true, width: true, height: true, processedAt: true } },
  cutout: { select: { id: true, width: true, height: true, processedAt: true } },
} as const satisfies Prisma.WardrobeItemInclude;

export type ItemRow = Prisma.WardrobeItemGetPayload<{ include: typeof ITEM_INCLUDE }>;

type MediaRow = NonNullable<ItemRow['photo']>;

function mediaRef(media: MediaRow | null): MediaRef | null {
  if (!media || media.processedAt === null) return null;
  return {
    mediaId: media.id,
    width: media.width,
    height: media.height,
    sizes: ['small', 'large'],
  };
}

/** Satır → `WardrobeItem`. `activeView` şema 3.3 "Kullanılan görünüm" türetmesidir. */
export function toWardrobeItem(row: ItemRow): WardrobeItem {
  const ready = row.status === 'READY';
  const cleanupDone = row.cleanupStatus === 'DONE';
  return {
    id: row.id,
    clientUploadId: row.clientUploadId,
    status: row.status,
    photo: ready ? mediaRef(row.photo) : null,
    cleanupStatus: ready ? row.cleanupStatus : null,
    preferredView: row.preferredView,
    activeView: ready
      ? cleanupDone && row.preferredView === 'CUTOUT'
        ? 'CUTOUT'
        : 'ORIGINAL'
      : null,
    cutout: ready && cleanupDone ? mediaRef(row.cutout) : null,
    category: row.category,
    colors: row.colors,
    seasons: row.seasons,
    activities: row.activities,
    suggestedColor: row.suggestedColor,
    isTagged: row.isTagged,
    isDirty: row.isDirty,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Sahibin parçası (yoksa veya başkasınınsa `null`). */
export async function findOwnItem(
  db: PrismaClient | Tx,
  ownerId: string,
  itemId: string,
): Promise<ItemRow | null> {
  return db.wardrobeItem.findFirst({ where: { id: itemId, ownerId }, include: ITEM_INCLUDE });
}

/** `isTagged` kuralı (şema `wardrobe_items_tagged_chk`). */
export function computeTagged(item: {
  category: string | null;
  colors: readonly string[];
  seasons: readonly string[];
}): boolean {
  return item.category !== null && item.colors.length >= 1 && item.seasons.length >= 1;
}

/**
 * Aynı anda işlenen kayıt sayısı (şema 3.3; 1.9): `PROCESSING` parça + paylaşım + işlenmekte olan
 * kesik görüntü. Kısmi dizinlerden okunur.
 */
async function processingCount(db: PrismaClient | Tx, ownerId: string): Promise<number> {
  const rows = await db.$queryRaw<{ processing: number }[]>`
    SELECT ((SELECT count(*) FROM wardrobe_items WHERE owner_id = ${ownerId}::uuid AND status = 'PROCESSING')
          + (SELECT count(*) FROM shares WHERE author_id = ${ownerId}::uuid AND status = 'PROCESSING')
          + (SELECT count(*) FROM media_files WHERE owner_id = ${ownerId}::uuid AND kind = 'ITEM_CUTOUT'
                                                 AND processed_at IS NULL))::int AS processing`;
  return rows[0]?.processing ?? 0;
}

/**
 * 20 sınırına giren toplam: işlenmekte olan kayıtlar + silinmiş ama denemesinin sonucu henüz belli
 * olmayanlar (8.8). İkincisi sayılmasaydı deneme sürerken silmek yeri hemen boşaltır, çökme sayılana
 * kadar (~5 dk) sınırsız yeni dosya denenebilirdi. Önce kayıtlar sayılır: araya giren silme eksik
 * saydırmaz.
 */
export async function processingLoad(
  ctx: { jobs: Pick<JobQueue, 'countUnsettledDeletions'> },
  db: PrismaClient | Tx,
  ownerId: string,
): Promise<number> {
  const processing = await processingCount(db, ownerId);
  return processing + (await ctx.jobs.countUnsettledDeletions(db, ownerId));
}

/** 300 kotasına sayılan parça sayısı (`FAILED` olmayanlar). */
export async function activeItemCount(db: PrismaClient | Tx, ownerId: string): Promise<number> {
  return db.wardrobeItem.count({ where: { ownerId, status: { not: 'FAILED' } } });
}

// ---------- İmleç (1.8): opak base64url, `(created_at, id)` ----------

const CURSOR_PREFIX = 'w1';

export function encodeCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(
    JSON.stringify([CURSOR_PREFIX, row.createdAt.toISOString(), row.id]),
    'utf8',
  ).toString('base64url');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Bozuk imleç → `null` (uç `400 INVALID_CURSOR` döner). */
export function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== CURSOR_PREFIX) return null;
    const [, iso, id] = parsed as [string, unknown, unknown];
    if (typeof iso !== 'string' || typeof id !== 'string' || !UUID.test(id)) return null;
    const createdAt = new Date(iso);
    if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== iso) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}
