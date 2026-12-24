// Y-06 Yasal metin görünümü (g6-ayarlar-3; KOMBIN-YASAL-01). Metin web sayfasıdır (W-02, adres
// `GET /meta`'dan) ve uygulama içi tarayıcıda açılır (iOS SFSafariViewController, Android Custom
// Tabs). Bağlantı yokken tarayıcı açılmaz; uygulamanın kendi hata ekranı (`yasal-metin`) gösterilir.
// Metinler önbelleğe alınmaz (sürümü değişebilir).
import type { MetaLegalDocument } from '@kombin/contract';
import type { QueryClient } from '@tanstack/react-query';
import * as WebBrowser from 'expo-web-browser';
import { getMeta } from '../auth/legalLinks.ts';

export const LEGAL_TITLES: Record<MetaLegalDocument, string> = {
  TERMS_OF_USE: 'Kullanıcı sözleşmesi',
  COMMUNITY_GUIDELINES: 'Topluluk kuralları',
  PRIVACY_POLICY: 'Gizlilik politikası',
  KVKK_NOTICE: 'KVKK aydınlatma metni',
};

export const LEGAL_ORDER: readonly MetaLegalDocument[] = [
  'TERMS_OF_USE',
  'COMMUNITY_GUIDELINES',
  'PRIVACY_POLICY',
  'KVKK_NOTICE',
];

export function isLegalDocument(value: unknown): value is MetaLegalDocument {
  return typeof value === 'string' && (LEGAL_ORDER as readonly string[]).includes(value);
}

/** Adres alınabildiyse tarayıcıyı açar ve `true` döner; alınamadıysa `false` (hata ekranı). */
export async function openLegalDocument(
  client: QueryClient,
  doc: MetaLegalDocument,
  online: boolean,
): Promise<boolean> {
  if (!online) return false;
  const meta = await getMeta(client).catch(() => null);
  const url = meta?.legal[doc]?.url;
  if (!url) return false;
  await WebBrowser.openBrowserAsync(url).catch(() => undefined);
  return true;
}
