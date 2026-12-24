// Otomatik renk önerisi (mimari 6.3, karar 12): fotoğrafın ortadaki %50'lik bölgesi 64 × 64'e
// küçültülür, pikseller Lab uzayında k-means (k = 4) ile kümelenir; en büyük kümenin rengi sabit
// listedeki en yakın renge eşlenir. En büyük küme %35'ten küçükse veya en yakın renk eşikten uzaksa
// öneri boştur. "Desenli" önerilmez. Eşikler test fotoğraflarıyla ayarlanacaktır (ölçülecek).
import type { ItemColor } from '@kombin/contract';

export const COLOR_SUGGESTION = {
  sampleSide: 64,
  clusters: 4,
  iterations: 12,
  /** En büyük kümenin en küçük payı. */
  minClusterShare: 0.35,
  /** En yakın liste rengine en büyük uzaklık (CIE76 ΔE). */
  maxDistance: 32,
} as const;

/** Liste renklerinin temsilî sRGB değerleri (PATTERNED yok). */
const PALETTE: ReadonlyArray<readonly [ItemColor, number, number, number]> = [
  ['BLACK', 25, 25, 28],
  ['WHITE', 240, 240, 236],
  ['GRAY', 128, 128, 128],
  ['NAVY', 30, 40, 85],
  ['BLUE', 45, 95, 200],
  ['RED', 200, 30, 40],
  ['GREEN', 45, 135, 65],
  ['YELLOW', 240, 205, 45],
  ['BROWN', 110, 70, 40],
  ['BEIGE', 215, 195, 160],
  ['PINK', 240, 155, 185],
  ['PURPLE', 120, 55, 150],
  ['ORANGE', 240, 130, 35],
];

type Lab = [number, number, number];

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function rgbToLab(r: number, g: number, b: number): Lab {
  const R = srgbToLinear(r);
  const G = srgbToLinear(g);
  const B = srgbToLinear(b);
  // D65
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function distance(a: Lab, b: Lab): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

const PALETTE_LAB = PALETTE.map(([name, r, g, b]) => ({ name, lab: rgbToLab(r, g, b) }));

/**
 * RGB(A) ham pikseller (64 × 64 örnek) → öneri. `channels` 3 veya 4; alfa yok sayılır.
 * Belirlenimci: başlangıç merkezleri parlaklık sırasının çeyreklerinden seçilir.
 */
export function suggestColor(pixels: Uint8Array, channels: number): ItemColor | null {
  const count = Math.floor(pixels.length / channels);
  if (count === 0) return null;
  const labs: Lab[] = new Array<Lab>(count);
  for (let i = 0; i < count; i++) {
    const o = i * channels;
    labs[i] = rgbToLab(pixels[o]!, pixels[o + 1]!, pixels[o + 2]!);
  }
  const k = Math.min(COLOR_SUGGESTION.clusters, count);
  const sorted = [...labs].sort((a, b) => a[0] - b[0]);
  const centers: Lab[] = Array.from({ length: k }, (_, j) => {
    const p = sorted[Math.min(count - 1, Math.floor(((j + 0.5) * count) / k))]!;
    return [p[0], p[1], p[2]];
  });
  const assignment = new Int32Array(count);
  for (let iter = 0; iter < COLOR_SUGGESTION.iterations; iter++) {
    let changed = false;
    for (let i = 0; i < count; i++) {
      let best = 0;
      let bestDist = Infinity;
      for (let j = 0; j < k; j++) {
        const d = distance(labs[i]!, centers[j]!);
        if (d < bestDist) {
          bestDist = d;
          best = j;
        }
      }
      if (assignment[i] !== best) {
        assignment[i] = best;
        changed = true;
      }
    }
    const sums = Array.from({ length: k }, () => [0, 0, 0, 0]);
    for (let i = 0; i < count; i++) {
      const s = sums[assignment[i]!]!;
      const l = labs[i]!;
      s[0]! += l[0];
      s[1]! += l[1];
      s[2]! += l[2];
      s[3]! += 1;
    }
    for (let j = 0; j < k; j++) {
      const s = sums[j]!;
      if (s[3]! > 0) centers[j] = [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!];
    }
    if (!changed && iter > 0) break;
  }
  const sizes = new Array<number>(k).fill(0);
  for (let i = 0; i < count; i++) sizes[assignment[i]!]! += 1;
  let largest = 0;
  for (let j = 1; j < k; j++) if (sizes[j]! > sizes[largest]!) largest = j;
  if (sizes[largest]! / count < COLOR_SUGGESTION.minClusterShare) return null;
  const center = centers[largest]!;
  let bestColor: ItemColor | null = null;
  let bestDist = Infinity;
  for (const { name, lab } of PALETTE_LAB) {
    const d = distance(center, lab);
    if (d < bestDist) {
      bestDist = d;
      bestColor = name;
    }
  }
  return bestDist <= COLOR_SUGGESTION.maxDistance ? bestColor : null;
}
