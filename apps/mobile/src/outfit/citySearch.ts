// K-02 şehir araması (sabit liste `@kombin/contract` CITIES, telefonda; sunucuya yalnız kimlik gider).
// Türkçe harf duyarsız: "izmir", "IZMIR", "İzmir" aynı (g4-oneri-2 notu). İlk harflerle eşleşen önce.
import { CITIES, findCity, type City } from '@kombin/contract';

export function foldTurkish(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ı/g, 'i').trim();
}

export function cityLabel(city: City): string {
  return city.province ? `${city.name}, ${city.province}` : city.name;
}

const collator = (a: City, b: City) => foldTurkish(a.name).localeCompare(foldTurkish(b.name));

export function searchCities(query: string, list: readonly City[] = CITIES): City[] {
  const needle = foldTurkish(query);
  const sorted = [...list].sort(collator);
  if (needle === '') return sorted;
  const prefix: City[] = [];
  const inner: City[] = [];
  for (const city of sorted) {
    const name = foldTurkish(city.name);
    if (name.startsWith(needle)) prefix.push(city);
    else if (name.includes(needle) || foldTurkish(cityLabel(city)).includes(needle)) {
      inner.push(city);
    }
  }
  return [...prefix, ...inner];
}

export function cityName(id: number | null | undefined): string | null {
  if (typeof id !== 'number') return null;
  return findCity(id)?.name ?? null;
}
