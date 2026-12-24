// Kombin sekmesinde havanın nereden alınacağı (KOMBIN-HAVA-01/-02, YASAL-02; g4-oneri-1 notları)
// ve "Kombin öner" öncesi telefondaki gardırop denetimi (KOMBIN-AVATAR-01 adım 4). Saf işlevlerdir;
// ekran (kombin.tsx) sonucu çizer, testler doğrudan denetler.
import type { LocationConsent, WardrobeStatsResponse } from '@kombin/contract';
import type { LocationPermission } from './location.ts';

/**
 * Uygulamada gömülü konum rızası metninin sürümü (K-01'deki üç madde). Rıza kişinin GÖRDÜĞÜ metnin
 * sürümüne verilir (sözleşme 6.6). `GET /meta` daha yüksek bir sürüm söylerse güncel metin bu
 * uygulamada yoktur: rıza ekranı eski metinle gösterilmez, şehir yolu kullanılır (g4-oneri-1
 * "güncel metin alınamazsa K-02"); metin değişikliği uygulama güncellemesiyle gelir.
 */
export const LOCATION_CONSENT_TEXT_VERSION = 2; // 2: "~2 km'ye yuvarlanır" (karar 56)

export interface WeatherPlanInput {
  readonly consent: Pick<LocationConsent, 'status' | 'textVersion'>;
  readonly savedCityId: number | null;
  /** `meta.locationConsentTextVersion`; bilinmiyorsa `null` (gömülü sürüm güncel sayılır). */
  readonly metaConsentVersion: number | null;
  readonly todayCityId: number | null;
  readonly permission: LocationPermission;
  readonly forceConsent: boolean;
  readonly locationFailed: boolean;
  readonly consentUnavailable: boolean;
  readonly consentDeclined: boolean;
}

export type ConsentReason = 'first' | 'updated' | 'required';

export type WeatherPlan =
  | { kind: 'wait' }
  | { kind: 'consent'; reason: ConsentReason }
  | { kind: 'askPermission' }
  | { kind: 'location' }
  | { kind: 'city'; cityId: number; temporary: boolean }
  | { kind: 'pickCity' };

export function planWeather(input: WeatherPlanInput): WeatherPlan {
  if (input.todayCityId !== null) {
    return { kind: 'city', cityId: input.todayCityId, temporary: true };
  }
  const current = input.metaConsentVersion ?? LOCATION_CONSENT_TEXT_VERSION;
  const canShowConsent = current <= LOCATION_CONSENT_TEXT_VERSION && !input.consentUnavailable;
  const { status } = input.consent;
  const granted = status === 'GRANTED';
  const upToDate = (input.consent.textVersion ?? 0) >= current;
  const saved = input.savedCityId;

  if (granted && upToDate && !input.forceConsent && !input.locationFailed) {
    if (input.permission === 'unknown') return { kind: 'wait' };
    if (input.permission === 'granted') return { kind: 'location' };
    if (input.permission === 'undetermined') return { kind: 'askPermission' };
    // Rıza var ama telefonun izni reddedildi: K-01 yeniden sorulmaz, şehir kullanılır.
  }

  let reason: ConsentReason | null = null;
  if (status !== 'WITHDRAWN' && !input.locationFailed) {
    if (input.forceConsent) reason = 'required';
    else if (granted && !upToDate) reason = 'updated';
    else if (status === 'NONE' && saved === null) reason = 'first';
  }
  if (reason !== null && canShowConsent && !(input.consentDeclined && saved !== null)) {
    return { kind: 'consent', reason };
  }
  if (saved !== null) return { kind: 'city', cityId: saved, temporary: false };
  return { kind: 'pickCity' };
}

/** "Kombin öner" öncesi yerel denetim (öneri isteği gitmez, G-10 açılmaz). */
export type WardrobePrecheck =
  | { kind: 'unknown' }
  | { kind: 'empty' }
  | { kind: 'preparing' }
  | { kind: 'allUntagged'; count: number; dirty: boolean }
  | { kind: 'ok' };

/**
 * 8.9 sayaçlarından: `total` = FAILED olmayanlar, hazır = total − processing. `untagged` işlenen
 * parçaları da sayar; bu yüzden "bütün hazır parçalar etiket bekliyor" yalnız kesin bilindiğinde
 * (untagged − processing ≥ hazır) yerelde verilir, aksi hâlde karar sunucunundur (11.1 TAG_ITEMS).
 */
export function precheckWardrobe(stats: WardrobeStatsResponse | undefined): WardrobePrecheck {
  if (!stats) return { kind: 'unknown' };
  const ready = Math.max(0, stats.total - stats.processing);
  if (ready === 0) {
    return stats.total === 0 && stats.failed === 0 ? { kind: 'empty' } : { kind: 'preparing' };
  }
  if (stats.untagged - stats.processing >= ready) {
    return { kind: 'allUntagged', count: ready, dirty: stats.dirty > 0 };
  }
  return { kind: 'ok' };
}
