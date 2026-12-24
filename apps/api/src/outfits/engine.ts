// Kural tabanlı öneri motoru (sözleşme 11.0, 11.1; mimari 5.3; requirements KOMBIN-ONERI-01..03,
// KOMBIN-GERIBILDIRIM-01). Saf modül: veritabanı ve saat yok, girdisi aynıysa çıktısı aynıdır.
//
// Akış:
// 1. Uygun parça: etiketli, temiz, mevsime (relaxRules'ta yok sayılır) ve aktiviteye uygun (aktivitesi
//    boş = her aktivite). Ana parça kümeleri: üst × alt ve tek parçalar.
// 2. Ana küme puanı: renk uyumu + "Beğendim" önceliği (yalnız dünden önceki beğeniler) + tohumlu
//    küçük rastgelelik. Tohum: kullanıcı + yerel gün + aktivite + mevsim + dış giyim gereği + relaxRules.
// 3. Her ana kümeye ayakkabı (varsa), dış giyim (gerekiyorsa ve varsa) ve en çok 1 aksesuar eklenir;
//    ayakkabı ve dış giyim için en iyi iki seçenekle en çok 4 varyant; dışlanmayan ilk varyant seçilir.
// 4. Yanıttaki kombinlerin ana kümeleri birbirinden farklıdır (çeşitlilik); en çok 3 kombin.
import {
  ACTIVITY_LABELS_TR,
  SCORE_WEIGHTS,
  SUGGESTION_MAX_OUTFITS,
  itemHarmony,
  type Activity,
  type ItemCategory,
  type ItemColor,
  type OutfitNote,
  type Season,
  type SuggestionAction,
  type SuggestionStatus,
} from '@kombin/contract';
import { outfitKey } from './outfit.ts';

export interface EngineItem {
  id: string;
  category: ItemCategory | null;
  colors: readonly ItemColor[];
  seasons: readonly Season[];
  activities: readonly Activity[];
  isTagged: boolean;
  isDirty: boolean;
}

export interface EngineInput {
  /** Kullanıcının `READY` parçaları (en çok 300). */
  items: readonly EngineItem[];
  activity: Activity;
  season: Season;
  outerwearNeeded: boolean;
  /** Mesajda "Bu hava için" / "Bu mevsim için". */
  conditionsType: 'WEATHER' | 'MANUAL';
  relaxRules: boolean;
  mode: 'INITIAL' | 'MORE';
  ignoreDislikes: boolean;
  /** Tohumun kullanıcıya ve güne bağlı kısmı (`userId|localDate`). */
  seedBase: string;
  /** Son 30 günde "Beğenmedim" denenler (hex anahtar), bugünden önce verilenler. */
  dislikedBeforeToday: ReadonlySet<string>;
  /** Son 30 günde "Beğenmedim" denenler, bugün verilenler. */
  dislikedToday: ReadonlySet<string>;
  /** Bugünden önce "Beğendim" denen kombinlerin parça kimlikleri (aksesuar dahil). */
  likedBeforeToday: readonly (readonly string[])[];
  /** Bugün gösterilen kombinler (hex anahtar). */
  shownToday: ReadonlySet<string>;
  /**
   * `INITIAL` yedek zinciri için (K6 inceleme Ö-1): bugünkü "Beğenmedim"lerin anı (ms). Verilmezse
   * bugünkü bütün "Beğenmedim"ler aynı anda verilmiş sayılır (tek adım).
   */
  dislikedTodayAt?: ReadonlyMap<string, number>;
  /**
   * Bugün ilk gösterilme anı (ms). Bir adımın yedeği yalnız o "Beğenmedim"den önce gösterilmemiş
   * kombinlerden seçilir. Verilmezse `shownToday` her adımda "önce gösterilmiş" sayılır.
   */
  shownTodayAt?: ReadonlyMap<string, number>;
}

export interface EngineOutfit {
  key: string;
  items: EngineItem[];
  notes: OutfitNote[];
}

export interface EngineResult {
  status: SuggestionStatus;
  outfits: EngineOutfit[];
  message: string | null;
  actions: SuggestionAction[];
  canRelax: boolean;
  /** Uygun (aday) parça kimlikleri, sıralı (test kancası, 6.5 (i)). */
  candidateItemIds: string[];
}

export const MESSAGES = {
  single: 'Daha fazla öneri için gardırobuna parça ekle veya kirlileri temiz yap',
  emptyWardrobe: 'Gardırobunda hazır parça yok. Öneri için önce kıyafetlerini yükle.',
  allDisliked: 'Gardırobundaki uygun kombinlerin hepsini son 30 günde beğenmedin.',
  noMore: 'Bugün için gösterilecek yeni kombin kalmadı.',
  tagItems: (n: number) =>
    `${n} parçan etiket bekliyor. Etiketlediğin parçalarla kombin önerebiliriz.`,
} as const;

/** Mesajlardaki aktivite adı ("Davet için etiketli altın yok."). */
const ACTIVITY_PHRASE: Readonly<Record<Activity, string>> = {
  ...ACTIVITY_LABELS_TR,
  CASUAL: 'Günlük kullanım',
  EVENT: 'Davet',
  HOME: 'Ev',
};

const NOUN: Readonly<Partial<Record<ItemCategory, string>>> = {
  TOP: 'üstün',
  BOTTOM: 'altın',
  ONE_PIECE: 'tek parçan',
};

/** FNV-1a 32 bit → 0..1 (tohumlu, kararlı rastgelelik). */
export function seededUnit(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h / 0x1_0000_0000;
}

interface Rules {
  season: Season;
  activity: Activity;
  relax: boolean;
}

const activityOk = (item: EngineItem, activity: Activity) =>
  item.activities.length === 0 || item.activities.includes(activity);

function eligible(item: EngineItem, rules: Rules): boolean {
  return (
    item.isTagged &&
    !item.isDirty &&
    (rules.relax || item.seasons.includes(rules.season)) &&
    activityOk(item, rules.activity)
  );
}

interface MainSet {
  items: EngineItem[];
  /** Sıralı kimlikler (`,`), çeşitlilik ve tohum anahtarı. */
  id: string;
  score: number;
}

interface Pools {
  tops: EngineItem[];
  bottoms: EngineItem[];
  onePieces: EngineItem[];
  shoes: EngineItem[];
  outerwear: EngineItem[];
  accessories: EngineItem[];
}

function pools(items: readonly EngineItem[], rules: Rules): Pools {
  const ok = items.filter((item) => eligible(item, rules));
  const of = (c: ItemCategory) =>
    ok.filter((item) => item.category === c).sort((a, b) => (a.id < b.id ? -1 : 1));
  return {
    tops: of('TOP'),
    bottoms: of('BOTTOM'),
    onePieces: of('ONE_PIECE'),
    shoes: of('SHOES'),
    outerwear: of('OUTERWEAR'),
    accessories: of('ACCESSORY'),
  };
}

const hasMainSet = (p: Pools) =>
  p.onePieces.length > 0 || (p.tops.length > 0 && p.bottoms.length > 0);

class LikeIndex {
  private readonly sets: ReadonlySet<string>[];
  /** Beğenilen kombinlerin ana kümeleri (sıralı kimlikler, `,`); bir kez hesaplanır (K6 inceleme K-2). */
  private readonly mainKeys: ReadonlySet<string>;
  constructor(liked: readonly (readonly string[])[], all: ReadonlyMap<string, EngineItem>) {
    this.sets = liked.map((ids) => new Set(ids));
    this.mainKeys = new Set(
      liked.map((ids) =>
        ids
          .filter((id) => {
            const c = all.get(id)?.category;
            return c === 'TOP' || c === 'BOTTOM' || c === 'ONE_PIECE';
          })
          .sort()
          .join(','),
      ),
    );
  }
  /** Ana kümenin aynısı beğenilmiş mi? `sortedMainIds` küçükten büyüğe sıralı. */
  sameMain(sortedMainIds: readonly string[]): boolean {
    return this.mainKeys.has(sortedMainIds.join(','));
  }
  /** Parçalar beğenilen bir kombinde birlikte mi geçmiş? */
  together(ids: readonly string[]): boolean {
    return this.sets.some((set) => ids.every((id) => set.has(id)));
  }
}

function harmonyWith(item: EngineItem, mains: readonly EngineItem[]): number {
  let sum = 0;
  for (const main of mains) sum += itemHarmony(item.colors, main.colors);
  return mains.length === 0 ? 0.5 : sum / mains.length;
}

export function runEngine(input: EngineInput): EngineResult {
  const rules: Rules = {
    season: input.season,
    activity: input.activity,
    relax: input.relaxRules,
  };
  const p = pools(input.items, rules);
  const candidateItemIds = [
    ...p.tops,
    ...p.bottoms,
    ...p.onePieces,
    ...p.shoes,
    ...p.outerwear,
    ...p.accessories,
  ]
    .map((item) => item.id)
    .sort();
  const base = { outfits: [], candidateItemIds };

  if (input.items.length === 0) {
    return {
      ...base,
      status: 'EMPTY_WARDROBE',
      message: MESSAGES.emptyWardrobe,
      actions: ['UPLOAD_WARDROBE'],
      canRelax: false,
    };
  }
  if (!hasMainSet(p)) return { ...base, ...insufficient(input, p) };

  const seed = [
    input.seedBase,
    input.activity,
    input.season,
    input.outerwearNeeded ? 'O' : '-',
    input.relaxRules ? 'R' : '-',
  ].join('|');
  const all = new Map(input.items.map((item) => [item.id, item]));
  const likes = new LikeIndex(input.likedBeforeToday, all);

  // 2. Ana kümeler ve puanları.
  const mains: MainSet[] = [];
  const addMain = (items: EngineItem[], color: number) => {
    const ids = items.map((item) => item.id).sort();
    const id = ids.join(',');
    let score = SCORE_WEIGHTS.color * color;
    if (likes.sameMain(ids)) score += SCORE_WEIGHTS.likedOutfit;
    else if (likes.together(ids)) score += SCORE_WEIGHTS.likedTogether;
    score += SCORE_WEIGHTS.jitter * seededUnit(`${seed}|${id}`);
    mains.push({ items, id, score });
  };
  for (const top of p.tops) {
    for (const bottom of p.bottoms) addMain([top, bottom], itemHarmony(top.colors, bottom.colors));
  }
  // Tek parça kendi içinde uyumludur; nötr bir üst-alt çiftiyle eşit şansta olsun.
  for (const one of p.onePieces) addMain([one], 0.85);
  mains.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));

  // 3. Varyantlar (ayakkabı, dış giyim, aksesuar).
  const rankFor = (pool: readonly EngineItem[], main: MainSet, tag: string) =>
    pool
      .map((item) => ({
        item,
        score:
          harmonyWith(item, main.items) +
          (likes.together([...main.items.map((m) => m.id), item.id])
            ? SCORE_WEIGHTS.likedTogether
            : 0) +
          SCORE_WEIGHTS.jitter * seededUnit(`${seed}|${tag}|${main.id}|${item.id}`),
      }))
      .sort((a, b) => b.score - a.score || (a.item.id < b.item.id ? -1 : 1))
      .map((r) => r.item);

  const variantCache = new Map<string, EngineOutfit[]>();
  const variants = (main: MainSet): EngineOutfit[] => {
    const cached = variantCache.get(main.id);
    if (cached) return cached;
    const shoes = rankFor(p.shoes, main, 'S').slice(0, 2);
    const outer = input.outerwearNeeded ? rankFor(p.outerwear, main, 'O').slice(0, 2) : [];
    const accessory = rankFor(p.accessories, main, 'A')[0];
    const notes: OutfitNote[] = [];
    if (shoes.length === 0) notes.push('NO_SHOES');
    if (input.outerwearNeeded && outer.length === 0) notes.push('NO_OUTERWEAR');
    const list: EngineOutfit[] = [];
    for (const shoe of shoes.length > 0 ? shoes : [null]) {
      for (const coat of outer.length > 0 ? outer : [null]) {
        const items = [...main.items];
        if (coat) items.push(coat);
        if (shoe) items.push(shoe);
        if (accessory) items.push(accessory);
        const key = outfitKey(items as { id: string; category: ItemCategory }[]).toString('hex');
        list.push({ key, items, notes: [...notes] });
      }
    }
    variantCache.set(main.id, list);
    return list;
  };
  const pick = (main: MainSet, excluded: (key: string) => boolean) =>
    variants(main).find((v) => !excluded(v.key));

  const dislikedNow = (key: string) =>
    !input.ignoreDislikes && (input.dislikedBeforeToday.has(key) || input.dislikedToday.has(key));
  const max = SUGGESTION_MAX_OUTFITS;
  const outfits: EngineOutfit[] = [];

  if (input.mode === 'INITIAL') {
    // Günün temel kümesi: bugünkü "Beğenmedim"ler olmadan (aynı gün yeniden açılınca aynı küme).
    const dislikedEarlier = (key: string) =>
      !input.ignoreDislikes && input.dislikedBeforeToday.has(key);
    const baseSet: { main: MainSet; outfit: EngineOutfit }[] = [];
    for (const main of mains) {
      if (baseSet.length >= max) break;
      const outfit = pick(main, dislikedEarlier);
      if (outfit) baseSet.push({ main, outfit });
    }
    // Yedek zinciri (sözleşme 11.1, rev. 1.10.3; K6 inceleme Ö-1): bugünkü "Beğenmedim"ler zaman
    // sırasıyla birer adımdır. Her adımda o ana kadar beğenilmeyen kartlar çıkar, yerine o
    // "Beğenmedim"den önce gösterilmemiş sıradaki kombin gelir. Önceki adımların yedekleri kümede kalır
    // (ikinci "Beğenmedim" birinci yedeği düşürmez); ekran yeniden açılınca zincir aynı sonucu verir.
    let current = baseSet;
    const usedMains = new Set<string>();
    const removedMains = new Set<string>();
    const refill = (allow: (main: MainSet) => boolean, excluded: (key: string) => boolean) => {
      for (const main of mains) {
        if (current.length >= max) break;
        if (usedMains.has(main.id) || !allow(main)) continue;
        const outfit = pick(main, excluded);
        if (outfit) {
          usedMains.add(main.id);
          current = [...current, { main, outfit }];
        }
      }
    };
    if (!input.ignoreDislikes) {
      const atOf = (key: string): number | undefined =>
        input.dislikedTodayAt
          ? input.dislikedTodayAt.get(key)
          : input.dislikedToday.has(key)
            ? 0
            : undefined;
      const stepTimes = [
        ...new Set([...input.dislikedToday].map(atOf).filter((t): t is number => t !== undefined)),
      ].sort((a, b) => a - b);
      const shownBefore = (key: string, at: number) =>
        input.shownTodayAt
          ? (input.shownTodayAt.get(key) ?? Infinity) < at
          : input.shownToday.has(key);
      for (const at of stepTimes) {
        const dislikedBy = (key: string) => {
          const t = atOf(key);
          return input.dislikedBeforeToday.has(key) || (t !== undefined && t <= at);
        };
        const removed = current.filter((b) => dislikedBy(b.outfit.key));
        if (removed.length === 0) continue;
        current = current.filter((b) => !dislikedBy(b.outfit.key));
        for (const b of removed) removedMains.add(b.main.id);
        usedMains.clear();
        for (const b of current) usedMains.add(b.main.id);
        const excluded = (key: string) => dislikedBy(key) || shownBefore(key, at);
        // Önce başka ana kümeler, yer kalırsa çıkarılan kartın ana kümesinin başka varyantı (ör.
        // başka ayakkabı; çeşitlilik kuralı yanıt içindedir, çıkarılan kart yanıtta yok).
        refill((main) => !removedMains.has(main.id), excluded);
        refill((main) => removedMains.has(main.id), excluded);
      }
    }
    // Güvence: bugün beğenilmeyen hiçbir kart yanıtta kalmaz (zincirin her adımı kendi anına kadarki
    // "Beğenmedim"leri çıkarır; son adımdan sonra hepsi çıkmıştır).
    current = current.filter((b) => !dislikedNow(b.outfit.key));
    // Hiç kart kalmadıysa (bugün hepsi gösterildi) beğenilmeyen kombinler yeniden gösterilir:
    // `INITIAL` ekranı yeniden açmaktır, beğenilmeyen kombin varken boş ekran gösterilmez.
    if (current.length === 0) {
      usedMains.clear();
      refill(() => true, dislikedNow);
    }
    for (const b of current) outfits.push(b.outfit);
  } else {
    for (const main of mains) {
      if (outfits.length >= max) break;
      const outfit = pick(main, (key) => dislikedNow(key) || input.shownToday.has(key));
      if (outfit) outfits.push(outfit);
    }
  }

  // `MORE`'da tek yeni kombin `OK`tur (rev. 1.10.3, K6 inceleme K-1): `SINGLE` "gardırop yalnız 1
  // kombin çıkarabiliyor" demektir (karar 14); "Başka öner"de kalan son yeni kombin bunu göstermez.
  if (outfits.length >= 2 || (input.mode === 'MORE' && outfits.length === 1)) {
    return { ...base, status: 'OK', outfits, message: null, actions: [], canRelax: false };
  }
  if (outfits.length === 1) {
    return {
      ...base,
      status: 'SINGLE',
      outfits,
      message: MESSAGES.single,
      actions: ['ADD_ITEMS', 'SHOW_DIRTY'],
      canRelax: false,
    };
  }
  const anyNotDisliked = mains.some((main) => pick(main, dislikedNow) !== undefined);
  if (input.mode === 'MORE' && anyNotDisliked) {
    return { ...base, status: 'NO_MORE', message: MESSAGES.noMore, actions: [], canRelax: false };
  }
  return {
    ...base,
    status: 'ALL_DISLIKED',
    message: MESSAGES.allDisliked,
    actions: ['ADD_ITEMS', 'SHOW_DISLIKED'],
    canRelax: false,
  };
}

/** `INSUFFICIENT` (11.1 tablo): eksik olanı söyleyen metin ve eylemler. */
function insufficient(
  input: EngineInput,
  p: Pools,
): Pick<EngineResult, 'status' | 'message' | 'actions' | 'canRelax'> {
  const untagged = input.items.filter((item) => !item.isTagged).length;
  const dirty = input.items.some((item) => item.isDirty);
  const actions: SuggestionAction[] = [];
  if (untagged > 0) actions.push('TAG_ITEMS');
  actions.push('ADD_ITEMS');
  if (dirty) actions.push('SHOW_DIRTY');
  const canRelax =
    !input.relaxRules &&
    hasMainSet(pools(input.items, { season: input.season, activity: input.activity, relax: true }));
  const message = untagged > 0 ? MESSAGES.tagItems(untagged) : missingText(input, p);
  return { status: 'INSUFFICIENT', message, actions, canRelax };
}

/** "Bu hava için temiz bir üstün yok. Kirli 3 üstün var." / "Davet için etiketli altın yok." */
function missingText(input: EngineInput, p: Pools): string {
  const missing: ItemCategory = p.tops.length === 0 ? 'TOP' : 'BOTTOM';
  const noun = NOUN[missing]!;
  const where = input.conditionsType === 'WEATHER' ? 'Bu hava için' : 'Bu mevsim için';
  const tagged = input.items.filter((item) => item.category === missing && item.isTagged);
  const forActivity = tagged.filter((item) => activityOk(item, input.activity));
  if (forActivity.length === 0)
    return `${ACTIVITY_PHRASE[input.activity]} için etiketli ${noun} yok.`;
  const forSeason = forActivity.filter(
    (item) => input.relaxRules || item.seasons.includes(input.season),
  );
  if (forSeason.length === 0) return `${where} ${noun} yok.`;
  return `${where} temiz bir ${noun} yok. Kirli ${forSeason.length} ${noun} var.`;
}
