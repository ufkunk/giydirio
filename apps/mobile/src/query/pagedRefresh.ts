// Çok sayfalı yenilemenin zamanı (A19 Ö-2; mimari 8.5, 7 gün kuralı).
//
// TanStack sonsuz listeyi sayfa sayfa yeniden okur; yeniden denemede ve duraklama sonrasında o ana
// kadar aldığı sayfaları saklar, bitince de bütün listeye "şimdi alındı" damgası vurur. Yenileme
// bağlantı kopmasıyla (ya da telefon uyuyunca) yarıda kalıp günler sonra sürerse eski 1. sayfa yeni
// sayılırdı. Burada, `LIST_FRESH_MS`'den uzun süren çok sayfalı yenilemenin zamanı BAŞLADIĞI an
// yapılır (1. sayfa bundan eski olamaz), liste bayat kalır ve açıksa bir kez daha yenilenir.
//
// Yenilemeyi kim başlatırsa başlatsın (aşağı çekme, odaklanma, bağlantı, bayat işaretleme) geçerli
// olsun diye sorgu istemcisine bağlanır. Sonraki sayfa isteğinin zamanı useNextPage.ts'tedir.
import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';

/**
 * Sayfa eklemek için listenin en çok bu kadar eski olmasına izin verilir. Her eklenen sayfa listenin
 * zamanını yenilediğinden eski sayfalar olduğundan en çok (sayfa sayısı × bu süre) yeni görünür.
 * Çok sayfalı bir yenileme de en çok bu kadar sürerse "bitince alınmış" sayılır.
 */
export const LIST_FRESH_MS = 5 * 60 * 1000;

/** Geleceğe tarihli veri (saat düzeltildi) de eski sayılır. */
export const isOld = (updatedAt: number) => Math.abs(Date.now() - updatedAt) > LIST_FRESH_MS;

/** Sonsuz listenin sayfa sayısı; sayfasız sorguda 0. */
export function pageCount(query: Query): number {
  return (query.state.data as Partial<InfiniteData<unknown>> | undefined)?.pages?.length ?? 0;
}

export function watchPagedRefresh(client: QueryClient): void {
  /** Süren yenilemenin ilk isteğinin gittiği an; bağlantı beklerken (istek yok) kayıt da yoktur. */
  const startedAt = new WeakMap<Query, number>();
  /** Uzun sürdüğü için burada yeniden başlatılan yenilemeler: yavaş ağda döngü olmasın. */
  const repeated = new WeakSet<Query>();

  client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return;
    const { action, query } = event;
    if (query.state.fetchMeta?.fetchMore) return;
    if (action.type === 'fetch') {
      if (query.state.fetchStatus === 'paused') startedAt.delete(query);
      else startedAt.set(query, Date.now());
    } else if (action.type === 'continue') {
      if (!startedAt.has(query)) startedAt.set(query, Date.now());
    } else if (action.type === 'success' && !action.manual) {
      const started = startedAt.get(query);
      const wasRepeat = repeated.delete(query);
      if (started === undefined || !isOld(started) || pageCount(query) < 2) return;
      query.setState({ dataUpdatedAt: started, isInvalidated: true });
      if (wasRepeat) return;
      // Kütüphane biten isteği kapattıktan sonra; bu arada başlayan yenileme iptal edilmez.
      void Promise.resolve().then(() => {
        if (!query.isActive()) return;
        repeated.add(query);
        return client.invalidateQueries(
          { predicate: (other) => other === query },
          { cancelRefetch: false },
        );
      });
    }
  });
}
