// TanStack Query istemcisi ve kalıcı önbellek (mimari 8.5). Önbellek cihazda kalıcıdır ve sahibi
// kullanıcının kimliğiyle (`Me.id`) etiketlenir (userData.ts). Jeton bu önbelleğe girmez.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, defaultShouldDehydrateQuery, type Query } from '@tanstack/react-query';
import { ApiError, NetworkError } from '../api/errors.ts';
import { watchPagedRefresh } from './pagedRefresh.ts';
import { createOwnedPersister } from './persister.ts';

export const QUERY_CACHE_STORAGE_KEY = 'kombin.query-cache';
/**
 * Kalıcı önbelleğin en uzun ömrü; `gcTime` bundan kısa olamaz. Sorgu başına, `dataUpdatedAt`'tan
 * sayılır (persister.ts): sorgunun sunucudan son yanıt aldığı an. Yereldeki kısmi ve iyimser
 * yazmalar bu anı değiştirmez (patchCache.ts); sunucudan tam nesne gelen yazmalar yeniler.
 */
export const PERSIST_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Önbellek biçimi değişirse artırılır; eski kayıt okunmaz. */
export const PERSIST_BUSTER = 'v1';
const MAX_NETWORK_RETRIES = 2;

/**
 * Yeniden deneme: `4xx` hiç (401 dahil, sözleşme 1.2; 426; 429 `Retry-After` ilgili ekranda),
 * `5xx` ve bağlantı hatası en çok 2 kez.
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError) return error.status >= 500 && failureCount < MAX_NETWORK_RETRIES;
  if (error instanceof NetworkError) return failureCount < MAX_NETWORK_RETRIES;
  return false;
}

export function createQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: PERSIST_MAX_AGE_MS,
        retry: shouldRetry,
      },
      mutations: {
        retry: false,
        // Yazma bağlantısızken bekletilmez, "Bağlantı yok" + "Tekrar dene" verir (mimari 8.5).
        // Bekleyen (paused) mutation olmadığı için değişkenleri (şifre dahil) diske de yazılmaz.
        networkMode: 'always',
      },
    },
  });
  watchPagedRefresh(client);
  return client;
}

/**
 * Kalıcı önbelleğe yalnız sorgular yazılır; mutation'lar (değişkenlerinde şifre olabilir, H-03 Ö-2)
 * hiçbir durumda diske yazılmaz. Kombin sekmesinin hava ve öneri sorguları (`['outfit', …]`) da
 * yazılmaz: konuma göre alınan hava kişinin yaklaşık yerini ele verebilir ve veri günlüktür
 * (KOMBIN-HAVA-01, "konum kaydedilmez").
 * G5 (M5b): rozet sayıları (`['badges', …]`), bildirimler (`['notifications']`; P-40 önbellekten
 * gösterilmez) ve kullanıcı araması (`['social', 'search', …]`) da yazılmaz.
 * G6 (M6b): Engellediklerim (`['blocks']`; Y-05 önbellekten gösterilmez, g6-ayarlar-4) yazılmaz.
 * G6 (M6c): moderatör ekranları (`['moderation', …]`; şikayet içeriği cihaza yazılmaz,
 * KOMBIN-NFR-02, g6-ayarlar-9 notu) yazılmaz.
 */
const NOT_PERSISTED_HEADS = new Set(['outfit', 'badges', 'notifications', 'blocks', 'moderation']);

export function isPersistedQueryKey(key: readonly unknown[]): boolean {
  const [head, second] = key;
  if (typeof head === 'string' && NOT_PERSISTED_HEADS.has(head)) return false;
  return !(head === 'social' && second === 'search');
}

/**
 * Yenilemesi geçici bir nedenle (bağlantı, `5xx`, `429`) başarısız olan sorgunun son verisi diskte
 * kalır (A19): kayıt her yazmada baştan yazıldığından yoksa silinir, sonraki bağlantısız açılış boş
 * kalırdı. Diğer `4xx`'te kalmaz: sunucu içeriğin artık görülemeyeceğini söylüyor olabilir (silinen
 * paylaşım, biten arkadaşlık). Diske hatasız ve bayat işaretli yazılır (persister.ts).
 */
function keepsLastData({ state }: Query): boolean {
  if (state.status !== 'error' || state.data === undefined) return false;
  const error: unknown = state.error;
  if (error instanceof ApiError) return error.status >= 500 || error.status === 429;
  return error instanceof NetworkError;
}

export const PERSIST_DEHYDRATE_OPTIONS = {
  shouldDehydrateMutation: () => false,
  shouldDehydrateQuery: (query: Query) =>
    isPersistedQueryKey(query.queryKey) &&
    (defaultShouldDehydrateQuery(query) || keepsLastData(query)),
} as const;

/** Uygulamanın tek sorgu istemcisi (kök yerleşim kullanır). */
export const appQueryClient = createQueryClient();

/** Sahibine bağlı kalıcı önbellek (persister.ts). Sahip açılışta ve girişte ayarlanır. */
export const queryPersister = createOwnedPersister({
  storage: AsyncStorage,
  key: QUERY_CACHE_STORAGE_KEY,
  maxAgeMs: PERSIST_MAX_AGE_MS,
});
