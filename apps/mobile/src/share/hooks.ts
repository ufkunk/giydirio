// Akış (13.1), Paylaşımlarım (7.3), beğenenler (13.4) sorguları ve paylaşımın önbellekteki bütün
// kopyalarını birlikte güncelleyen yardımcılar (beğeni, açıklama, silme).
import { ERROR_CODES, type Share } from '@kombin/contract';
import {
  matchQuery,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/errors.ts';
import { patchQueriesData, patchQueryData, restartRefresh } from '../query/patchCache.ts';
import type { Page } from '../wear/api.ts';
import { nextCursorOf } from '../wear/hooks.ts';
import {
  SHARE_KEYS,
  fetchFeed,
  fetchLikes,
  fetchUserShares,
  setLike,
  type FeedPage,
  type Liker,
} from './api.ts';

export function useFeed() {
  return useInfiniteQuery({
    queryKey: SHARE_KEYS.feed,
    queryFn: ({ pageParam, signal }) => fetchFeed(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: FeedPage, all: FeedPage[]) => nextCursorOf(last, all),
  });
}

export function useMyShares(userId: string | null) {
  return useInfiniteQuery({
    queryKey: SHARE_KEYS.myShares(userId ?? 'none'),
    queryFn: ({ pageParam, signal }) => fetchUserShares(userId as string, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<Share>, all: Page<Share>[]) => nextCursorOf(last, all),
    enabled: userId !== null,
    // Profil her açılışta yenilenir (P-30; paylaşımın gizlenmesi başka yerde olur).
    refetchOnMount: 'always',
  });
}

export function useLikers(shareId: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: SHARE_KEYS.likes(shareId),
    queryFn: ({ pageParam, signal }) => fetchLikes(shareId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<Liker>, all: Page<Liker>[]) => nextCursorOf(last, all),
    enabled,
    refetchOnMount: 'always',
  });
}

/** Sonsuz listeden tekrarlananları atarak düz liste (sayfa sınırında aynı kayıt gelebilir). */
export function uniqueItems<T extends { id: string }>(pages: readonly Page<T>[] | undefined): T[] {
  const seen = new Set<string>();
  const all: T[] = [];
  for (const page of pages ?? []) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      all.push(item);
    }
  }
  return all;
}

type ShareChange = (share: Share) => Share | null;

function mapPages<P extends Page<Share>>(
  data: InfiniteData<P, unknown> | undefined,
  change: ShareChange,
  id: string,
): InfiniteData<P, unknown> | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.flatMap((share) => {
        if (share.id !== id) return [share];
        const next = change(share);
        return next ? [next] : [];
      }),
    })),
  };
}

/** Paylaşımın akış, ayrıntı ve Paylaşımlarım kopyalarını değiştirir (`null`: kaldır). */
export function updateShareEverywhere(client: QueryClient, id: string, change: ShareChange): void {
  patchQueriesData<InfiniteData<FeedPage, unknown>>(client, { queryKey: SHARE_KEYS.feed }, (data) =>
    mapPages(data, change, id),
  );
  patchQueriesData<InfiniteData<Page<Share>, unknown>>(
    client,
    { queryKey: SHARE_KEYS.myRoot },
    (data) => mapPages(data, change, id),
  );
  // `null` (kaldır) ayrıntı kopyasına dokunmaz; onu çağıran siler.
  patchQueryData<Share>(client, SHARE_KEYS.share(id), (detail) =>
    detail ? (change(detail) ?? undefined) : detail,
  );
}

const shareListKeys = (id: string) => [SHARE_KEYS.feed, SHARE_KEYS.myRoot, SHARE_KEYS.share(id)];

/**
 * Paylaşım değişikliği sunucuya yazıldı: yoldaki yenilemeler değişiklikten önce okunmuş olabilir,
 * baştan başlatılır.
 */
export function restartShareRefreshes(client: QueryClient, id: string): void {
  for (const key of shareListKeys(id)) restartRefresh(client, key);
}

/**
 * Yazma isteği sürerken tamamlanan yenileme yazmadan önce okunmuş olabilir; gelen kopyaya iyimser
 * değer aynı anda yeniden işlenir, ekran eski değeri göstermez. Sonraki sayfa isteği kapsam dışıdır:
 * eldeki satırlara dokunmaz (useNextPage.ts). Dönen işlev bırakır.
 */
function keepDuringRefresh(client: QueryClient, id: string, apply: () => void): () => void {
  return client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return;
    const { action, query } = event;
    if (action.type !== 'success' || action.manual || query.state.fetchMeta?.fetchMore) return;
    if (shareListKeys(id).some((queryKey) => matchQuery({ queryKey }, query))) apply();
  });
}

export function findShare(client: QueryClient, id: string): Share | undefined {
  const detail = client.getQueryData<Share>(SHARE_KEYS.share(id));
  if (detail) return detail;
  const lists = [
    ...client.getQueriesData<InfiniteData<FeedPage, unknown>>({ queryKey: SHARE_KEYS.feed }),
    ...client.getQueriesData<InfiniteData<Page<Share>, unknown>>({ queryKey: SHARE_KEYS.myRoot }),
  ];
  for (const [, data] of lists) {
    for (const page of data?.pages ?? []) {
      const found = page.items.find((share) => share.id === id);
      if (found) return found;
    }
  }
  return undefined;
}

export type LikeError =
  | { readonly kind: 'offline'; readonly liked: boolean }
  /** 429 / 5xx vb.: API metni + "Tekrar dene" (Kugisaki K-5). */
  | { readonly kind: 'api'; readonly text: string; readonly liked: boolean }
  | { readonly kind: 'notFound' };

/**
 * Beğeni (13.2/13.3): iyimser güncelleme; başarısızsa eski hâline döner. Bağlantı yoksa kartta
 * "Bağlantı yok." + "Tekrar dene"; `404`'te "Bulunamadı.". Aynı paylaşımda istek sürerken yeni
 * dokunuş yok sayılır.
 */
export function useLikeActions() {
  const client = useQueryClient();
  const busy = useRef(new Set<string>());
  const [errors, setErrors] = useState<ReadonlyMap<string, LikeError>>(() => new Map());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const setError = useCallback((id: string, error: LikeError | null) => {
    if (!mounted.current) return;
    setErrors((current) => {
      if (!error && !current.has(id)) return current;
      const next = new Map(current);
      if (error) next.set(id, error);
      else next.delete(id);
      return next;
    });
  }, []);

  const setLiked = useCallback(
    async (share: Share, liked: boolean) => {
      const id = share.id;
      if (busy.current.has(id)) return;
      const current = findShare(client, id) ?? share;
      if (current.likedByMe === liked) {
        // Yenileme istenen hâli zaten getirdi ("Tekrar dene"nin yapacağı iş kalmadı).
        setError(id, null);
        return;
      }
      busy.current.add(id);
      setError(id, null);
      const delta = liked ? 1 : -1;
      const showLiked = () =>
        updateShareEverywhere(client, id, (item) =>
          item.likedByMe === liked
            ? item
            : { ...item, likedByMe: liked, likeCount: Math.max(0, item.likeCount + delta) },
        );
      showLiked();
      const release = keepDuringRefresh(client, id, showLiked);
      try {
        const response = await setLike(id, liked);
        updateShareEverywhere(client, id, (item) => ({
          ...item,
          likedByMe: response.liked,
          likeCount: response.likeCount,
        }));
        restartShareRefreshes(client, id);
        void client.invalidateQueries({ queryKey: SHARE_KEYS.likes(id) });
      } catch (error) {
        // Eski değeri taşıyan kopya olduğu gibi kalır (Kugisaki K-5). İstenen değeri taşıyan kopyada
        // değerin iyimser mi, araya giren yenilemeyle sunucudan mı geldiği ayırt edilemez; geri alınır.
        updateShareEverywhere(client, id, (item) =>
          item.likedByMe === liked
            ? { ...item, likedByMe: !liked, likeCount: Math.max(0, item.likeCount - delta) }
            : item,
        );
        // Yanıt gelmediyse istek sunucuda işlenmiş olabilir: doğru değer sunucudan alınır.
        if (!(error instanceof ApiError)) {
          for (const queryKey of [...shareListKeys(id), SHARE_KEYS.likes(id)]) {
            void client.invalidateQueries({ queryKey });
          }
        }
        if (error instanceof ApiError && error.status === 404) {
          setError(id, { kind: 'notFound' });
        } else if (error instanceof ApiError) {
          setError(id, {
            kind: 'api',
            text: error.message || ERROR_CODES.INTERNAL_ERROR.message,
            liked,
          });
        } else {
          setError(id, { kind: 'offline', liked });
        }
      } finally {
        release();
        busy.current.delete(id);
      }
    },
    [client, setError],
  );

  const toggle = useCallback(
    (share: Share) => {
      const current = findShare(client, share.id) ?? share;
      void setLiked(share, !current.likedByMe);
    },
    [client, setLiked],
  );

  /** Fotoğrafa çift dokunuş: yalnız beğenir (beğeniyi geri almaz). */
  const like = useCallback((share: Share) => void setLiked(share, true), [setLiked]);

  /** Bağlantı yoksa kartın "Tekrar dene"si: aynı isteği yineler. */
  const retry = useCallback(
    (share: Share) => {
      const error = errors.get(share.id);
      if (error?.kind === 'offline' || error?.kind === 'api') void setLiked(share, error.liked);
    },
    [errors, setLiked],
  );

  return { errors, toggle, like, retry };
}
