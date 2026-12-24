// Yasal metin bağlantıları (KOMBIN-YASAL-01, -03): adresler `GET /meta`'dan; uygulama içi
// tarayıcıda açılır (g2-hesap-2 notu).
import type { QueryClient } from '@tanstack/react-query';
import type { MetaResponse } from '@kombin/contract';
import * as WebBrowser from 'expo-web-browser';
import { META_QUERY_KEY, fetchMeta } from '../api/meta.ts';

export type LegalLink = keyof MetaResponse['legal'];

/**
 * Önbellekteki `meta`, yoksa ağdan. `networkMode: 'always'`: bağlantı yokken sorgu duraklayıp
 * sessizce beklemez, hemen hata verir; çağıran "Bağlantı yok" gösterir (Kugisaki M2b K-3).
 */
export async function getMeta(queryClient: QueryClient): Promise<MetaResponse> {
  const cached = queryClient.getQueryData<MetaResponse>(META_QUERY_KEY);
  if (cached) return cached;
  return queryClient.fetchQuery({
    queryKey: META_QUERY_KEY,
    queryFn: ({ signal }) => fetchMeta(signal),
    networkMode: 'always',
  });
}

export async function openLegal(queryClient: QueryClient, kind: LegalLink): Promise<void> {
  const meta = await getMeta(queryClient).catch(() => null);
  const url = meta?.legal[kind]?.url;
  if (url) await WebBrowser.openBrowserAsync(url).catch(() => undefined);
}
