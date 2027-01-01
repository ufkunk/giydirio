// Önbellekteki kopyanın bir bölümünü değiştiren (iyimser veya kısmi) yazmalar (A18 Ö-1).
//
// `setQueryData` / `setQueriesData` zaman verilmezse `dataUpdatedAt`'ı "şimdi" yapar; bir beğeni,
// sunucudan hiç alınmamış akışın 7 günlük disk ömrünü (persister.ts) baştan başlatırdı. Buradaki
// yardımcılar her sorgunun KENDİ zamanını ve "bayat" (`isInvalidated`) işaretini korur.
//
// Sunucudan nesnenin tamamı geldiyse `setQueryData` kullanılır: veri gerçekten yenidir.
import {
  notifyManager,
  type Query,
  type QueryClient,
  type QueryFilters,
  type QueryKey,
} from '@tanstack/react-query';

/** `undefined` veya aynı nesne dönerse sorguya dokunulmaz. */
type Patch<T> = (data: T | undefined) => T | undefined;

/** Süzgece uyan, verisi olan sorguları değiştirir; verisi olmayan sorgu oluşturulmaz. */
export function patchQueriesData<T>(
  client: QueryClient,
  filters: QueryFilters,
  patch: Patch<T>,
): void {
  notifyManager.batch(() => {
    for (const query of client.getQueryCache().findAll(filters)) {
      const { data, dataUpdatedAt, isInvalidated } = query.state;
      if (data === undefined) continue;
      const next = patch(data as T);
      if (next === undefined || next === data) continue;
      client.setQueryData<unknown>(query.queryKey, next, { updatedAt: dataUpdatedAt });
      // `setQueryData` işareti kaldırır; bekleyen yenileme (ör. bağlantısızken) unutulmasın.
      // Sınır: yenileme SÜRERKEN yazılırsa kütüphanenin geri dönüş kopyasında işaret yoktur ve
      // düz `cancelQueries` onu siler; sorgu iptali `cancelRefresh` ile yapılır.
      if (isInvalidated) query.invalidate();
    }
  });
}

/**
 * Kısmi yazmadan önce süren okumayı iptal eder (eski yanıt yazılanı ezmesin). İptal edilen yenileme
 * unutulmaz: sorgu bayat işaretli kalır (A18 K-1); yeni istek başlatılmaz. Ardından sunucudan gelen
 * tam nesne yazılacaksa düz `cancelQueries` yeterlidir.
 */
export async function cancelRefresh(client: QueryClient, filters: QueryFilters): Promise<void> {
  const pending = client
    .getQueryCache()
    .findAll(filters)
    .filter(
      ({ state }) =>
        state.isInvalidated || (state.fetchStatus !== 'idle' && !state.fetchMeta?.fetchMore),
    )
    .map((query) => ({ query, updatedAt: query.state.dataUpdatedAt }));
  await client.cancelQueries(filters);
  for (const { query, updatedAt } of pending) {
    // Bu arada sunucudan yeni yanıt geldiyse işaret gerekmez.
    const { data, dataUpdatedAt } = query.state;
    if (data !== undefined && dataUpdatedAt === updatedAt) query.invalidate();
  }
}

/** Yenileme sürüyor (ilk yükleme ve sonraki sayfa isteği değil). */
export function isRefreshing({ state }: Query): boolean {
  return state.data !== undefined && state.fetchStatus !== 'idle' && !state.fetchMeta?.fetchMore;
}

/**
 * Sunucuya yazılan değişiklikten sonra: o sırada SÜREN yenileme değişiklikten önce okunmuş olabilir
 * ve gelince yeni değeri geri çevirirdi; baştan başlatılır (A19). Süren yenileme yoksa istek yapılmaz.
 * Yoldaki sonraki sayfa eldeki satırlara dokunmaz (useNextPage.ts).
 */
export function restartRefresh(client: QueryClient, queryKey: QueryKey): void {
  void client.invalidateQueries({ queryKey, predicate: isRefreshing });
}

/** Tek sorgu (anahtar birebir). */
export function patchQueryData<T>(client: QueryClient, queryKey: QueryKey, patch: Patch<T>): void {
  patchQueriesData<T>(client, { queryKey, exact: true }, patch);
}
