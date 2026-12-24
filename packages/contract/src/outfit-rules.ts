// Kural tabanlı öneri motorunun sabitleri (sözleşme 11.0; mimari 5.3: "Renk uyumu tablosu ve puan
// ağırlıkları packages/contract'ta sabit olarak durur; değerleri is-analisti ile birlikte netleştirilir").
// K6 değerleri geliştirici önerisidir (Maki onayına sunulacak); değişirse uygulama güncellemesi
// gerekmez, yalnız sunucu yeniden yayınlanır (istemci bu sabitleri öneri için kullanmaz).
import type { ItemColor, Season } from './enums.ts';
import { seasonFromTempMax, type Conditions } from './types.ts';

/** Dış giyim eşiği: günün en yüksek sıcaklığı bunun altındaysa veya yağış varsa (KOMBIN-ONERI-01). */
export const OUTERWEAR_BELOW_TEMP_MAX_C = 15;

/** Aynı yanıtta en çok gösterilen kombin (requirements "İlk sürümde 2 veya 3 öneri"). */
export const SUGGESTION_MAX_OUTFITS = 3;

/** "Beğenmedim" kilidi: 30 × 24 saat (KOMBIN-GERIBILDIRIM-01). */
export const DISLIKE_LOCK_MS = 30 * 24 * 60 * 60 * 1000;

/** Günün mevsimi: hava özetinden `tempMaxC` ile, elle seçimde seçilen mevsim. */
export function seasonOfConditions(conditions: Conditions): Season {
  return conditions.type === 'WEATHER' ? seasonFromTempMax(conditions.tempMaxC) : conditions.season;
}

/**
 * Dış giyim gereği. Hava özetinde `tempMaxC < 15` veya yağış; elle mevsim seçiminde (hava alınamadı)
 * yalnız Kış (rev. 1.10: sözleşme 11.0'da elle seçim için kural yoktu).
 */
export function needsOuterwear(conditions: Conditions): boolean {
  return conditions.type === 'WEATHER'
    ? conditions.tempMaxC < OUTERWEAR_BELOW_TEMP_MAX_C || conditions.precipitation
    : conditions.season === 'WINTER';
}

/** Nötr renkler: her renkle uyumlu sayılır. */
export const NEUTRAL_COLORS: ReadonlySet<ItemColor> = new Set([
  'BLACK',
  'WHITE',
  'GRAY',
  'NAVY',
  'BEIGE',
  'BROWN',
]);

const pairKey = (a: ItemColor, b: ItemColor) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Nötr olmayan renk çiftleri için özel değerler (yoksa `COLOR_SCORES.otherPair`). */
const PAIR_OVERRIDES: ReadonlyMap<string, number> = new Map([
  // Uyumlu
  [pairKey('BLUE', 'YELLOW'), 0.6],
  [pairKey('BLUE', 'ORANGE'), 0.55],
  [pairKey('BLUE', 'PINK'), 0.55],
  [pairKey('GREEN', 'YELLOW'), 0.5],
  [pairKey('PURPLE', 'PINK'), 0.5],
  // Çatışan
  [pairKey('RED', 'PINK'), 0.15],
  [pairKey('RED', 'ORANGE'), 0.15],
  [pairKey('RED', 'GREEN'), 0.15],
  [pairKey('RED', 'PURPLE'), 0.2],
  [pairKey('ORANGE', 'PINK'), 0.15],
  [pairKey('ORANGE', 'PURPLE'), 0.2],
  [pairKey('GREEN', 'PINK'), 0.25],
  [pairKey('YELLOW', 'PURPLE'), 0.25],
]);

/** Renk uyumu puanları (0..1). */
export const COLOR_SCORES = {
  neutralWithNeutral: 0.9,
  neutralWithColor: 0.8,
  neutralWithPattern: 0.8,
  sameColor: 0.55,
  patternWithPattern: 0.1,
  patternWithColor: 0.3,
  otherPair: 0.4,
} as const;

/** İki rengin uyum puanı (0..1, simetrik). */
export function colorHarmony(a: ItemColor, b: ItemColor): number {
  const na = NEUTRAL_COLORS.has(a);
  const nb = NEUTRAL_COLORS.has(b);
  if (na && nb) return COLOR_SCORES.neutralWithNeutral;
  if (a === 'PATTERNED' || b === 'PATTERNED') {
    if (a === b) return COLOR_SCORES.patternWithPattern;
    return na || nb ? COLOR_SCORES.neutralWithPattern : COLOR_SCORES.patternWithColor;
  }
  if (na || nb) return COLOR_SCORES.neutralWithColor;
  if (a === b) return COLOR_SCORES.sameColor;
  return PAIR_OVERRIDES.get(pairKey(a, b)) ?? COLOR_SCORES.otherPair;
}

/** İki parçanın uyumu: renk çiftlerinin en iyisi (parçada 1-2 renk). Renksizse 0,5. */
export function itemHarmony(a: readonly ItemColor[], b: readonly ItemColor[]): number {
  let best = -1;
  for (const ca of a) for (const cb of b) best = Math.max(best, colorHarmony(ca, cb));
  return best < 0 ? 0.5 : best;
}

/**
 * Puan ağırlıkları. Kombin puanı = renk uyumu (ana parçalar arası; ayakkabı/dış giyim/aksesuar ayrı
 * seçilir) + "Beğendim" önceliği + tohumlu küçük rastgelelik (aynı gün aynı girdide sabit; 11.0).
 */
export const SCORE_WEIGHTS = {
  color: 1,
  /** Ana parça kümesi, dünden önce "Beğendim" denmiş bir kombinin ana parça kümesiyle aynı. */
  likedOutfit: 0.6,
  /** Ana parçalardan en az ikisi, dünden önce "Beğendim" denmiş bir kombinde birlikte. */
  likedTogether: 0.3,
  /** Tohumlu rastgelelik (0..1 ile çarpılır): eşit puanlılar arasında günlük çeşitlilik. */
  jitter: 0.25,
} as const;
