// 20 hazır avatarın çizimini (karar 42) Panda'nın tasarım kaynağından uygulamaya aktarır:
//   node apps/mobile/scripts/build-avatar-art.mjs [<avatarlar.mjs yolu>]
// Varsayılan kaynak Tomodachi deposundaki `docs/tasarim/kombin/_kaynak/avatarlar.mjs`'tir (kombin/
// Tomodachi kökünün içindedir). Çıktı `src/avatar/avatarArt.ts`; elle düzenlenmez, kaynak değişince
// yeniden üretilir ve `test/avatar.test.tsx` tutturma tablosunu (akis.md bölüm 7) denetler.
//
// Aktarım kuralları:
// - Katmanlar ayrı tutulur (akis.md 6.19 "Kinji Hakari dört katmanı ayrı çizer"): `base` = saçın arkası
//   + gövde + nötr iç katman, `head` = baş katmanı (saç, sakal, başörtüsü). Giysiler arasına girer.
// - Kontur rengi temadan gelir (`var(--avatar-line)`); uygulamada `currentColor` olur ve SvgXml'in
//   `color` özelliğiyle `avatarLine` belirteci verilir. Yer tutucunun `var(--border-strong)` rengi de.
// - Avatar kimliği ve tarifi kişisel veri sayılmaz ama kimlik hata kaydına yazılmaz (17.1); bu dosya
//   yalnız uygulama paketindeki sabit çizimdir.
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(
  process.argv[2] ?? resolve(here, '../../../../docs/tasarim/kombin/_kaynak/avatarlar.mjs'),
);
const out = resolve(here, '../src/avatar/avatarArt.ts');

const art = await import(pathToFileURL(source).href);

const themed = (svg) =>
  svg
    .replaceAll('var(--avatar-line)', 'currentColor')
    .replaceAll('var(--border-strong)', 'currentColor');

const avatars = art.AVATARLAR.map((a) => {
  const layers = art.katmanlar(a.id);
  const bust = [art.C - 30, Math.round((a.bas.cy - a.bas.ry - 9) * 10) / 10, 60, 60];
  return {
    id: a.id,
    description: a.tarif,
    base: themed(`${layers.arka}${layers.govde}${layers.ic}`),
    head: themed(layers.bas),
    anchors: {
      shoulder: a.cizgi.omuz,
      waist: a.cizgi.bel,
      knee: a.cizgi.diz,
      floor: a.cizgi.taban,
    },
    widths: {
      top: a.genislik.ust,
      outerwear: a.genislik.dis,
      bottom: a.genislik.alt,
      onePiece: a.genislik.tek,
      shoes: a.genislik.ayak,
    },
    bustViewBox: bust,
  };
});

// Yer tutucu: bosSiluet() çıktısındaki çizim (viewBox ve <svg> sarmalayıcısı uygulamada kurulur).
const placeholderSvg = art.bosSiluet({ w: 100 });
const placeholder = themed(placeholderSvg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, ''));

const header = `// OTOMATİK ÜRETİLDİ: scripts/build-avatar-art.mjs (kaynak docs/tasarim/kombin/_kaynak/avatarlar.mjs,
// Panda). Elle düzenleme; kaynak değişince betiği yeniden çalıştır. Çizim kutusu 150 × 300, orta çizgi
// x = ${art.C}, taban y = ${art.TABAN}. Konturlar \`currentColor\` (tema \`avatarLine\`).
// Üretimden sonra: npx prettier --write apps/mobile/src/avatar/avatarArt.ts
`;

const body = `
export interface AvatarArt {
  readonly id: number;
  /** Ekran okuyucu tarifi (akis.md bölüm 7). */
  readonly description: string;
  /** Saçın arkası + gövde + nötr iç katman (SVG iç öğeleri). */
  readonly base: string;
  /** Baş katmanı: saç, sakal, başörtüsü (giysilerin üstünde). */
  readonly head: string;
  /** Tutturma çizgileri (çizim birimi). */
  readonly anchors: {
    readonly shoulder: number;
    readonly waist: number;
    readonly knee: number;
    readonly floor: number;
  };
  /** Bölge genişlikleri (çizim birimi). */
  readonly widths: {
    readonly top: number;
    readonly outerwear: number;
    readonly bottom: number;
    readonly onePiece: number;
    readonly shoes: number;
  };
  /** Ayarlar küçük resmi (baş + omuzlar) görünüm kutusu: [x, y, w, h]. */
  readonly bustViewBox: readonly [number, number, number, number];
}

export const AVATAR_CANVAS = { width: 150, height: 300, center: ${art.C}, floor: ${art.TABAN} } as const;

/** Nötr iç katman rengi (README 6.15; temadan bağımsız). */
export const AVATAR_UNDERLAYER = '${art.IC_KATMAN}';

/** Seçim yokken önizlemenin kesik çizgili yer tutucusu (görünüm kutusu 10 2 130 282). */
export const AVATAR_PLACEHOLDER = ${JSON.stringify(placeholder)};

export const AVATAR_ART: readonly AvatarArt[] = ${JSON.stringify(avatars, null, 2)};
`;

writeFileSync(out, header + body);
console.log(`Yazıldı: ${out} (${avatars.length} avatar)`);
