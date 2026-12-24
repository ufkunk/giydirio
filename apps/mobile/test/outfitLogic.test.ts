// M4a saf mantık: avatar çizimleri ve yerleşim, hava kaynağı planı (rıza / izin / şehir sırası),
// telefondaki gardırop denetimi, şehir araması, tarih/sıcaklık biçimi, konum kabalaştırma, kalıcı
// önbelleğe yazılmayan sorgular.
import { AVATAR_IDS, avatarName, type WardrobeStatsResponse } from '@kombin/contract';
import { QueryClient, dehydrate } from '@tanstack/react-query';
import { AVATAR_ART } from '../src/avatar/avatarArt';
import { avatarArt, avatarLabel, placeOnAvatar } from '../src/avatar/avatars';
import { cutoutOf } from '../src/outfit/AvatarScene';
import { foldTurkish, searchCities } from '../src/outfit/citySearch';
import * as Location from 'expo-location';
import { LocationUnavailableError, currentRoundedPosition } from '../src/outfit/location';
import {
  LOCATION_CONSENT_TEXT_VERSION,
  planWeather,
  precheckWardrobe,
  type WeatherPlanInput,
} from '../src/outfit/plan';
import { localUntaggedResult } from '../src/outfit/suggest';
import { formatLocalDate, formatTemp } from '../src/outfit/texts';
import { PERSIST_DEHYDRATE_OPTIONS } from '../src/query/queryClient';

describe('avatarlar (karar 42)', () => {
  it('20 avatar, kimlikler 1..20, adlar contract eşlemesinden', () => {
    expect(AVATAR_ART.map((art) => art.id)).toEqual([...AVATAR_IDS]);
    expect(avatarLabel(3)).toBe('Erkek avatar 3');
    expect(avatarLabel(14)).toBe('Kadın avatar 4');
    for (const art of AVATAR_ART) {
      expect(art.description.startsWith(`${avatarName(art.id)}:`)).toBe(true);
    }
  });

  it('geçersiz kimlikte varsayılan avatara düşülmez', () => {
    expect(avatarArt(null)).toBeNull();
    expect(avatarArt(0)).toBeNull();
    expect(avatarArt(21)).toBeNull();
    expect(avatarArt(1.5)).toBeNull();
  });

  it('Kadın avatar 4 çizgileri akis.md tablosuyla aynı (omuz 77, bel 142, diz 212, taban 277)', () => {
    const art = avatarArt(14);
    expect(art?.anchors).toEqual({ shoulder: 77, waist: 142, knee: 212, floor: 277 });
  });

  it('yerleşim: üst omuza, alt bele, ayakkabı tabana; en-boy korunur, ortalanır', () => {
    const art = avatarArt(14);
    if (!art) throw new Error('avatar yok');
    const top = placeOnAvatar(art, 'top', { width: 200, height: 100 });
    expect(top).toMatchObject({ y: 77, width: art.widths.top, height: art.widths.top / 2 });
    expect(top && top.x + top.width / 2).toBeCloseTo(75);
    expect(placeOnAvatar(art, 'bottom', { width: 100, height: 200 })?.y).toBe(142);
    const shoes = placeOnAvatar(art, 'shoes', { width: 100, height: 50 });
    expect(shoes && shoes.y + shoes.height).toBeCloseTo(277);
    expect(placeOnAvatar(art, 'top', { width: 0, height: 10 })).toBeNull();
  });

  it('kesik görüntüsü olmayan / orijinal seçilen parça avatara giydirilmez', () => {
    const base = {
      itemId: 'x',
      slot: 'TOP' as const,
      photo: null,
      cleanupStatus: 'DONE' as const,
      activeView: 'CUTOUT' as const,
    };
    const cut = { mediaId: 'm', width: 400, height: 500, sizes: ['small' as const] };
    expect(cutoutOf({ ...base, cutout: cut })).toEqual({ width: 400, height: 500 });
    expect(cutoutOf({ ...base, cutout: null })).toBeNull();
    expect(cutoutOf({ ...base, activeView: 'ORIGINAL', cutout: cut })).toBeNull();
    expect(cutoutOf({ ...base, cutout: { ...cut, width: null } })).toBeNull();
  });
});

const BASE: WeatherPlanInput = {
  consent: { status: 'NONE', textVersion: null },
  savedCityId: null,
  metaConsentVersion: LOCATION_CONSENT_TEXT_VERSION,
  todayCityId: null,
  permission: 'undetermined',
  forceConsent: false,
  locationFailed: false,
  consentUnavailable: false,
  consentDeclined: false,
};

describe('hava kaynağı planı (KOMBIN-HAVA-01/-02, YASAL-02)', () => {
  it('rıza yok + kayıtlı şehir yok → K-01', () => {
    expect(planWeather(BASE)).toEqual({ kind: 'consent', reason: 'first' });
  });

  it('rıza yok + kayıtlı şehir var → şehirle hava (K-01 yok)', () => {
    expect(planWeather({ ...BASE, savedCityId: 745044 })).toEqual({
      kind: 'city',
      cityId: 745044,
      temporary: false,
    });
  });

  it('WITHDRAWN → K-01 gösterilmez: kayıtlı şehir, yoksa K-02', () => {
    const withdrawn = { ...BASE, consent: { status: 'WITHDRAWN' as const, textVersion: 1 } };
    expect(planWeather(withdrawn)).toEqual({ kind: 'pickCity' });
    expect(planWeather({ ...withdrawn, savedCityId: 323786 }).kind).toBe('city');
    expect(planWeather({ ...withdrawn, forceConsent: true }).kind).toBe('pickCity');
  });

  it('GRANTED güncel: izne göre konum / izin sor / şehir', () => {
    const granted = {
      ...BASE,
      consent: { status: 'GRANTED' as const, textVersion: LOCATION_CONSENT_TEXT_VERSION },
    };
    expect(planWeather({ ...granted, permission: 'granted' })).toEqual({ kind: 'location' });
    expect(planWeather({ ...granted, permission: 'undetermined' })).toEqual({
      kind: 'askPermission',
    });
    expect(planWeather({ ...granted, permission: 'unknown' })).toEqual({ kind: 'wait' });
    // İzin reddedildi: K-01 yeniden sorulmaz.
    expect(planWeather({ ...granted, permission: 'denied' })).toEqual({ kind: 'pickCity' });
    expect(planWeather({ ...granted, permission: 'denied', savedCityId: 1 }).kind).toBe('city');
  });

  it('GRANTED ama metin sürümü eski → K-01 "güncellendi"', () => {
    // Sürüm 1 ("~1 km" metni) rızası, sürüm 2 metninde (karar 56) güncel değildir.
    const stale = { ...BASE, consent: { status: 'GRANTED' as const, textVersion: 1 } };
    expect(planWeather({ ...stale, permission: 'granted' })).toEqual({
      kind: 'consent',
      reason: 'updated',
    });
  });

  it('meta daha yeni metin söylüyor (uygulamada yok) → K-01 eski metinle gösterilmez', () => {
    expect(planWeather({ ...BASE, metaConsentVersion: LOCATION_CONSENT_TEXT_VERSION + 1 })).toEqual(
      { kind: 'pickCity' },
    );
    expect(planWeather({ ...BASE, consentUnavailable: true })).toEqual({ kind: 'pickCity' });
  });

  it('403 sonrası (forceConsent) → K-01 "izin vermelisin"', () => {
    const granted = {
      ...BASE,
      consent: { status: 'GRANTED' as const, textVersion: LOCATION_CONSENT_TEXT_VERSION },
    };
    expect(planWeather({ ...granted, permission: 'granted', forceConsent: true })).toEqual({
      kind: 'consent',
      reason: 'required',
    });
  });

  it('konum alınamadı → kayıtlı şehir; bugünlük şehir her şeyden önce', () => {
    const granted = {
      ...BASE,
      consent: { status: 'GRANTED' as const, textVersion: LOCATION_CONSENT_TEXT_VERSION },
      permission: 'granted' as const,
    };
    expect(planWeather({ ...granted, locationFailed: true, savedCityId: 5 }).kind).toBe('city');
    expect(planWeather({ ...granted, todayCityId: 311046 })).toEqual({
      kind: 'city',
      cityId: 311046,
      temporary: true,
    });
  });
});

describe('telefondaki gardırop denetimi (KOMBIN-AVATAR-01 adım 4)', () => {
  const stats: WardrobeStatsResponse = {
    total: 0,
    limit: 300,
    untagged: 0,
    dirty: 0,
    processing: 0,
    failed: 0,
  };
  it('boş / hazırlanıyor / hepsi etiket bekliyor / uygun', () => {
    expect(precheckWardrobe(undefined)).toEqual({ kind: 'unknown' });
    expect(precheckWardrobe(stats)).toEqual({ kind: 'empty' });
    expect(precheckWardrobe({ ...stats, failed: 2 })).toEqual({ kind: 'preparing' });
    expect(precheckWardrobe({ ...stats, total: 3, processing: 3, untagged: 3 })).toEqual({
      kind: 'preparing',
    });
    expect(precheckWardrobe({ ...stats, total: 14, untagged: 14, dirty: 1 })).toEqual({
      kind: 'allUntagged',
      count: 14,
      dirty: true,
    });
    // İşlenen parça `untagged`'a da sayılır: 2 işleniyor + 3 hazırın 1'i etiketli → sunucuya sorulur.
    expect(precheckWardrobe({ ...stats, total: 5, processing: 2, untagged: 4 })).toEqual({
      kind: 'ok',
    });
  });

  it('yerel "etiket bekliyor" sonucu: TAG_ITEMS birincil, mesaj "biz" ağzıyla', () => {
    const result = localUntaggedResult(
      {
        activity: 'CASUAL',
        conditions: { type: 'WEATHER', tempMaxC: 14, precipitation: true },
        timeZone: 'Europe/Istanbul',
        localDate: '2026-12-12',
        ignoreDislikes: false,
        relaxRules: false,
      },
      14,
      false,
    );
    expect(result).toMatchObject({
      status: 'INSUFFICIENT',
      season: 'SPRING_AUTUMN',
      actions: ['TAG_ITEMS', 'ADD_ITEMS'],
      message: '14 parçan etiket bekliyor. Etiketlediğin parçalarla kombin önerebiliriz.',
    });
  });
});

describe('şehir araması (K-02)', () => {
  it('Türkçe harf duyarsız; ilk harfle eşleşen önce', () => {
    expect(foldTurkish('İZMİR')).toBe('izmir');
    expect(foldTurkish('IZMIR')).toBe('izmir');
    expect(searchCities('izmir').map((city) => city.name)).toEqual(['İzmir']);
    expect(searchCities('IZMIR').map((city) => city.name)).toEqual(['İzmir']);
    expect(searchCities('ist').map((city) => city.name)).toEqual(['İstanbul']);
    expect(searchCities('Ankaraa')).toEqual([]);
    expect(searchCities('').length).toBeGreaterThanOrEqual(3);
  });
});

describe('biçim ve gizlilik', () => {
  it('tarih "Cumartesi, 12 Aralık", sıcaklık yuvarlanır', () => {
    expect(formatLocalDate('2026-12-12')).toBe('Cumartesi, 12 Aralık');
    expect(formatTemp(13.6)).toBe('14°');
    expect(formatTemp(-0.2)).toBe('0°');
  });

  it('konum ortak `coarsenLocation` ile ~2 km ızgaraya kabalaştırılır (karar 56)', async () => {
    const fix = (latitude: number, longitude: number) =>
      jest
        .mocked(Location.getCurrentPositionAsync)
        .mockResolvedValueOnce({ coords: { latitude, longitude } } as Location.LocationObject);
    fix(41.012345, 28.987654);
    await expect(currentRoundedPosition()).resolves.toEqual({ lat: 41.02, lon: 28.98 });
    // |φr| > 50° → boylam adımı 0,04°; |φr| > 80° → boylam 0.
    fix(60.0, 10.03);
    await expect(currentRoundedPosition()).resolves.toEqual({ lat: 60, lon: 10.04 });
    fix(85.0, 120.5);
    await expect(currentRoundedPosition()).resolves.toEqual({ lat: 85, lon: 0 });
    // Geçersiz koordinat: konum alınamadı sayılır (değer hataya yazılmaz).
    fix(Number.NaN, 0);
    await expect(currentRoundedPosition()).rejects.toBeInstanceOf(LocationUnavailableError);
  });

  it('hava ve öneri sorguları kalıcı önbelleğe yazılmaz', () => {
    const client = new QueryClient();
    client.setQueryData(['outfit', 'weather', '2026-12-12', 'LOCATION'], { tempMaxC: 3 });
    client.setQueryData(['wardrobe', 'stats'], { total: 1 });
    const state = dehydrate(client, PERSIST_DEHYDRATE_OPTIONS);
    expect(state.queries.map((query) => query.queryKey[0])).toEqual(['wardrobe']);
    client.clear();
  });
});
