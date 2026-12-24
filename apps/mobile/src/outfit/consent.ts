// K-01 "Konumumu kullan" (sözleşme 6.6; KOMBIN-YASAL-02). Kombin sekmesi (K-03) ve Ayarlar > Hava ve
// konum (Y-04 anahtarı açılınca açılan K-01) aynı işlevi kullanır.
// - Başarı: rıza yazılır (`me.locationConsent` güncellenir), kombin akışındaki rıza bayrakları
//   sıfırlanır, telefonun konum izni ANCAK bundan sonra istenir.
// - `409 LEGAL_VERSION_MISMATCH`: sessiz yineleme yok; `GET /meta` yeniden okunur. Uygulamadaki metin
//   güncelse kişiye yeniden gösterilir (`updated`), değilse (metin bu sürümde yok) şehir yoluna
//   geçilir (`unavailable`).
// - 403: sarı kutu (API metni); diğer API hataları: genel hata + Tekrar dene; bağlantı yok.
import type { QueryClient } from '@tanstack/react-query';
import { ApiError, isApiError } from '../api/errors.ts';
import { META_QUERY_KEY, fetchMeta } from '../api/meta.ts';
import { putLocationConsent } from './api.ts';
import type { ConsentNotice } from './ConsentView.tsx';
import { updateOutfitFlow } from './flow.ts';
import { requestLocationPermission, type LocationPermission } from './location.ts';
import { LOCATION_CONSENT_TEXT_VERSION } from './plan.ts';

export type GrantOutcome =
  | { kind: 'granted'; permission: LocationPermission }
  | { kind: 'notice'; notice: Exclude<ConsentNotice, null> }
  | { kind: 'unavailable' };

export async function grantLocationConsent(client: QueryClient): Promise<GrantOutcome> {
  try {
    await putLocationConsent(client, 'GRANTED', LOCATION_CONSENT_TEXT_VERSION);
  } catch (error) {
    if (isApiError(error, 'LEGAL_VERSION_MISMATCH')) {
      try {
        const fresh = await client.fetchQuery({
          queryKey: META_QUERY_KEY,
          queryFn: ({ signal }) => fetchMeta(signal),
          staleTime: 0,
        });
        if (fresh.locationConsentTextVersion <= LOCATION_CONSENT_TEXT_VERSION) {
          return { kind: 'notice', notice: { kind: 'updated' } };
        }
      } catch {
        // Meta alınamadı: güncel metin gösterilemez → şehir yolu.
      }
      updateOutfitFlow({ consentUnavailable: true });
      return { kind: 'unavailable' };
    }
    if (error instanceof ApiError && error.status === 403) {
      return { kind: 'notice', notice: { kind: 'required', message: error.message } };
    }
    if (error instanceof ApiError) {
      // 500, 429 vb.: kişinin konumla ilgili bir eksiği değil; genel hata + Tekrar dene.
      return { kind: 'notice', notice: { kind: 'error', message: error.message } };
    }
    return { kind: 'notice', notice: { kind: 'network' } };
  }
  updateOutfitFlow({
    forceConsent: false,
    consentDeclined: false,
    consentUnavailable: false,
    locationFailedOn: null,
    cityPickedOn: null,
  });
  const permission = await requestLocationPermission();
  return { kind: 'granted', permission };
}
