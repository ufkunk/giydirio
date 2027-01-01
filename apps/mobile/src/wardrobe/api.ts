// Gardırop uçları (sözleşme 8.2-8.9). Yükleme (8.1) yükleme kuyruğundadır (upload/engine.ts).
// Yanıtlar katı doğrulanmaz (sözleşme 1.1); yalnız ekranın dayandığı alanlar denetlenir.
import type {
  BulkUpdateRequest,
  ItemCategory,
  ItemColor,
  Season,
  UpdateWardrobeItemRequest,
  WardrobeItem,
  WardrobeStatsResponse,
} from '@kombin/contract';
import { apiRequest } from '../api/client.ts';

/** Sorgu anahtarları. Hepsi `['wardrobe', ...]` altında: tek `invalidateQueries` hepsini yeniler. */
export const WARDROBE_KEYS = {
  all: ['wardrobe'] as const,
  list: (filter: WardrobeFilter) => ['wardrobe', 'list', filter] as const,
  stats: ['wardrobe', 'stats'] as const,
  item: (id: string) => ['wardrobe', 'item', id] as const,
  untagged: ['wardrobe', 'untagged-queue'] as const,
};

/** G-01/G-02 süzgeci (8.3 sorgusu). `color` ve `season` sözleşmede tek değerlidir. */
export interface WardrobeFilter {
  readonly categories: readonly ItemCategory[];
  readonly color: ItemColor | null;
  readonly season: Season | null;
  readonly dirty: boolean | null;
  /** `false` = "Etiket bekliyor". */
  readonly tagged: boolean | null;
}

export const EMPTY_FILTER: WardrobeFilter = {
  categories: [],
  color: null,
  season: null,
  dirty: null,
  tagged: null,
};

export function isFilterEmpty(filter: WardrobeFilter): boolean {
  return (
    filter.categories.length === 0 &&
    filter.color === null &&
    filter.season === null &&
    filter.dirty === null &&
    filter.tagged === null
  );
}

export interface WardrobePage {
  items: WardrobeItem[];
  nextCursor: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `{ item: WardrobeItem }` yanıtı (8.1, 8.4, 8.5). */
export function asItem(value: unknown): WardrobeItem {
  const item = isRecord(value) ? value.item : undefined;
  if (!isRecord(item) || typeof item.id !== 'string') throw new Error('Beklenmeyen yanıt.');
  return item as unknown as WardrobeItem;
}

function asPage(value: unknown): WardrobePage {
  if (!isRecord(value) || !Array.isArray(value.items)) throw new Error('Beklenmeyen yanıt.');
  const items = value.items.filter(
    (item): item is WardrobeItem => isRecord(item) && typeof item.id === 'string',
  );
  return {
    items,
    nextCursor: typeof value.nextCursor === 'string' ? value.nextCursor : null,
  };
}

export const WARDROBE_PAGE_LIMIT = 60;

/**
 * 8.3 sorgu dizesi. Izgara yüklenemeyen parçaları da gösterir (G-01 "Yüklenemedi" kartı), bu yüzden
 * süzgeçsiz listede `status` üç durumu da ister; süzgeçli listede varsayılan (`PROCESSING,READY`).
 */
export function wardrobeListQuery(filter: WardrobeFilter, cursor?: string | null): string {
  const params: string[] = [`limit=${WARDROBE_PAGE_LIMIT}`];
  if (filter.categories.length > 0) params.push(`category=${filter.categories.join(',')}`);
  if (filter.color) params.push(`color=${filter.color}`);
  if (filter.season) params.push(`season=${filter.season}`);
  if (filter.dirty !== null) params.push(`dirty=${String(filter.dirty)}`);
  if (filter.tagged !== null) params.push(`tagged=${String(filter.tagged)}`);
  if (isFilterEmpty(filter)) params.push('status=PROCESSING,READY,FAILED');
  if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
  return `/wardrobe/items?${params.join('&')}`;
}

export async function fetchWardrobePage(
  filter: WardrobeFilter,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<WardrobePage> {
  return asPage(await apiRequest<unknown>(wardrobeListQuery(filter, cursor), { signal }));
}

/** G-06 sırası için bütün sayfalar (en çok 300 parça = 5 sayfa). */
const UNTAGGED_MAX_PAGES = 5;

/**
 * G-06 hızlı etiketleme sırası: etiket bekleyen parçalar (işleniyor dahil; 8.5 işlenen parçayı da
 * kabul eder), yükleme sırasıyla (eskiden yeniye).
 */
export async function fetchUntaggedItems(signal?: AbortSignal): Promise<WardrobeItem[]> {
  const filter: WardrobeFilter = { ...EMPTY_FILTER, tagged: false };
  const items: WardrobeItem[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < UNTAGGED_MAX_PAGES; page += 1) {
    const result = await fetchWardrobePage(filter, cursor, signal);
    items.push(...result.items);
    cursor = result.nextCursor;
    if (cursor === null) break;
  }
  return items.sort((a, b) =>
    a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt),
  );
}

/** 8.3 `ids` yoklaması (en çok 50; `FAILED` de döner). */
export async function fetchItemsByIds(
  ids: readonly string[],
  signal?: AbortSignal,
): Promise<WardrobeItem[]> {
  if (ids.length === 0) return [];
  const page = asPage(
    await apiRequest<unknown>(`/wardrobe/items?ids=${ids.slice(0, 50).join(',')}`, { signal }),
  );
  return page.items;
}

export async function fetchItem(id: string, signal?: AbortSignal): Promise<WardrobeItem> {
  return asItem(await apiRequest<unknown>(`/wardrobe/items/${id}`, { signal }));
}

export async function fetchStats(signal?: AbortSignal): Promise<WardrobeStatsResponse> {
  const value = await apiRequest<unknown>('/wardrobe/stats', { signal });
  if (!isRecord(value) || typeof value.total !== 'number' || typeof value.limit !== 'number') {
    throw new Error('Beklenmeyen yanıt.');
  }
  return value as unknown as WardrobeStatsResponse;
}

export async function updateItem(
  id: string,
  changes: UpdateWardrobeItemRequest,
): Promise<WardrobeItem> {
  return asItem(
    await apiRequest<unknown>(`/wardrobe/items/${id}`, { method: 'PATCH', body: changes }),
  );
}

export async function bulkUpdate(request: BulkUpdateRequest): Promise<{ updated: number }> {
  const value = await apiRequest<unknown>('/wardrobe/items/bulk-update', {
    method: 'POST',
    body: request,
  });
  return { updated: isRecord(value) && typeof value.updated === 'number' ? value.updated : 0 };
}

export async function markAllClean(): Promise<{ updated: number }> {
  const value = await apiRequest<unknown>('/wardrobe/items/mark-all-clean', { method: 'POST' });
  return { updated: isRecord(value) && typeof value.updated === 'number' ? value.updated : 0 };
}

/** 8.8. `404` çağıran tarafından yorumlanır ("Kaldır"da başarı, sözleşme 8.8 "İstemci"). */
export async function deleteItem(id: string): Promise<void> {
  await apiRequest<void>(`/wardrobe/items/${id}`, { method: 'DELETE' });
}

/** 8.2: gardıropta (`FAILED` olmayan) zaten bulunan özetler. */
export async function duplicateCheck(sourceHashes: readonly string[]): Promise<string[]> {
  if (sourceHashes.length === 0) return [];
  const value = await apiRequest<unknown>('/wardrobe/items/duplicate-check', {
    method: 'POST',
    body: { sourceHashes },
  });
  const existing = isRecord(value) ? value.existing : undefined;
  // Boş gövde de JSON olarak okunamayan yanıttır (`JSON.parse` hatasıyla aynı tür).
  if (value === undefined) throw new SyntaxError('Boş yanıt.');
  // Bozuk yanıt "eşleşme yok" sayılmaz: fotoğraf sorusuz yüklenirdi.
  if (!Array.isArray(existing) || !existing.every((hash) => typeof hash === 'string')) {
    throw new Error('Beklenmeyen yanıt.');
  }
  return existing as string[];
}
