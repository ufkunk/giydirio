// Gardırop sorguları (TanStack Query; kalıcı önbellekte, kullanıcı kimliğine bağlı, mimari 8.5).
// Izgara imleçli ve sonsuz kaydırmalıdır (8.3, 60'lık sayfa).
import type { WardrobeItem } from '@kombin/contract';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { uploadQueue } from '../upload/queue.ts';
import {
  WARDROBE_KEYS,
  fetchItem,
  fetchStats,
  fetchWardrobePage,
  type WardrobeFilter,
  type WardrobePage,
} from './api.ts';

export function useWardrobeList(filter: WardrobeFilter) {
  return useInfiniteQuery({
    queryKey: WARDROBE_KEYS.list(filter),
    queryFn: ({ pageParam, signal }) => fetchWardrobePage(filter, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: WardrobePage) => last.nextCursor,
  });
}

export function useWardrobeStats() {
  const query = useQuery({
    queryKey: WARDROBE_KEYS.stats,
    queryFn: ({ signal }) => fetchStats(signal),
  });
  const total = query.data?.total;
  const limit = query.data?.limit;
  useEffect(() => {
    if (typeof total === 'number' && typeof limit === 'number') {
      uploadQueue.notifyCapacity(total, limit);
    }
  }, [total, limit]);
  return query;
}

/** Ayrıntı: önce önbellekteki liste sayfalarından başlangıç verisi, sonra `GET /items/{id}`. */
export function useWardrobeItem(id: string) {
  const client = useQueryClient();
  return useQuery({
    queryKey: WARDROBE_KEYS.item(id),
    queryFn: ({ signal }) => fetchItem(id, signal),
    initialData: () => findCachedItem(client, id),
    initialDataUpdatedAt: 0,
    // İşlenen parçanın fotoğrafı hazır olunca kendiliğinden yerine gelir (G-08).
    refetchInterval: (query) => (query.state.data?.status === 'PROCESSING' ? ITEM_POLL_MS : false),
  });
}

const ITEM_POLL_MS = 5_000;

/** Parça silindi / kaldırıldı: ayrıntı ve liste önbelleklerinden çıkar, sayaçlar yenilenir. */
export function removeItemFromCache(client: Client, id: string): void {
  client.removeQueries({ queryKey: WARDROBE_KEYS.item(id), exact: true });
  client.setQueriesData<{ pages: WardrobePage[]; pageParams: unknown[] }>(
    { queryKey: [...WARDROBE_KEYS.all, 'list'] },
    (data) =>
      data
        ? {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              items: page.items.filter((existing) => existing.id !== id),
            })),
          }
        : data,
  );
  void client.invalidateQueries({ queryKey: WARDROBE_KEYS.all });
}

type Client = ReturnType<typeof useQueryClient>;

export function findCachedItem(client: Client, id: string): WardrobeItem | undefined {
  const lists = client.getQueriesData<{ pages: WardrobePage[] }>({
    queryKey: [...WARDROBE_KEYS.all, 'list'],
  });
  for (const [, data] of lists) {
    for (const page of data?.pages ?? []) {
      const found = page.items.find((item) => item.id === id);
      if (found) return found;
    }
  }
  return undefined;
}

/** Yazmadan sonra ayrıntı önbelleği güncellenir, listeler ve sayaçlar yenilenir. */
export function applyItemUpdate(client: Client, item: WardrobeItem): void {
  client.setQueryData(WARDROBE_KEYS.item(item.id), item);
  client.setQueriesData<{ pages: WardrobePage[]; pageParams: unknown[] }>(
    { queryKey: [...WARDROBE_KEYS.all, 'list'] },
    (data) =>
      data
        ? {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              items: page.items.map((existing) => (existing.id === item.id ? item : existing)),
            })),
          }
        : data,
  );
  void client.invalidateQueries({ queryKey: WARDROBE_KEYS.stats });
}

export function refreshWardrobe(client: Client): Promise<void> {
  return client.invalidateQueries({ queryKey: WARDROBE_KEYS.all });
}
