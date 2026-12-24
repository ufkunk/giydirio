// Gardırop saf kuralları: görünüm seçimi (M3a: yalnız READY + kesik görüntü), renk seçimi kuralı,
// etiketleme sırası, toplu etiket, kuyruk şeridi ve açılış saati metni.
import type { ItemColor } from '@kombin/contract';
import { bulkChanges, lastSeasonCount } from '../src/wardrobe/BulkTagSheet';
import { displayedMedia, isCleaning, toggleColor, viewChoice } from '../src/wardrobe/itemState';
import {
  EMPTY_SESSION,
  afterSave,
  afterSkip,
  currentId,
  isFinished,
  mergeIncoming,
  restartSkipped,
} from '../src/wardrobe/taggingSession';
import { missingReason, possessiveSuffix, UPLOAD_TEXTS } from '../src/wardrobe/texts';
import { reopenText, stripState } from '../src/upload/selectors';
import { EMPTY_QUEUE } from '../src/upload/types';
import { makeItem, media } from './wardrobeFixtures';

describe('görünüm seçimi (G-08, KOMBIN-GARDIROP-05)', () => {
  const cutout = media(9);
  it('yalnız hazır parça + kesik görüntü varken', () => {
    expect(
      viewChoice(makeItem(1, { cleanupStatus: 'DONE', cutout, activeView: 'CUTOUT' })),
    ).toEqual({
      action: 'ORIGINAL',
    });
    expect(
      viewChoice(makeItem(1, { cleanupStatus: 'DONE', cutout, preferredView: 'ORIGINAL' })),
    ).toMatchObject({ action: 'CUTOUT', enabled: true });
    expect(viewChoice(makeItem(1, { cleanupStatus: 'PENDING', cutout: null }))).toBeNull();
    expect(viewChoice(makeItem(1, { cleanupStatus: 'FAILED' }))).toBeNull();
    expect(viewChoice(makeItem(1, { status: 'PROCESSING', cutout }))).toBeNull();
  });

  it('kullanılan görünüm ve temizleniyor göstergesi API alanlarından', () => {
    const done = makeItem(1, { cleanupStatus: 'DONE', cutout, activeView: 'CUTOUT' });
    expect(displayedMedia(done)?.cutout).toBe(true);
    expect(displayedMedia(makeItem(1, { activeView: 'ORIGINAL' }))?.cutout).toBe(false);
    expect(displayedMedia(makeItem(1, { status: 'PROCESSING' }))).toBeNull();
    expect(isCleaning(makeItem(1, { cleanupStatus: 'PENDING' }))).toBe(true);
    expect(isCleaning(makeItem(1, { status: 'PROCESSING', cleanupStatus: 'PENDING' }))).toBe(false);
  });
});

describe('renk seçimi kuralı (Ö-1)', () => {
  it('ilk dokunuş öneriyi değiştirir, sonraki ikinci rengi ekler, üçüncüde uyarı', () => {
    let state: { colors: ItemColor[]; touched: boolean; suggested: ItemColor | null } = {
      colors: ['RED'],
      touched: false,
      suggested: 'RED',
    };
    const first = toggleColor(state, 'NAVY');
    expect(first.colors).toEqual(['NAVY']);
    state = { ...state, colors: first.colors, touched: true };
    const second = toggleColor(state, 'WHITE');
    expect(second.colors).toEqual(['NAVY', 'WHITE']);
    const third = toggleColor({ ...state, colors: second.colors }, 'RED');
    expect(third.tooMany).toBe(true);
    expect(third.colors).toEqual(['NAVY', 'WHITE']);
  });

  it('eksik alan nedeni', () => {
    expect(missingReason({ category: true, color: false, season: true })).toBe(
      'Kaydetmek için kategori ve mevsim seç.',
    );
    expect(missingReason({ category: true, color: true, season: true })).toBe(
      'Kaydetmek için kategori, renk ve mevsim seç.',
    );
    expect(missingReason({ category: false, color: false, season: false })).toBeNull();
  });
});

describe('etiketleme sırası', () => {
  it('yeni gelenler sona eklenir; atlananlarla yeni tur', () => {
    let session = mergeIncoming(EMPTY_SESSION, ['a', 'b']);
    session = afterSkip(session);
    session = afterSave(session);
    expect(isFinished(session)).toBe(true);
    session = mergeIncoming(session, ['a', 'c']);
    expect(currentId(session)).toBe('c');
    session = afterSave(session);
    expect(session.tagged).toBe(2);
    session = restartSkipped(session);
    expect(session.order).toEqual(['a']);
    expect(currentId(session)).toBe('a');
  });
});

describe('toplu etiket (G-07)', () => {
  it('seçilmeyen alan gönderilmez; hiçbir alan yoksa null', () => {
    const empty = {
      seasonMode: 'ADD' as const,
      seasons: [],
      activityMode: 'ADD' as const,
      activities: [],
      category: null,
      colors: [],
    };
    expect(bulkChanges(empty)).toBeNull();
    expect(bulkChanges({ ...empty, seasons: ['WINTER'] })).toEqual({
      seasons: { mode: 'ADD', values: ['WINTER'] },
    });
  });

  it('"Çıkar"da tek mevsimi giden parça sayısı', () => {
    const items = [
      makeItem(1, { seasons: ['WINTER'] }),
      makeItem(2, { seasons: ['WINTER', 'SUMMER'] }),
    ];
    expect(
      lastSeasonCount(items, {
        seasonMode: 'REMOVE',
        seasons: ['WINTER'],
        activityMode: 'ADD',
        activities: [],
        category: null,
        colors: [],
      }),
    ).toBe(1);
  });
});

describe('metinler ve şerit', () => {
  it("Türkçe iyelik eki: 12'si, 47'si, 3'ü, 10'u, 40'ı", () => {
    expect([12, 47, 3, 10, 40, 100].map((n) => `${n}'${possessiveSuffix(n)}`)).toEqual([
      "12'si",
      "47'si",
      "3'ü",
      "10'u",
      "40'ı",
      "100'ü",
    ]);
    expect(UPLOAD_TEXTS.willUpload(47, 50)).toBe("50 fotoğraftan 47'si yüklenecek");
  });

  it('açılış saati: aynı gün "saat", ertesi gün "yarın saat"', () => {
    const now = new Date(2026, 11, 16, 1, 0).getTime();
    expect(reopenText(new Date(2026, 11, 16, 3, 0).getTime(), now)).toBe(
      'Tekrar deneme saat 03:00 olunca açılır.',
    );
    expect(reopenText(new Date(2026, 11, 17, 3, 0).getTime(), now)).toBe(
      'Tekrar deneme yarın saat 03:00 olunca açılır.',
    );
  });

  it('şerit: sürerken ilerleme, bitip yüklenemeyen varsa görülene kadar', () => {
    expect(stripState(EMPTY_QUEUE).kind).toBe('hidden');
    const base = {
      id: 'x',
      batchId: 'x',
      fileName: 'a.jpg',
      fileUri: null,
      sourceHash: '0',
      serverItemId: null,
      failure: null,
      waitReason: null,
      duplicateChecked: true,
      createdAt: 0,
    };
    expect(
      stripState({
        ...EMPTY_QUEUE,
        entries: [{ ...base, state: 'queued' }],
        progress: { total: 3, uploaded: 1 },
      }),
    ).toEqual({ kind: 'running', uploaded: 1, total: 3 });
    const done = {
      ...EMPTY_QUEUE,
      entries: [{ ...base, state: 'failed' as const, failure: 'retry' as const }],
      progress: { total: 30, uploaded: 28 },
      unseenFailures: true,
    };
    expect(stripState(done)).toEqual({ kind: 'done', uploaded: 28, total: 30, failed: 1 });
    expect(stripState({ ...done, unseenFailures: false }).kind).toBe('hidden');
  });
});
