// Şehir listesini GeoNames Türkiye dökümünden üretir (mimari 5.1 "Şehir seçimi"; KOMBIN-HAVA-02).
//
// Kullanım: node scripts/build-cities.mjs <TR.txt yolu>
//   TR.txt: https://download.geonames.org/export/dump/TR.zip içindeki dosya (CC BY 4.0; kaynak
//   gösterimi uygulamanın "Açık kaynak lisansları" ekranında yapılır). Döküm ağdan bu betikle
//   İNDİRİLMEZ; elle indirilip yolu verilir.
//
// Seçilen kayıtlar: il merkezleri (`PPLA`, başkent `PPLC`) ve ilçe merkezleri (`PPLA2`). İlçe merkezinin
// ili, aynı `admin1` kodlu il merkezinin adıdır. Çıktı `src/cities-data.ts`'i baştan yazar ve
// `CITY_LIST_COMPLETE = true` yapar (81 il merkezi bulunamazsa betik hata verir, dosyaya dokunmaz).
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const input = process.argv[2];
if (!input) {
  console.error('Kullanım: node scripts/build-cities.mjs <TR.txt yolu>');
  process.exit(2);
}

const rows = readFileSync(input, 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => line.split('\t'));

const round4 = (value) => Math.round(Number(value) * 10_000) / 10_000;

/** GeoNames sütunları: 0 id, 1 ad, 4 enlem, 5 boylam, 6 sınıf, 7 kod, 8 ülke, 10 admin1. */
const provinces = new Map();
const districts = [];
for (const r of rows) {
  if (r[8] !== 'TR' || r[6] !== 'P') continue;
  const code = r[7];
  const entry = {
    id: Number(r[0]),
    name: r[1],
    admin1: r[10],
    lat: round4(r[4]),
    lon: round4(r[5]),
  };
  if (!Number.isInteger(entry.id) || entry.id <= 0 || entry.id > 2_147_483_647) continue;
  if (code === 'PPLA' || code === 'PPLC') provinces.set(entry.admin1, entry);
  else if (code === 'PPLA2') districts.push(entry);
}

if (provinces.size !== 81) {
  console.error(`Beklenen 81 il merkezi, bulunan ${provinces.size}; dosya yazılmadı.`);
  process.exit(1);
}

const out = [];
for (const p of [...provinces.values()].sort((a, b) => a.name.localeCompare(b.name, 'tr'))) {
  out.push([p.id, p.name, null, p.lat, p.lon]);
}
for (const d of districts.sort((a, b) => a.name.localeCompare(b.name, 'tr'))) {
  const province = provinces.get(d.admin1);
  if (!province || province.id === d.id) continue;
  out.push([d.id, d.name, province.name, d.lat, d.lon]);
}

const body = out.map((row) => `  ${JSON.stringify(row)},`).join('\n');
const file = `// ÜRETİLEN DOSYA: node scripts/build-cities.mjs <TR.txt>. Elle düzenlenmez.
// Kaynak: GeoNames (CC BY 4.0), ${new Date().toISOString().slice(0, 10)}. ${provinces.size} il, ${out.length - provinces.size} ilçe merkezi.

/** \`false\`: liste tam değil (81 il + ilçe merkezleri yok); \`cli check\` uyarı verir. */
export const CITY_LIST_COMPLETE = true;

/** \`[geonamesId, ad, il (ilçe merkezinde) | null, enlem, boylam]\` */
export const CITY_ROWS: readonly (readonly [number, string, string | null, number, number])[] = [
${body}
];
`;
writeFileSync(resolve(import.meta.dirname, '../src/cities-data.ts'), file);
console.log(`${out.length} şehir yazıldı.`);
