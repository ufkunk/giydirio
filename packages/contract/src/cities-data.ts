// ÜRETİLEN DOSYA (hedef): `node scripts/build-cities.mjs <TR.txt>` bu dosyayı GeoNames dökümünden
// yeniden yazar. Şu anki içerik K6 geçici tohumudur: yalnız üç il merkezi, kimlik ve koordinatlar
// GeoNames dökümüyle doğrulanmadı (doğrulanacak). Elle genişletilmez; tam liste betikle üretilir.

/** `false`: liste tam değil (81 il + ilçe merkezleri yok); `cli check` uyarı verir. */
export const CITY_LIST_COMPLETE = false;

/** `[geonamesId, ad, il (ilçe merkezinde) | null, enlem, boylam]` */
export const CITY_ROWS: readonly (readonly [number, string, string | null, number, number])[] = [
  [745044, 'İstanbul', null, 41.0138, 28.9497],
  [323786, 'Ankara', null, 39.9199, 32.8543],
  [311046, 'İzmir', null, 38.4127, 27.1384],
];
