// MET Norway sembol kodlarının Türkçe kısa metni (mimari 5.1: "Durum metni servisin sembol kodundan
// Türkçe sabit tabloyla üretilir"). Kod listesi MET'in belgelediği sembollerdir (doğrulanacak; MET'in
// kendi yazım hataları `lightssleetshowersandthunder`, `lightssnowshowersandthunder` dahil). Gün/gece
// ekleri (`_day`, `_night`, `_polartwilight`) metni değiştirmez. Bilinmeyen kod → genel metin.

const TEXTS: Readonly<Record<string, string>> = {
  clearsky: 'Açık',
  fair: 'Az bulutlu',
  partlycloudy: 'Parçalı bulutlu',
  cloudy: 'Bulutlu',
  fog: 'Sisli',
  lightrain: 'Hafif yağmurlu',
  rain: 'Yağmurlu',
  heavyrain: 'Şiddetli yağmurlu',
  lightrainshowers: 'Hafif sağanak',
  rainshowers: 'Sağanak',
  heavyrainshowers: 'Şiddetli sağanak',
  lightrainandthunder: 'Hafif yağmurlu, gök gürültülü',
  rainandthunder: 'Yağmurlu, gök gürültülü',
  heavyrainandthunder: 'Şiddetli yağmurlu, gök gürültülü',
  lightrainshowersandthunder: 'Hafif sağanak, gök gürültülü',
  rainshowersandthunder: 'Sağanak, gök gürültülü',
  heavyrainshowersandthunder: 'Şiddetli sağanak, gök gürültülü',
  lightsleet: 'Hafif karla karışık yağmur',
  sleet: 'Karla karışık yağmur',
  heavysleet: 'Yoğun karla karışık yağmur',
  lightsleetshowers: 'Hafif karla karışık sağanak',
  sleetshowers: 'Karla karışık sağanak',
  heavysleetshowers: 'Yoğun karla karışık sağanak',
  lightsleetandthunder: 'Hafif karla karışık yağmur, gök gürültülü',
  sleetandthunder: 'Karla karışık yağmur, gök gürültülü',
  heavysleetandthunder: 'Yoğun karla karışık yağmur, gök gürültülü',
  lightssleetshowersandthunder: 'Hafif karla karışık sağanak, gök gürültülü',
  sleetshowersandthunder: 'Karla karışık sağanak, gök gürültülü',
  heavysleetshowersandthunder: 'Yoğun karla karışık sağanak, gök gürültülü',
  lightsnow: 'Hafif karlı',
  snow: 'Karlı',
  heavysnow: 'Yoğun karlı',
  lightsnowshowers: 'Hafif kar sağanağı',
  snowshowers: 'Kar sağanağı',
  heavysnowshowers: 'Yoğun kar sağanağı',
  lightsnowandthunder: 'Hafif karlı, gök gürültülü',
  snowandthunder: 'Karlı, gök gürültülü',
  heavysnowandthunder: 'Yoğun karlı, gök gürültülü',
  lightssnowshowersandthunder: 'Hafif kar sağanağı, gök gürültülü',
  snowshowersandthunder: 'Kar sağanağı, gök gürültülü',
  heavysnowshowersandthunder: 'Yoğun kar sağanağı, gök gürültülü',
};

export const UNKNOWN_CONDITION_TEXT = 'Hava durumu';

/** `partlycloudy_day` → `partlycloudy`. */
export function baseSymbol(symbol: string): string {
  return symbol.replace(/_(day|night|polartwilight)$/, '');
}

export function conditionText(symbol: string | null): string {
  if (symbol === null) return UNKNOWN_CONDITION_TEXT;
  // Yalnız kendi anahtarları (K6 inceleme K-4): `constructor`, `toString` gibi kodlar `[a-z_]`
  // desenini geçer; prototipten değer okunmasın.
  const base = baseSymbol(symbol);
  return Object.hasOwn(TEXTS, base) ? TEXTS[base]! : UNKNOWN_CONDITION_TEXT;
}

/** Sembol yağmur/kar/karla karışık yağış bildiriyor mu? */
export function symbolHasPrecipitation(symbol: string | null): boolean {
  return symbol !== null && /rain|sleet|snow/.test(baseSymbol(symbol));
}

export const KNOWN_SYMBOLS: readonly string[] = Object.keys(TEXTS);
