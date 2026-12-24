// Konumun kabalaştırılması (KOMBIN-HAVA-01 rev. 16.23, karar 56; mimari 5.2; sözleşme 10.1).
// Telefon koordinatı göndermeden önce, sunucu da gelen koordinata yeniden uygular (istemciye
// güvenmez). Her çıktı en az 3 km²'lik bir ızgara hücresidir (Google Play "Yaklaşık konum").
//
// Kural:
// 1. Enlem 0,02°'nin en yakın katına yuvarlanır → φr (−90..90).
// 2. Boylam adımını yuvarlanmış enlem φr belirler: |φr| ≤ 50° → 0,02°; 50° < |φr| ≤ 70° → 0,04°;
//    70° < |φr| ≤ 80° → 0,08°; |φr| > 80° → boylam her zaman 0.
// 3. Boylam bu adımın en yakın katına yuvarlanır; 180 → −180. −0 yazılmaz.
// 4. Çıktılar en çok 2 ondalıklıdır; kural kendi çıktısında değişmez (idempotent).
//
// Tam ortadaki değerler (ör. 0,02° adımda 30,03) sıfırdan uzağa yuvarlanır (30,03 → 30,04;
// −30,03 → −30,04). Ondalık yazımda tam orta olan ama ikili kayan noktada ortanın bir ulp altına
// düşen değerler de orta sayılır (`TIE_EPSILON`), böylece sonuç ondalık yazıma göre belirlenir ve
// telefonda (Hermes) ve sunucuda (V8) aynıdır.

/** Enlem adımı (derece). */
export const COARSE_LAT_STEP_DEG = 0.02;

/** Hücre alanının alt sınırı (km²; Google Play "Yaklaşık konum" eşiği). */
export const COARSE_LOCATION_MIN_CELL_KM2 = 3;

/** Derece başına birim: enlem 0,02° → 50. Hesap tamsayı birimlerde yapılır (kayan nokta kayması yok). */
const LAT_UNITS_PER_DEG = 50;
/** |φr| sınırları, enlem birimi (0,02°) cinsinden: 50° = 2500, 70° = 3500, 80° = 4000. */
const BAND_50 = 50 * LAT_UNITS_PER_DEG;
const BAND_70 = 70 * LAT_UNITS_PER_DEG;
const BAND_80 = 80 * LAT_UNITS_PER_DEG;

/** Ölçeklenmiş değerde "tam orta" toleransı (birim cinsinden; en kaba adımda ≈ 8·10⁻¹¹°). */
const TIE_EPSILON = 1e-9;

/** En yakın tamsayı; tam ortada sıfırdan uzağa. `-0` dönebilir (çağıran düzeltir). */
function roundHalfAwayFromZero(x: number): number {
  const n = Math.floor(Math.abs(x) + 0.5 + TIE_EPSILON);
  return x < 0 ? -n : n;
}

/** `-0` → `0`. */
function noNegativeZero(x: number): number {
  return x === 0 ? 0 : x;
}

/**
 * Boylam için derece başına birim (adımın tersi): 0,02° → 50, 0,04° → 25, 0,08° → 12,5.
 * |φr| > 80° ise `null` (boylam 0).
 */
function lonUnitsPerDeg(latUnits: number): number | null {
  const a = Math.abs(latUnits);
  if (a <= BAND_50) return 50;
  if (a <= BAND_70) return 25;
  if (a <= BAND_80) return 12.5;
  return null;
}

/** Derece başına birimden adıma (derece). */
const LON_STEP_BY_UNITS: Readonly<Record<number, number>> = { 50: 0.02, 25: 0.04, 12.5: 0.08 };

/**
 * Yuvarlanmış enlem φr için boylam adımı (derece): 0,02 / 0,04 / 0,08; |φr| > 80° ise `null`
 * (boylam her zaman 0, enlem halkası tek hücre). `roundedLat` `coarsenLocation` çıktısı olmalıdır.
 */
export function coarseLongitudeStep(roundedLat: number): number | null {
  const units = lonUnitsPerDeg(roundHalfAwayFromZero(roundedLat * LAT_UNITS_PER_DEG));
  if (units === null) return null;
  return LON_STEP_BY_UNITS[units] ?? null;
}

export interface CoarseLocation {
  lat: number;
  lon: number;
}

/**
 * Koordinatı en az 3 km²'lik ızgara hücresine yuvarlar (KOMBIN-HAVA-01). Saf ve idempotenttir:
 * `coarsenLocation(coarsenLocation(p)) = coarsenLocation(p)`.
 *
 * @param lat Enlem, −90..90.
 * @param lon Boylam; −180..180 dışı değerler sarılır.
 * @throws RangeError Değer sonlu değilse veya enlem −90..90 dışındaysa (değer mesaja yazılmaz).
 */
export function coarsenLocation(lat: number, lon: number): CoarseLocation {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90) {
    throw new RangeError('Geçersiz koordinat');
  }
  const latUnits = roundHalfAwayFromZero(lat * LAT_UNITS_PER_DEG);
  const outLat = noNegativeZero(latUnits / LAT_UNITS_PER_DEG);

  const perDeg = lonUnitsPerDeg(latUnits);
  if (perDeg === null) return { lat: outLat, lon: 0 };

  // −180..180 dışını sar (doğrulanmış girdide etkisizdir).
  const wrapped = lon < -180 || lon > 180 ? ((((lon + 180) % 360) + 360) % 360) - 180 : lon;
  let lonUnits = roundHalfAwayFromZero(wrapped * perDeg);
  const half = 180 * perDeg;
  if (lonUnits >= half) lonUnits -= 2 * half; // 180 → −180 (aynı boylam)
  // `lonUnits / perDeg` doğru yuvarlanmış bölmedir: sonuç ondalık değerin en yakın double'ıdır
  // (ör. 15,60), `toFixed(2)` ve `String()` aynı yazımı verir.
  return { lat: outLat, lon: noNegativeZero(lonUnits / perDeg) };
}
