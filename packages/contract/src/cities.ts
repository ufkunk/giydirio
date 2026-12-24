// Şehir listesi (KOMBIN-HAVA-02; sözleşme 10.1, 6.5; mimari 5.1 "Şehir seçimi"). Uygulamayla ve sunucuyla
// gelen sabit liste: kimlik = GeoNames kimliği (CC BY 4.0). Arama telefonda yapılır; sunucuya yalnız
// kimlik gider, sunucu kimliği bu listeden koordinata çevirir (dış servise şehir adı gitmez).
//
// DURUM (K6): Liste TAM DEĞİL. 81 il ve ilçe merkezinin tam listesi GeoNames `TR.txt` dökümünden
// `scripts/build-cities.mjs` ile `cities-data.ts`'e üretilir (dökümün indirilmesi ve lisans/kaynak
// gösterimi doğrulanacak; mimari 5.1). O zamana kadar `cities-data.ts` yalnız birkaç il merkezi içerir ve
// `CITY_LIST_COMPLETE` `false`tur; sunucunun `cli check` komutu bunu uyarı olarak yazar.
import { z } from 'zod';
import { CITY_LIST_COMPLETE, CITY_ROWS } from './cities-data.ts';

export { CITY_LIST_COMPLETE };

export type CityKind = 'PROVINCE' | 'DISTRICT';

export interface City {
  /** GeoNames kimliği (pozitif tam sayı, 32 bit). */
  id: number;
  /** Ekranda gösterilen ad (Türkçe, ör. "İstanbul"). */
  name: string;
  /** İlçe merkezinde bağlı olduğu ilin adı; il merkezinde `null`. */
  province: string | null;
  kind: CityKind;
  /** Merkez koordinatı (en çok 4 ondalık; sunucu hava isteğinde `coarsenLocation` uygular). */
  lat: number;
  lon: number;
}

/** `user_preferences.city_id` `INTEGER` kolonudur; üst sınır bu (K1 K-6). */
export const CITY_ID_MAX = 2_147_483_647;

/**
 * İstekteki `cityId` (6.5, 10.1): pozitif 32 bit tam sayı; aşan değer `400 VALIDATION_ERROR` (veritabanına
 * gitmeden). Listede olup olmadığını sunucu denetler (`422 UNKNOWN_CITY`).
 */
export const cityIdSchema = z.number().int().positive().max(CITY_ID_MAX);

export const CITIES: readonly City[] = CITY_ROWS.map(([id, name, province, lat, lon]) => ({
  id,
  name,
  province,
  kind: province === null ? 'PROVINCE' : 'DISTRICT',
  lat,
  lon,
}));

const BY_ID: ReadonlyMap<number, City> = new Map(CITIES.map((city) => [city.id, city]));

/** Listede yoksa `undefined` (sunucu `422 UNKNOWN_CITY`). */
export function findCity(id: number): City | undefined {
  return BY_ID.get(id);
}
