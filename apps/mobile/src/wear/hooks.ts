// Giydiklerim (12.2) ve "Beğendiğim kombinler" (11.4) sorguları: imleçli, sonsuz kaydırmalı, 20'lik
// sayfa (sözleşme 1.8). Kalıcı önbellektedir (kullanıcı kimliğine bağlı, mimari 8.5): bağlantısızken
// son kaydedilen hâl görünür.
import type { LikedOutfit, WearLog } from '@kombin/contract';
import { useInfiniteQuery } from '@tanstack/react-query';
import { WEAR_KEYS, fetchLikedOutfits, fetchWearLogs, type Page } from './api.ts';
import { dayHeader } from './texts.ts';

export type WornRow =
  { kind: 'day'; key: string; title: string } | { kind: 'log'; key: string; log: WearLog };

/**
 * Kayıtları gün başlıklarıyla düz satır listesine çevirir (sıra sunucudaki gibi, en yeniden eskiye);
 * sayfa sınırında yinelenen kayıt atlanır.
 */
export function wornRows(logs: readonly WearLog[], today: string): WornRow[] {
  const rows: WornRow[] = [];
  const seen = new Set<string>();
  let lastDay: string | null = null;
  for (const log of logs) {
    if (seen.has(log.id)) continue;
    seen.add(log.id);
    if (log.localDate !== lastDay) {
      lastDay = log.localDate;
      rows.push({
        kind: 'day',
        key: `day-${log.localDate}-${rows.length}`,
        title: dayHeader(log.localDate, today),
      });
    }
    rows.push({ kind: 'log', key: log.id, log });
  }
  return rows;
}

/**
 * Bellekte, kalıcı önbellekte ve yenilemede (sonsuz sorgu bütün sayfaları yeniden çeker) tutulan en
 * çok sayfa: 25 × 20 = 500 kayıt. TanStack `maxPages` ileri yönlü imleçte listenin BAŞINI atar ve
 * sözleşmede geri imleç yok (1.8); bu yüzden sınır, sınıra gelince sonraki sayfayı istememekle
 * uygulanır (en eski kayıtlar gösterilmez; Giydiklerim'de ~1,5 yıl).
 */
export const MAX_LIST_PAGES = 25;

export function nextCursorOf<T>(last: Page<T>, all: readonly Page<T>[]): string | null {
  return all.length >= MAX_LIST_PAGES ? null : last.nextCursor;
}

export function useWearLogs() {
  return useInfiniteQuery({
    queryKey: WEAR_KEYS.wearLogs,
    queryFn: ({ pageParam, signal }) => fetchWearLogs(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<WearLog>, all: Page<WearLog>[]) => nextCursorOf(last, all),
  });
}

export function useLikedOutfits() {
  return useInfiniteQuery({
    queryKey: WEAR_KEYS.liked,
    queryFn: ({ pageParam, signal }) => fetchLikedOutfits(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<LikedOutfit>, all: Page<LikedOutfit>[]) =>
      nextCursorOf(last, all),
  });
}

/** Sonsuz sorgunun sayfalarından bir kaydı çıkarır (11.3 silme sonrası). */
export function withoutRow<T>(
  data: { pages: Page<T>[]; pageParams: unknown[] } | undefined,
  keep: (row: T) => boolean,
) {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({ ...page, items: page.items.filter(keep) })),
  };
}
