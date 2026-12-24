// Kombin kimliği ve geçerli kombin denetimi (sözleşme 11.0; şema 3.4). 11.2 ve 12.1 aynı denetimi
// kullanır; 11.1 yalnız geçerli kombin üretir.
import { createHash } from 'node:crypto';
import type { ItemCategory, OutfitItem } from '@kombin/contract';
import type { Tx } from '../db.ts';
import { ApiError } from '../errors.ts';
import { ITEM_INCLUDE, toWardrobeItem, type ItemRow } from '../wardrobe/items.ts';

/** Ana parça kategorileri (çeşitlilik kuralı, 11.0). */
export const MAIN_CATEGORIES: ReadonlySet<ItemCategory> = new Set(['TOP', 'BOTTOM', 'ONE_PIECE']);

/** Yanıtlarda parçaların sırası (avatar katman sırası istemcidedir). */
const SLOT_ORDER: Readonly<Record<ItemCategory, number>> = {
  TOP: 0,
  BOTTOM: 1,
  ONE_PIECE: 2,
  OUTERWEAR: 3,
  SHOES: 4,
  ACCESSORY: 5,
};

export function bySlot<T extends { slot: ItemCategory }>(a: T, b: T): number {
  return SLOT_ORDER[a.slot] - SLOT_ORDER[b.slot];
}

/**
 * `outfitKey` (11.0, şema 3.4): ana parçalar + ayakkabı + dış giyim kimliklerinin küçükten büyüğe
 * sıralanıp `,` ile birleştirilmiş metninin SHA-256'sı (32 bayt). Aksesuar dahil değil.
 */
export function outfitKey(items: readonly { id: string; category: ItemCategory }[]): Buffer {
  const ids = items
    .filter((item) => item.category !== 'ACCESSORY')
    .map((item) => item.id.toLowerCase())
    .sort();
  return createHash('sha256').update(ids.join(','), 'utf8').digest();
}

/**
 * Kategori bileşimi geçerli mi: (1 `TOP` + 1 `BOTTOM`) veya 1 `ONE_PIECE`; en çok 1 `SHOES`, 1
 * `OUTERWEAR`, 1 `ACCESSORY`. Kategorisi olmayan parça geçersizdir.
 */
export function isValidComposition(categories: readonly (ItemCategory | null)[]): boolean {
  const count = new Map<ItemCategory, number>();
  for (const category of categories) {
    if (category === null) return false;
    count.set(category, (count.get(category) ?? 0) + 1);
  }
  const n = (c: ItemCategory) => count.get(c) ?? 0;
  if (n('SHOES') > 1 || n('OUTERWEAR') > 1 || n('ACCESSORY') > 1) return false;
  const separates = n('TOP') === 1 && n('BOTTOM') === 1 && n('ONE_PIECE') === 0;
  const onePiece = n('ONE_PIECE') === 1 && n('TOP') === 0 && n('BOTTOM') === 0;
  return separates || onePiece;
}

/**
 * Transaction içinde kombin parçalarını denetler ve satırları döner (11.0). Parçalar kimlik sırasıyla
 * `FOR KEY SHARE` ile tutulur: eşzamanlı parça silme (8.8, `FOR UPDATE`) ile sıra `wardrobe_items` →
 * geri bildirim / giydiklerim olur (1.10 toplam sıra). Hata sırası (1.7): yoksa veya başkasınınsa
 * `404`; `READY` değilse `422 ITEM_NOT_READY`; bileşim veya tekrar `422 INVALID_OUTFIT`.
 */
export async function lockOutfitItems(
  tx: Tx,
  userId: string,
  itemIds: readonly string[],
): Promise<ItemRow[]> {
  const ids = itemIds.map((id) => id.toLowerCase());
  const unique = [...new Set(ids)];
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM wardrobe_items
     WHERE id = ANY(${unique}::uuid[]) AND owner_id = ${userId}::uuid
     ORDER BY id FOR KEY SHARE`;
  if (locked.length !== unique.length) throw new ApiError('NOT_FOUND');
  const rows = await tx.wardrobeItem.findMany({
    where: { id: { in: unique } },
    include: ITEM_INCLUDE,
  });
  if (rows.some((row) => row.status !== 'READY')) throw new ApiError('ITEM_NOT_READY');
  if (unique.length !== ids.length || !isValidComposition(rows.map((row) => row.category))) {
    throw new ApiError('INVALID_OUTFIT');
  }
  return rows;
}

/** Parça satırı → `OutfitItem` (bölüm 2). `slot` verilmezse parçanın şu anki kategorisi. */
export function toOutfitItem(row: ItemRow, slot?: ItemCategory): OutfitItem {
  const item = toWardrobeItem(row);
  return {
    itemId: row.id,
    slot: slot ?? row.category ?? 'ACCESSORY',
    photo: item.photo,
    cleanupStatus: item.cleanupStatus ?? 'FAILED',
    activeView: item.activeView ?? 'ORIGINAL',
    cutout: item.cutout,
  };
}
