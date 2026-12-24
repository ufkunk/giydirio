// Kombin sekmesinin ekranlar arası durumu (K-01/K-02/K-03/G-10/K-04). Yalnız bellektedir: konum
// hiç tutulmaz; bugünlük şehir ve elle seçilen mevsim "yalnız o gün" geçerlidir ve uygulama
// kapanınca unutulur (sözleşme 10.1 "seçimi gün boyunca hatırlamak istemcinin işidir"; kalıcı
// yapılmadı, rapor). Çıkışta ve kullanıcı değişiminde sıfırlanır (registerUserDataCleaner).
import type { Season, SuggestionsResponse } from '@kombin/contract';
import { useSyncExternalStore } from 'react';
import { registerUserDataCleaner } from '../session/userData.ts';
import type { SuggestionInput } from './api.ts';

/** K-03'teki kutular: öneri alınamadı (ağ), sunucu `EMPTY_WARDROBE` dedi. */
export type OutfitNotice = 'network' | 'emptyWardrobe' | null;

export interface OutfitFlowState {
  /** Son "Kombin öner" girdisi (G-10 ve K-04 okur). */
  readonly request: SuggestionInput | null;
  /** Telefonda hesaplanan sonuç (bütün hazır parçalar etiket bekliyor); istek gitmez. */
  readonly localResult: SuggestionsResponse | null;
  readonly notice: OutfitNotice;
  /** Hava kartındaki "Şehir seç" [Z] ile o gün için seçilen şehir (kalıcı değil). */
  readonly todayCity: { readonly cityId: number; readonly localDate: string } | null;
  /** Hava alınamayınca elle seçilen mevsim (yalnız o gün). */
  readonly manualSeason: { readonly season: Season; readonly localDate: string } | null;
  /** Bugün konumla hava alınamadı: kayıtlı şehre geçilir (KOMBIN-HAVA-01 sırası). */
  readonly locationFailedOn: string | null;
  /** Sunucu `403 LOCATION_CONSENT_REQUIRED` dedi: rıza ekranı yeniden gösterilir. */
  readonly forceConsent: boolean;
  /** Güncel rıza metni gösterilemiyor (409 sonrası meta alınamadı / metin uygulamada yok) → şehir. */
  readonly consentUnavailable: boolean;
  /** Kişi bu oturumda "Şehir seçerek devam et" dedi (kayıtlı şehir varken rıza yeniden sorulmaz). */
  readonly consentDeclined: boolean;
  /** Şehir seç ekranı kendiliğinden bir kez açıldı (geri ile dönünce döngüye girmesin). */
  readonly cityPrompted: boolean;
  /** Kişi bugün K-02'de bir şehir seçti: o şehirle de hava alınamazsa hata kartı 2. adımdır. */
  readonly cityPickedOn: string | null;
}

const INITIAL: OutfitFlowState = {
  request: null,
  localResult: null,
  notice: null,
  todayCity: null,
  manualSeason: null,
  locationFailedOn: null,
  forceConsent: false,
  consentUnavailable: false,
  consentDeclined: false,
  cityPrompted: false,
  cityPickedOn: null,
};

let state: OutfitFlowState = INITIAL;
const listeners = new Set<() => void>();

export function getOutfitFlow(): OutfitFlowState {
  return state;
}

export function updateOutfitFlow(changes: Partial<OutfitFlowState>): void {
  state = { ...state, ...changes };
  for (const listener of listeners) listener();
}

export function resetOutfitFlow(): void {
  state = INITIAL;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOutfitFlow(): OutfitFlowState {
  return useSyncExternalStore(subscribe, getOutfitFlow, getOutfitFlow);
}

registerUserDataCleaner(resetOutfitFlow);
