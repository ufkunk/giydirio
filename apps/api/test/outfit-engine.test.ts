// Öneri motoru birim testleri (sözleşme 11.0, 11.1; mimari 5.3). Saf modül: veritabanı ve saat yok;
// "bugün" girdideki kümelerle (dislikedToday, shownToday, likedBeforeToday) ve tohumla temsil edilir.
import { createHash } from 'node:crypto';
import type { Activity, ItemCategory, ItemColor, Season } from '@kombin/contract';
import { describe, expect, it } from 'vitest';
import {
  MESSAGES,
  runEngine,
  seededUnit,
  type EngineInput,
  type EngineItem,
} from '../src/outfits/engine.ts';
import { isValidComposition, outfitKey } from '../src/outfits/outfit.ts';

let seq = 0;
function item(category: ItemCategory | null, overrides: Partial<EngineItem> = {}): EngineItem {
  seq++;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    category,
    colors: ['BLACK'] as ItemColor[],
    seasons: ['WINTER', 'SPRING_AUTUMN', 'SUMMER'] as Season[],
    activities: [] as Activity[],
    isTagged: category !== null,
    isDirty: false,
    ...overrides,
  };
}

function input(items: EngineItem[], overrides: Partial<EngineInput> = {}): EngineInput {
  return {
    items,
    activity: 'CASUAL',
    season: 'SPRING_AUTUMN',
    outerwearNeeded: false,
    conditionsType: 'WEATHER',
    relaxRules: false,
    mode: 'INITIAL',
    ignoreDislikes: false,
    seedBase: 'kullanici|2026-12-15',
    dislikedBeforeToday: new Set(),
    dislikedToday: new Set(),
    likedBeforeToday: [],
    shownToday: new Set(),
    ...overrides,
  };
}

const mainSet = (o: { items: EngineItem[] }) =>
  o.items
    .filter((i) => i.category === 'TOP' || i.category === 'BOTTOM' || i.category === 'ONE_PIECE')
    .map((i) => i.id)
    .sort()
    .join(',');

/** 3 üst × 2 alt + ayakkabı: 6 farklı ana küme. */
function wardrobe() {
  const tops = [item('TOP'), item('TOP', { colors: ['RED'] }), item('TOP', { colors: ['BLUE'] })];
  const bottoms = [item('BOTTOM', { colors: ['NAVY'] }), item('BOTTOM', { colors: ['BEIGE'] })];
  const shoes = [item('SHOES'), item('SHOES', { colors: ['WHITE'] })];
  return { tops, bottoms, shoes, all: [...tops, ...bottoms, ...shoes] };
}

describe('outfitKey ve geçerli kombin (11.0)', () => {
  it('ana parçalar + ayakkabı + dış giyim kimliklerinin sıralı birleşiminin SHA-256’sı; aksesuar dahil değil', () => {
    const top = item('TOP');
    const bottom = item('BOTTOM');
    const shoe = item('SHOES');
    const acc = item('ACCESSORY');
    const expected = createHash('sha256')
      .update([top.id, bottom.id, shoe.id].sort().join(','))
      .digest('hex');
    const key = (items: EngineItem[]) =>
      outfitKey(items as { id: string; category: ItemCategory }[]).toString('hex');
    expect(key([shoe, bottom, top])).toBe(expected);
    expect(key([top, bottom, shoe, acc])).toBe(expected);
    expect(key([top, bottom])).not.toBe(expected);
  });

  it.each([
    [['TOP', 'BOTTOM'], true],
    [['ONE_PIECE'], true],
    [['TOP', 'BOTTOM', 'SHOES', 'OUTERWEAR', 'ACCESSORY'], true],
    [['ONE_PIECE', 'SHOES', 'ACCESSORY'], true],
    [['TOP'], false],
    [['TOP', 'BOTTOM', 'ONE_PIECE'], false],
    [['TOP', 'TOP', 'BOTTOM'], false],
    [['TOP', 'BOTTOM', 'SHOES', 'SHOES'], false],
    [['ONE_PIECE', 'ACCESSORY', 'ACCESSORY'], false],
    [['TOP', 'BOTTOM', null], false],
    [['SHOES', 'OUTERWEAR'], false],
  ] as [(ItemCategory | null)[], boolean][])('%j → %s', (categories, valid) => {
    expect(isValidComposition(categories)).toBe(valid);
  });
});

describe('öneri motoru: kurallar', () => {
  it('hiç READY parça yoksa EMPTY_WARDROBE ve UPLOAD_WARDROBE', () => {
    const r = runEngine(input([]));
    expect(r).toMatchObject({
      status: 'EMPTY_WARDROBE',
      outfits: [],
      actions: ['UPLOAD_WARDROBE'],
      message: MESSAGES.emptyWardrobe,
      canRelax: false,
    });
  });

  it('OK: 2-3 kombin, ana kümeler birbirinden farklı (çeşitlilik), ayakkabı eklenir', () => {
    const w = wardrobe();
    const r = runEngine(input(w.all));
    expect(r.status).toBe('OK');
    expect(r.outfits).toHaveLength(3);
    expect(new Set(r.outfits.map(mainSet)).size).toBe(3);
    expect(new Set(r.outfits.map((o) => o.key)).size).toBe(3);
    for (const o of r.outfits) {
      expect(isValidComposition(o.items.map((i) => i.category))).toBe(true);
      expect(o.items.some((i) => i.category === 'SHOES')).toBe(true);
      expect(o.notes).toEqual([]);
    }
    expect(r.message).toBeNull();
    expect(r.actions).toEqual([]);
  });

  it('kirli ve etiketsiz parçalar hiç girmez', () => {
    const w = wardrobe();
    const dirtyTop = item('TOP', { isDirty: true });
    const untagged = item(null);
    const r = runEngine(input([...w.all, dirtyTop, untagged]));
    expect(r.candidateItemIds).not.toContain(dirtyTop.id);
    expect(r.candidateItemIds).not.toContain(untagged.id);
    for (const o of r.outfits) {
      expect(o.items.map((i) => i.id)).not.toContain(dirtyTop.id);
    }
  });

  it('mevsim süzgeci; relaxRules mevsimi yok sayar', () => {
    const summerTop = item('TOP', { seasons: ['SUMMER'] });
    const winterBottom = item('BOTTOM', { seasons: ['WINTER'] });
    const strict = runEngine(input([summerTop, winterBottom], { season: 'WINTER' }));
    expect(strict.status).toBe('INSUFFICIENT');
    expect(strict.canRelax).toBe(true);
    expect(strict.message).toBe('Bu hava için üstün yok.');
    const relaxed = runEngine(
      input([summerTop, winterBottom], { season: 'WINTER', relaxRules: true }),
    );
    expect(relaxed.status).toBe('SINGLE');
    expect(relaxed.outfits[0]!.items.map((i) => i.id).sort()).toEqual(
      [summerTop.id, winterBottom.id].sort(),
    );
  });

  it('aktivite süzgeci: boş aktivite listesi her aktiviteye uyar', () => {
    const homeTop = item('TOP', { activities: ['HOME'] });
    const anyTop = item('TOP');
    const bottom = item('BOTTOM');
    const r = runEngine(input([homeTop, anyTop, bottom], { activity: 'EVENT' }));
    expect(r.candidateItemIds).toContain(anyTop.id);
    expect(r.candidateItemIds).not.toContain(homeTop.id);
    const onlyHome = runEngine(input([homeTop, bottom], { activity: 'EVENT' }));
    expect(onlyHome.status).toBe('INSUFFICIENT');
    expect(onlyHome.message).toBe('Davet için etiketli üstün yok.');
    expect(onlyHome.canRelax).toBe(false);
  });

  it('dış giyim: gerekiyorsa eklenir, yoksa NO_OUTERWEAR; gerekmiyorsa eklenmez', () => {
    const w = wardrobe();
    const coat = item('OUTERWEAR');
    const cold = runEngine(input([...w.all, coat], { outerwearNeeded: true }));
    for (const o of cold.outfits) expect(o.items.map((i) => i.id)).toContain(coat.id);
    const warm = runEngine(input([...w.all, coat], { outerwearNeeded: false }));
    for (const o of warm.outfits) expect(o.items.map((i) => i.id)).not.toContain(coat.id);
    const noCoat = runEngine(input(w.all, { outerwearNeeded: true }));
    for (const o of noCoat.outfits) expect(o.notes).toEqual(['NO_OUTERWEAR']);
  });

  it('ayakkabı yoksa NO_SHOES; aksesuar en çok 1 ve anahtara girmez', () => {
    const top = item('TOP');
    const bottom = item('BOTTOM');
    const acc = [item('ACCESSORY'), item('ACCESSORY')];
    const r = runEngine(input([top, bottom, ...acc]));
    expect(r.status).toBe('SINGLE');
    const o = r.outfits[0]!;
    expect(o.notes).toEqual(['NO_SHOES']);
    expect(o.items.filter((i) => i.category === 'ACCESSORY')).toHaveLength(1);
    expect(o.key).toBe(
      outfitKey([top, bottom] as { id: string; category: ItemCategory }[]).toString('hex'),
    );
  });

  it('tek parça (ONE_PIECE) kendi başına ana kümedir', () => {
    const dress = item('ONE_PIECE');
    const top = item('TOP');
    const bottom = item('BOTTOM');
    const r = runEngine(input([dress, top, bottom]));
    expect(r.status).toBe('OK');
    expect(r.outfits.map(mainSet).sort()).toEqual(
      [dress.id, [top.id, bottom.id].sort().join(',')].sort(),
    );
  });

  it('SINGLE: tek ana küme → 1 kombin, ADD_ITEMS + SHOW_DIRTY', () => {
    const r = runEngine(input([item('TOP'), item('BOTTOM'), item('SHOES'), item('SHOES')]));
    expect(r.status).toBe('SINGLE');
    expect(r.outfits).toHaveLength(1);
    expect(r.actions).toEqual(['ADD_ITEMS', 'SHOW_DIRTY']);
    expect(r.message).toBe(MESSAGES.single);
  });
});

describe('öneri motoru: INSUFFICIENT eylemleri (11.1 testleri b-d)', () => {
  it('(b) bütün READY parçalar etiketsiz, kirli yok → TAG_ITEMS, ADD_ITEMS', () => {
    const r = runEngine(input([item(null), item(null), item(null), item(null)]));
    expect(r.status).toBe('INSUFFICIENT');
    expect(r.actions).toEqual(['TAG_ITEMS', 'ADD_ITEMS']);
    expect(r.message).toBe(
      '4 parçan etiket bekliyor. Etiketlediğin parçalarla kombin önerebiliriz.',
    );
  });

  it('(c) etiketsiz bir parça ve kirli üst → TAG_ITEMS, ADD_ITEMS, SHOW_DIRTY', () => {
    const r = runEngine(input([item(null), item('TOP', { isDirty: true }), item('BOTTOM')]));
    expect(r.status).toBe('INSUFFICIENT');
    expect(r.actions).toEqual(['TAG_ITEMS', 'ADD_ITEMS', 'SHOW_DIRTY']);
  });

  it('kirli üstler sayılır: "Bu hava için temiz bir üstün yok. Kirli 2 üstün var."', () => {
    const r = runEngine(
      input([item('TOP', { isDirty: true }), item('TOP', { isDirty: true }), item('BOTTOM')]),
    );
    expect(r.status).toBe('INSUFFICIENT');
    expect(r.actions).toEqual(['ADD_ITEMS', 'SHOW_DIRTY']);
    expect(r.message).toBe('Bu hava için temiz bir üstün yok. Kirli 2 üstün var.');
    const manual = runEngine(
      input([item('TOP', { isDirty: true }), item('BOTTOM')], { conditionsType: 'MANUAL' }),
    );
    expect(manual.message).toBe('Bu mevsim için temiz bir üstün yok. Kirli 1 üstün var.');
  });
});

describe('öneri motoru: geri bildirim ve gün (11.0, 11.1)', () => {
  it('deterministik: aynı girdi aynı sonucu verir; tohum değişince sıra değişebilir', () => {
    const w = wardrobe();
    const a = runEngine(input(w.all));
    const b = runEngine(input([...w.all].reverse()));
    expect(b.outfits.map((o) => o.key)).toEqual(a.outfits.map((o) => o.key));
    const days = new Set<string>();
    for (let d = 1; d <= 20; d++) {
      days.add(
        runEngine(input(w.all, { seedBase: `kullanici|2026-12-${String(d).padStart(2, '0')}` }))
          .outfits.map((o) => o.key)
          .join('|'),
      );
    }
    expect(days.size).toBeGreaterThan(1);
  });

  it('seededUnit 0..1 aralığında ve kararlı', () => {
    expect(seededUnit('a')).toBe(seededUnit('a'));
    for (const t of ['', 'a', 'kombin', 'x'.repeat(100)]) {
      expect(seededUnit(t)).toBeGreaterThanOrEqual(0);
      expect(seededUnit(t)).toBeLessThan(1);
    }
  });

  it('son 30 günde "Beğenmedim" denen kombin önerilmez; ignoreDislikes ile gösterilir', () => {
    const w = wardrobe();
    const first = runEngine(input(w.all));
    const disliked = first.outfits[0]!.key;
    const after = runEngine(input(w.all, { dislikedBeforeToday: new Set([disliked]) }));
    expect(after.outfits.map((o) => o.key)).not.toContain(disliked);
    expect(after.status).toBe('OK');
    const ignored = runEngine(
      input(w.all, { dislikedBeforeToday: new Set([disliked]), ignoreDislikes: true }),
    );
    expect(ignored.outfits.map((o) => o.key)).toEqual(first.outfits.map((o) => o.key));
  });

  it('INITIAL: bugün "Beğenmedim" denen kart çıkar, yerine bugün gösterilmemiş aday gelir; ötekiler yerinde kalır', () => {
    const w = wardrobe();
    const first = runEngine(input(w.all));
    const keys = first.outfits.map((o) => o.key);
    const shown = new Set(keys);
    const again = runEngine(
      input(w.all, { dislikedToday: new Set([keys[1]!]), shownToday: shown }),
    );
    const againKeys = again.outfits.map((o) => o.key);
    expect(again.status).toBe('OK');
    expect(againKeys).toHaveLength(3);
    expect(againKeys).not.toContain(keys[1]);
    expect(againKeys.slice(0, 2)).toEqual([keys[0], keys[2]]);
    expect(shown.has(againKeys[2]!)).toBe(false);
    expect(new Set(again.outfits.map(mainSet)).size).toBe(3);
  });

  it('INITIAL: yedek bir kez gösterildikten sonra ekran yeniden açılınca aynı yedek gelir', () => {
    const w = wardrobe();
    const first = runEngine(input(w.all));
    const keys = first.outfits.map((o) => o.key);
    const beforeDislike = new Set(keys);
    const disliked = new Set([keys[0]!]);
    const dislikedTodayAt = new Map([[keys[0]!, 20]]);
    const second = runEngine(
      input(w.all, {
        dislikedToday: disliked,
        dislikedTodayAt,
        shownToday: beforeDislike,
        shownTodayAt: new Map(keys.map((k) => [k, 10])),
      }),
    );
    const replacement = second.outfits[2]!.key;
    expect(beforeDislike.has(replacement)).toBe(false);
    const third = runEngine(
      input(w.all, {
        dislikedToday: disliked,
        dislikedTodayAt,
        shownToday: new Set([...keys, replacement]),
        shownTodayAt: new Map([...keys.map((k) => [k, 10] as const), [replacement, 30]]),
      }),
    );
    expect(third.outfits.map((o) => o.key)).toEqual(second.outfits.map((o) => o.key));
  });

  it('INITIAL (Ö-1): ikinci "Beğenmedim" birinci yedeği düşürmez; 4 üst + 1 alt → [C, D] OK', () => {
    const tops = [item('TOP'), item('TOP'), item('TOP'), item('TOP')];
    const all = [...tops, item('BOTTOM')];
    const first = runEngine(input(all));
    const [a, b, c] = first.outfits.map((o) => o.key) as [string, string, string];
    expect(first.status).toBe('OK');
    // A "Beğenmedim" (t=20) → [B, C, D]; D t=30'da gösterildi.
    const afterA = runEngine(
      input(all, {
        dislikedToday: new Set([a]),
        dislikedTodayAt: new Map([[a, 20]]),
        shownToday: new Set([a, b, c]),
        shownTodayAt: new Map([a, b, c].map((k) => [k, 10])),
      }),
    );
    const d = afterA.outfits[2]!.key;
    expect(afterA.outfits.map((o) => o.key)).toEqual([b, c, d]);
    // B "Beğenmedim" (t=40) → [C, D], OK (önceki yedek D korunur).
    const shownTodayAt = new Map([...[a, b, c].map((k) => [k, 10] as const), [d, 30]]);
    const afterB = input(all, {
      dislikedToday: new Set([a, b]),
      dislikedTodayAt: new Map([
        [a, 20],
        [b, 40],
      ]),
      shownToday: new Set(shownTodayAt.keys()),
      shownTodayAt,
    });
    const r = runEngine(afterB);
    expect(r.status).toBe('OK');
    expect(r.outfits.map((o) => o.key)).toEqual([c, d]);
    // Ekran yeniden açılınca aynı küme.
    expect(runEngine(afterB).outfits.map((o) => o.key)).toEqual([c, d]);
    // `ignoreDislikes`: zincir işlemez, günün temel kümesi.
    expect(runEngine({ ...afterB, ignoreDislikes: true }).outfits.map((o) => o.key)).toEqual([
      a,
      b,
      c,
    ]);
  });

  it('INITIAL (Ö-1): 5 ana kümede iki ardışık "Beğenmedim"in yedekleri farklı ve ikisi de kalır', () => {
    const tops = [item('TOP'), item('TOP'), item('TOP'), item('TOP'), item('TOP')];
    const all = [...tops, item('BOTTOM')];
    const [a, b, c] = runEngine(input(all)).outfits.map((o) => o.key) as [string, string, string];
    const d = runEngine(
      input(all, {
        dislikedToday: new Set([a]),
        dislikedTodayAt: new Map([[a, 20]]),
        shownToday: new Set([a, b, c]),
        shownTodayAt: new Map([a, b, c].map((k) => [k, 10])),
      }),
    ).outfits[2]!.key;
    const shownTodayAt = new Map([...[a, b, c].map((k) => [k, 10] as const), [d, 30]]);
    const r = runEngine(
      input(all, {
        dislikedToday: new Set([a, b]),
        dislikedTodayAt: new Map([
          [a, 20],
          [b, 40],
        ]),
        shownToday: new Set(shownTodayAt.keys()),
        shownTodayAt,
      }),
    );
    const keys = r.outfits.map((o) => o.key);
    expect(keys.slice(0, 2)).toEqual([c, d]);
    expect(keys).toHaveLength(3);
    expect([a, b, c, d]).not.toContain(keys[2]);
  });

  it('INITIAL: tek ana kümede beğenilmeyen kartın yerine aynı ana kümenin başka ayakkabılı varyantı gelir', () => {
    const top = item('TOP');
    const bottom = item('BOTTOM');
    const shoes = [item('SHOES'), item('SHOES', { colors: ['WHITE'] })];
    const all = [top, bottom, ...shoes];
    const first = runEngine(input(all));
    expect(first.status).toBe('SINGLE');
    const key = first.outfits[0]!.key;
    const again = runEngine(
      input(all, { dislikedToday: new Set([key]), shownToday: new Set([key]) }),
    );
    expect(again.status).toBe('SINGLE');
    expect(again.outfits[0]!.key).not.toBe(key);
    expect(mainSet(again.outfits[0]!)).toBe(mainSet(first.outfits[0]!));
  });

  it('INITIAL aynı gün yeniden çağrılınca aynı küme (gösterilmiş olmaları dışlamaz)', () => {
    const w = wardrobe();
    const first = runEngine(input(w.all));
    const again = runEngine(input(w.all, { shownToday: new Set(first.outfits.map((o) => o.key)) }));
    expect(again.outfits.map((o) => o.key)).toEqual(first.outfits.map((o) => o.key));
  });

  it('MORE: bugün gösterilenler hariç; kalmayınca NO_MORE', () => {
    const w = wardrobe();
    const shown = new Set<string>();
    const seen: string[] = [];
    let r = runEngine(input(w.all, { mode: 'MORE', shownToday: shown }));
    let guard = 0;
    while (r.outfits.length > 0 && guard++ < 20) {
      for (const o of r.outfits) {
        expect(shown.has(o.key)).toBe(false);
        shown.add(o.key);
        seen.push(o.key);
      }
      r = runEngine(input(w.all, { mode: 'MORE', shownToday: shown }));
    }
    expect(r.status).toBe('NO_MORE');
    expect(r.message).toBe(MESSAGES.noMore);
    expect(r.actions).toEqual([]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('MORE (K-1): tek yeni kombin kalınca OK, mesaj ve eylem yok (SINGLE değil)', () => {
    const tops = [item('TOP'), item('TOP'), item('TOP'), item('TOP')];
    const all = [...tops, item('BOTTOM')];
    const first = runEngine(input(all));
    const r = runEngine(
      input(all, { mode: 'MORE', shownToday: new Set(first.outfits.map((o) => o.key)) }),
    );
    expect(r.status).toBe('OK');
    expect(r.outfits).toHaveLength(1);
    expect(r.message).toBeNull();
    expect(r.actions).toEqual([]);
  });

  it('ALL_DISLIKED: uygun kombinlerin hepsi beğenilmedi → ADD_ITEMS, SHOW_DISLIKED', () => {
    const top = item('TOP');
    const bottom = item('BOTTOM');
    const key = outfitKey([top, bottom] as { id: string; category: ItemCategory }[]).toString(
      'hex',
    );
    const r = runEngine(input([top, bottom], { dislikedBeforeToday: new Set([key]) }));
    expect(r.status).toBe('ALL_DISLIKED');
    expect(r.outfits).toEqual([]);
    expect(r.actions).toEqual(['ADD_ITEMS', 'SHOW_DISLIKED']);
    expect(r.message).toBe(MESSAGES.allDisliked);
    const more = runEngine(
      input([top, bottom], { mode: 'MORE', dislikedBeforeToday: new Set([key]) }),
    );
    expect(more.status).toBe('ALL_DISLIKED');
  });

  it('dünden önceki "Beğendim" ana kümeyi öne alır', () => {
    // Puan = renk + 0,25 × tohum. Mavi-pembe/turuncu ≥ 0,55; yeşil-turuncu 0,40-0,65; kırmızı-pembe
    // 0,15-0,40: beğenilmeden ilk 3'e hiç giremez. Beğenince +0,6 → 0,75-1,00 > yeşil-turuncu.
    const red = item('TOP', { colors: ['RED'] });
    const tops = [red, item('TOP', { colors: ['GREEN'] }), item('TOP', { colors: ['BLUE'] })];
    const pink = item('BOTTOM', { colors: ['PINK'] });
    const bottoms = [pink, item('BOTTOM', { colors: ['ORANGE'] })];
    const all = [...tops, ...bottoms];
    const liked = [red.id, pink.id].sort().join(',');
    const before = runEngine(input(all, { likedBeforeToday: [] }));
    expect(before.outfits.map(mainSet)).not.toContain(liked);
    const after = runEngine(input(all, { likedBeforeToday: [[red.id, pink.id]] }));
    expect(after.outfits.map(mainSet)).toContain(liked);
  });

  it('300 parçada hızlı (sunucu tarafı milisaniyeler; KOMBIN-NFR-03)', () => {
    const colors: ItemColor[] = ['BLACK', 'WHITE', 'RED', 'BLUE', 'GREEN', 'PATTERNED', 'NAVY'];
    const cats: ItemCategory[] = [
      'TOP',
      'TOP',
      'BOTTOM',
      'SHOES',
      'OUTERWEAR',
      'ACCESSORY',
      'ONE_PIECE',
    ];
    const items = Array.from({ length: 300 }, (_, i) =>
      item(cats[i % cats.length]!, { colors: [colors[i % colors.length]!] }),
    );
    const start = performance.now();
    const r = runEngine(input(items, { outerwearNeeded: true }));
    const ms = performance.now() - start;
    expect(r.status).toBe('OK');
    expect(ms).toBeLessThan(1500);
  });
});
