// Sonsuz listede güvenli "sonraki sayfa" (A18 Ö-1).
//
// TanStack `fetchNextPage()` tek başına kullanılmaz: süren yenilemeyi iptal eder, sayfa gelince de
// BÜTÜN listenin `dataUpdatedAt`'ını "şimdi" yapıp `isInvalidated`'ı siler. Eski 1. sayfa yeni
// sayılır; 7 günlük disk ömrü (persister.ts) ve bekleyen yenileme bozulur. Buradaki sıra:
// 1. Yenileme sürüyorsa (bağlantısız duraklamış olan dahil) bitmesi beklenir, iptal edilmez.
// 2. Liste bayatsa (`isInvalidated`, son yenilemesi başarısız ya da verisi `LIST_FRESH_MS`'den eski;
//    diskten gelen eski liste dahil) önce yenilenir.
// 3. Yenileme başarısızsa sonraki sayfa istenmez, zaman değişmez; altta hata + "Tekrar dene".
// 4. Bağlantı yokken ya da uygulama arka plandayken istek yapılmaz: TanStack duraklayan isteği günler
//    sonra yaş ölçmeden sürdürür. Beklenir, dönünce 2. adımdan başlanır; yoldayken duraklayan sayfa
//    isteği bırakılır. Sayfa geldiğinde liste eskimişse eski zamanı korunur ve yenilenir.
//    Çok sayfalı yenilemenin kendisi yarıda kalıp geç biterse: pagedRefresh.ts.
// 5. İmleç geçersizse (`INVALID_CURSOR`) "Tekrar dene" aynı imleci istemez, listeyi baştan yeniler.
// 6. Gelen sayfa, eldeki sayfaların GÜNCEL hâline eklenir (A19). TanStack istek anındaki kopyaya
//    ekler: sayfa yoldayken yapılan beğeni, parça düzenlemesi ya da istek reddi geri dönerdi. Bu
//    yüzden kısmi yazmalar (patchCache.ts) yoldaki sayfa isteğini iptal etmek zorunda değildir.
//
// `onEndReached` aynı içerik için bir kez tetiklenir; bu yüzden istek unutulmaz: yenileme bitince,
// başka bir yenileme sayfa isteğini iptal ederse ya da hatadan sonra liste kendiliğinden yenilenirse
// sonraki sayfa yine istenir.
import {
  focusManager,
  hashKey,
  onlineManager,
  useQueryClient,
  type InfiniteData,
  type Query,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isApiError } from '../api/errors.ts';
import { useIsOnline } from '../network/online.ts';
import { getSessionToken } from '../session/session.ts';
import { isOld, pageCount } from './pagedRefresh.ts';

/**
 * Araya giren iptaller yüzünden sonsuz döngü olmasın: bir tetiklemede en çok bu kadar istek yapılır.
 * Dolunca altta hata + "Tekrar dene" görünür; liste yenilenirse hata kalkar, sayfa yine istenir.
 */
const MAX_REQUESTS = 4;
const STALLED = new Error('NEXT_PAGE_STALLED');

/** `useInfiniteQuery` sonucunun kullanılan bölümü. */
interface PagedQuery {
  readonly dataUpdatedAt: number;
  readonly error: unknown;
  readonly hasNextPage: boolean;
  readonly isError: boolean;
  readonly isSuccess: boolean;
  readonly isFetching: boolean;
  readonly isFetchingNextPage: boolean;
  readonly isFetchNextPageError: boolean;
  readonly fetchStatus: 'fetching' | 'paused' | 'idle';
  readonly refetch: () => Promise<unknown>;
  readonly fetchNextPage: () => Promise<unknown>;
}

export interface NextPage {
  /** Alt bilgi göstergesi: sonraki sayfa ya da onun beklediği yenileme sürüyor. */
  readonly loading: boolean;
  /** Sonraki sayfa ya da ondan önceki yenileme alınamadı; yoksa `null`. */
  readonly error: unknown;
  /** Liste sonu. Hata görünürken kendiliğinden yinelenmez. */
  readonly onEndReached: () => void;
  /** Alt bilgideki "Tekrar dene". */
  readonly retry: () => void;
}

const isForward = (query: Query) => query.state.fetchMeta?.fetchMore?.direction === 'forward';

function hasNext(query: Query): boolean {
  // Gözlemcinin sonucu durumla aynı anda güncellenir; React çizimini beklemek gerekmez.
  const result = query.observers[0]?.getCurrentResult() as { hasNextPage?: boolean } | undefined;
  return result?.hasNextPage === true;
}

function needsRefresh(query: Query): boolean {
  const { dataUpdatedAt, error, isInvalidated, status } = query.state;
  if (isOld(dataUpdatedAt)) return true;
  // Sonraki sayfa hatası da `isInvalidated` yapar; eldeki sayfalar yine günceldir. Geçersiz imleç
  // ise ancak yenilenen listeyle değişir.
  if (status === 'error' && isForward(query)) return isApiError(error, 'INVALID_CURSOR');
  return isInvalidated || status === 'error';
}

const canRequest = () => onlineManager.isOnline() && focusManager.isFocused();

/** `ready` olana kadar bekler; iptalde ve sorgu silinince de döner. */
async function until(
  client: QueryClient,
  query: Query,
  signal: AbortSignal,
  ready: () => boolean,
): Promise<void> {
  const cache = client.getQueryCache();
  const done = () => signal.aborted || cache.get(query.queryHash) !== query || ready();
  // Döngü: haber geldikten hemen sonra (aynı anda) yeni bir yenileme başlamış olabilir.
  while (!done()) {
    await new Promise<void>((resolve) => {
      const check = () => {
        if (!done()) return;
        for (const stop of stops) stop();
        signal.removeEventListener('abort', check);
        resolve();
      };
      const stops = [
        cache.subscribe(check),
        onlineManager.subscribe(check),
        focusManager.subscribe(check),
      ];
      signal.addEventListener('abort', check);
    });
  }
}

/**
 * Sonraki sayfayı ister. İstek ne kadar sürerse sürsün eski liste "şimdi alınmış" sayılmaz; istek
 * sürerken eldeki sayfalara yapılan yazmalar korunur.
 */
async function requestPage(
  client: QueryClient,
  query: Query,
  fetchNextPage: PagedQuery['fetchNextPage'],
): Promise<void> {
  const listUpdatedAt = query.state.dataUpdatedAt;
  const before = pageCount(query);
  let held = query.state.data as InfiniteData<unknown>;
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.query !== query) return;
    const { action } = event;
    if (action.type === 'success' && !action.manual && isForward(query)) {
      const received = query.state.data as InfiniteData<unknown>;
      query.setState({
        data: {
          pages: [...held.pages, ...received.pages.slice(before)],
          pageParams: [...held.pageParams, ...received.pageParams.slice(before)],
        },
        ...(isOld(listUpdatedAt) && { dataUpdatedAt: listUpdatedAt, isInvalidated: true }),
      });
      return;
    }
    if (query.state.data !== undefined) held = query.state.data as InfiniteData<unknown>;
    if (action.type === 'pause' && isForward(query)) {
      // Yeniden denemeler arasında bağlantı koptu ya da uygulama arka plana geçti.
      const { isInvalidated } = query.state;
      void query.cancel({ revert: true });
      if (isInvalidated) query.invalidate();
    }
  });
  try {
    await fetchNextPage();
  } finally {
    unsubscribe();
  }
}

/** `failed`: yenileme ya da sayfa alınamadı; `stalled`: istekler hep yarıda kesildi. */
type Outcome = 'done' | 'failed' | 'stalled';

/** Ekran kapandıysa / kullanıcı değiştiyse istek yapılmaz. */
async function loadNextPage(
  client: QueryClient,
  query: Query,
  actions: Pick<PagedQuery, 'refetch' | 'fetchNextPage'>,
  signal: AbortSignal,
): Promise<Outcome> {
  const token = getSessionToken();
  // Önceki hata bu denemeyi bitirmez; yalnız yeni hata sayılır.
  const { errorUpdateCount } = query.state;
  // Sayfa zaten isteniyor olabilir (aynı sorgunun başka bir ekranı): sonucu beklenir.
  let before = query.state.fetchStatus !== 'idle' && isForward(query) ? pageCount(query) : Infinity;
  let added = false;
  let requests = 0;
  // Beklendiyse yeni istekten önce bir tur geçirilir: isteği iptal eden (`cancelRefresh`) listeyi
  // iptalden hemen sonra bayat işaretler; o zaman sayfa değil yenileme istenmelidir.
  let yielded = query.state.fetchStatus === 'idle';
  for (;;) {
    // Süren istek bitene ve kapalı sorgu açılana kadar beklenir.
    await until(
      client,
      query,
      signal,
      () => query.state.fetchStatus === 'idle' && query.isActive(),
    );
    if (
      signal.aborted ||
      client.getQueryCache().get(query.queryHash) !== query ||
      getSessionToken() !== token
    ) {
      return 'done';
    }
    // Beklemeden dönerken yeni bir yenileme başladıysa o da beklenir.
    if (query.state.fetchStatus !== 'idle') {
      yielded = false;
      continue;
    }
    if (query.state.status === 'error' && query.state.errorUpdateCount !== errorUpdateCount) {
      return 'failed';
    }
    // Sayfa eklenmediyse istek iptal edilmiştir (aşağı çekme, bayat işaretleme, duraklama): yeniden
    // denenir. Eklendi ama liste bu arada eskidiyse yalnız yenileme kalır.
    if (pageCount(query) > before) added = true;
    before = Infinity;
    if (query.state.data === undefined) return 'done';
    if (added ? !needsRefresh(query) : !hasNext(query)) return 'done';
    if (!canRequest()) {
      await until(client, query, signal, canRequest);
      yielded = false;
      continue;
    }
    if (requests === MAX_REQUESTS) return 'stalled';
    if (!yielded) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      yielded = true;
      continue;
    }
    yielded = false;
    requests += 1;
    if (needsRefresh(query)) {
      await actions.refetch();
    } else {
      before = pageCount(query);
      await requestPage(client, query, actions.fetchNextPage);
    }
  }
}

/** `queryKey`, `result`'ın sorgu anahtarıdır; değişince (süzgeç, kişi) bekleyen istek bırakılır. */
export function useNextPage(queryKey: QueryKey, result: PagedQuery): NextPage {
  const client = useQueryClient();
  const online = useIsOnline();
  const hash = hashKey(queryKey);
  const { dataUpdatedAt, hasNextPage, isError, isFetching, isSuccess, refetch, fetchNextPage } =
    result;
  const running = useRef<AbortController | null>(null);
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  const [problem, setProblem] = useState<{
    readonly hash: string;
    readonly kind: 'failed' | 'stalled';
    /** Hata anında listenin zamanı; değiştiyse liste yenilenmiştir. */
    readonly updatedAt: number;
  } | null>(null);

  useEffect(
    () => () => {
      running.current?.abort();
      running.current = null;
    },
    [client, hash],
  );

  const start = useCallback(() => {
    // Oturum düştüyse (ekran henüz kapanmadı) yeni istek başlatılmaz.
    if (running.current || getSessionToken() === null) return;
    const query = client.getQueryCache().get(hash);
    if (!query) return;
    const controller = new AbortController();
    running.current = controller;
    setWaitingFor(hash);
    setProblem(null);
    void loadNextPage(client, query, { refetch, fetchNextPage }, controller.signal)
      .catch((): Outcome => 'failed')
      .then((outcome) => {
        if (running.current !== controller) return;
        running.current = null;
        setWaitingFor(null);
        if (outcome === 'done') return;
        // Sonraki sayfanın imleci geçersizse hata `isFetchNextPageError`'dan görünür; liste baştan
        // yüklenince (bazı ekranlar kendiliğinden yükler) sayfa sürdürülmez.
        const invalidCursor = isApiError(query.state.error, 'INVALID_CURSOR');
        if (outcome === 'failed' && invalidCursor && isForward(query)) return;
        setProblem({ hash, kind: outcome, updatedAt: query.state.dataUpdatedAt });
      });
  }, [client, hash, refetch, fetchNextPage]);

  const kind = problem?.hash === hash ? problem.kind : null;
  const failed = kind === 'failed';
  // Hatadan sonra liste yenilendiyse (bağlantı geldi, aşağı çekildi) yarım kalan istek sürer. Yarıda
  // kesilen isteklerde sorgunun kendisi hatasızdır; yenilendiği zamanından anlaşılır.
  const recovered = failed || (kind === 'stalled' && problem?.updatedAt !== dataUpdatedAt);
  useEffect(() => {
    if (recovered && isSuccess && !isFetching) start();
  }, [recovered, isSuccess, isFetching, start]);

  let error: unknown = null;
  if (result.isFetchNextPageError || (failed && isError && !isFetching)) error = result.error;
  else if (kind === 'stalled') error = STALLED;

  return {
    loading:
      result.isFetchingNextPage ||
      (waitingFor === hash && online && result.fetchStatus !== 'paused'),
    error,
    onEndReached: () => {
      if (hasNextPage && error === null) start();
    },
    retry: start,
  };
}
