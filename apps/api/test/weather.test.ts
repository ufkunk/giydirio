// Hava servisi birim testleri (sözleşme 10.1; mimari 5.1, 5.2): MET Norway adaptörü sahte `fetch` ile,
// günün özeti, sembol metinleri, bölge önbelleği ve tavan sahte saatle. Dış ağa istek atılmaz.
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { ApiError } from '../src/errors.ts';
import {
  createMetNorwayClient,
  MET_FORECAST_URL,
  MET_MAX_BODY_BYTES,
  parseMetForecast,
  WeatherUpstreamError,
  type WeatherUpstream,
} from '../src/weather/met-client.ts';
import { todayIn } from '../src/auth/dates.ts';
import { trimForecast, WeatherService, weatherCacheKey } from '../src/weather/service.ts';
import { summarizeDay } from '../src/weather/summary.ts';
import { conditionText, symbolHasPrecipitation } from '../src/weather/symbols.ts';
import { FakeClock } from './helpers.ts';
import {
  fakeUpstream,
  hourly,
  istanbulForecast,
  metBody,
  type FakeUpstream,
} from './weather-helpers.ts';

const UA = 'Giydirio/1.0 https://giydirio.example.net';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('MET Norway adaptörü (sahte HTTP)', () => {
  it('yalnız yuvarlanmış koordinat ve uygulamayı tanıtan User-Agent gönderir', async () => {
    const fetch = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(jsonResponse(metBody(hourly('2026-12-15T09:00:00Z', [5, 6])))),
    );
    const client = createMetNorwayClient({ userAgent: UA, fetch });
    const forecast = await client.fetchForecast(41.01, 28.98);
    expect(forecast.steps).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`${MET_FORECAST_URL}?lat=41.01&lon=28.98`);
    expect(url.startsWith('https://api.met.no/weatherapi/locationforecast/2.0/')).toBe(true);
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    // Kullanıcı kimliği, oturum veya istemci başlığı yok: yalnız bu iki başlık.
    expect(init.headers).toEqual({ 'user-agent': UA, accept: 'application/json' });
  });

  it('203 (eskiyecek sürüm uyarısı) verisi kabul edilir; başka durumlar "status" hatası', async () => {
    const body = metBody(hourly('2026-12-15T09:00:00Z', [5]));
    const ok = createMetNorwayClient({
      userAgent: UA,
      fetch: () => Promise.resolve(jsonResponse(body, 203)),
    });
    await expect(ok.fetchForecast(1, 2)).resolves.toBeDefined();
    for (const status of [204, 304, 400, 403, 429, 500, 503]) {
      const client = createMetNorwayClient({
        userAgent: UA,
        fetch: () =>
          Promise.resolve(new Response(status === 204 || status === 304 ? null : 'x', { status })),
      });
      await expect(client.fetchForecast(1, 2)).rejects.toMatchObject({ kind: 'status' });
    }
  });

  it('ağ hatası "network", zaman aşımı "timeout", bozuk gövde "parse"; hata koordinat taşımaz', async () => {
    const network = createMetNorwayClient({
      userAgent: UA,
      fetch: () => Promise.reject(new TypeError('fetch failed 41.01 28.98')),
    });
    const err = await network.fetchForecast(41.01, 28.98).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WeatherUpstreamError);
    expect((err as WeatherUpstreamError).kind).toBe('network');
    expect(String((err as Error).message)).not.toMatch(/41|28/);
    expect(JSON.stringify(err)).not.toMatch(/41\.01|28\.98/);

    const slow = createMetNorwayClient({
      userAgent: UA,
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    });
    await expect(slow.fetchForecast(1, 2)).rejects.toMatchObject({ kind: 'timeout' });

    const broken = createMetNorwayClient({
      userAgent: UA,
      fetch: () => Promise.resolve(new Response('{bozuk', { status: 200 })),
    });
    await expect(broken.fetchForecast(1, 2)).rejects.toMatchObject({ kind: 'parse' });

    const empty = createMetNorwayClient({
      userAgent: UA,
      fetch: () => Promise.resolve(jsonResponse({ properties: { timeseries: [] } })),
    });
    await expect(empty.fetchForecast(1, 2)).rejects.toMatchObject({ kind: 'parse' });
  });

  it('K-3: gövde bayt sınırı aşılırsa "size" (bildirilen uzunluk veya akışta sayılan)', async () => {
    const body = metBody(hourly('2026-12-15T09:00:00Z', [5, 6]));
    const text = JSON.stringify(body);
    const exact = createMetNorwayClient({
      userAgent: UA,
      maxBodyBytes: Buffer.byteLength(text),
      fetch: () => Promise.resolve(jsonResponse(body)),
    });
    await expect(exact.fetchForecast(1, 2)).resolves.toBeDefined();

    const declared = createMetNorwayClient({
      userAgent: UA,
      maxBodyBytes: 100,
      fetch: () =>
        Promise.resolve(
          new Response(text, { status: 200, headers: { 'content-length': '5000000' } }),
        ),
    });
    await expect(declared.fetchForecast(1, 2)).rejects.toMatchObject({ kind: 'size' });

    // Uzunluk başlığı olmadan, parça parça gelen büyük akış: sınırda kesilir.
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        if (pulled > 1000) controller.close();
        else controller.enqueue(new Uint8Array(1024).fill(32));
      },
    });
    const streamed = createMetNorwayClient({
      userAgent: UA,
      maxBodyBytes: 10 * 1024,
      fetch: () => Promise.resolve(new Response(stream, { status: 200 })),
    });
    await expect(streamed.fetchForecast(1, 2)).rejects.toMatchObject({ kind: 'size' });
    expect(pulled).toBeLessThan(20);
    expect(MET_MAX_BODY_BYTES).toBe(1024 * 1024);
  });

  it('ayrıştırma: bozuk satırları atlar, sıralar, 6 saatlik dönemi yedek kullanır, garip sembolü almaz', () => {
    const forecast = parseMetForecast({
      properties: {
        timeseries: [
          {
            time: '2026-12-15T11:00:00Z',
            data: {
              instant: { details: { air_temperature: 8 } },
              next_6_hours: {
                summary: { symbol_code: 'rain' },
                details: { precipitation_amount: 1.2 },
              },
            },
          },
          { time: 'tarih-degil', data: { instant: { details: { air_temperature: 1 } } } },
          { time: '2026-12-15T12:00:00Z', data: { instant: { details: {} } } },
          {
            time: '2026-12-15T10:00:00Z',
            data: {
              instant: { details: { air_temperature: 7 } },
              next_1_hours: { summary: { symbol_code: '<script>' } },
            },
          },
        ],
      },
    });
    expect(forecast.steps.map((s) => s.time.toISOString())).toEqual([
      '2026-12-15T10:00:00.000Z',
      '2026-12-15T11:00:00.000Z',
    ]);
    expect(forecast.steps[0]!.symbol).toBeNull();
    expect(forecast.steps[1]).toMatchObject({ symbol: 'rain', precipitationMm: 1.2 });
  });
});

describe('günün özeti (10.1 "Gün")', () => {
  it('saat dilimindeki bugünün şu andan sonraki saatleri: en düşük/en yüksek, yağış, sembol, mevsim', () => {
    // 09:10Z = İstanbul 12:10; yerel gün 21:00Z'de biter.
    const day = summarizeDay(
      istanbulForecast(),
      'Europe/Istanbul',
      new Date('2026-12-15T09:10:00Z'),
    );
    expect(day).toEqual({
      localDate: '2026-12-15',
      tempNowC: 12,
      tempMinC: 5,
      tempMaxC: 14,
      precipitation: true,
      symbol: 'cloudy',
      conditionText: 'Bulutlu',
      season: 'SPRING_AUTUMN',
    });
  });

  it('gece yarısına yakın: yalnız kalan saatler; ertesi günün değerleri girmez', () => {
    const steps = hourly('2026-12-15T19:00:00Z', [3, 4, 30, 30, 30]);
    const day = summarizeDay(
      parseMetForecast(metBody(steps)),
      'Europe/Istanbul',
      new Date('2026-12-15T20:30:00Z'),
    );
    expect(day).toMatchObject({
      localDate: '2026-12-15',
      tempNowC: 4,
      tempMinC: 4,
      tempMaxC: 4,
      season: 'WINTER',
    });
  });

  it('başka saat dilimi aynı tahmini başka güne böler', () => {
    const steps = hourly('2026-12-15T03:00:00Z', [10, 10, 10, 25], 4);
    const forecast = parseMetForecast(metBody(steps));
    // 03:30Z: New York'ta 14 Aralık 22:30 (gün 05:00Z'de biter), İstanbul'da 15 Aralık 06:30.
    const now = new Date('2026-12-15T03:30:00Z');
    const ny = summarizeDay(forecast, 'America/New_York', now);
    expect(ny).toMatchObject({ localDate: '2026-12-14', tempMaxC: 10, season: 'WINTER' });
    expect(ny.precipitation).toBe(false);
    const ist = summarizeDay(forecast, 'Europe/Istanbul', now);
    expect(ist).toMatchObject({ localDate: '2026-12-15', tempMaxC: 25, season: 'SUMMER' });
  });

  it('K-4: yarım saatlik dilimde önceki günün şu anki adımı günün en düşük/en yüksek değerine girmez', () => {
    // 18:40Z = Asia/Kolkata 15 Aralık 00:10; 18:00Z adımı = 14 Aralık 23:30 (önceki gün).
    const steps = [
      { time: '2026-12-14T17:00:00Z', temp: 31 },
      { time: '2026-12-14T18:00:00Z', temp: 30, symbol: 'heavyrain', precip: 3 },
      ...hourly('2026-12-14T19:00:00Z', [10, 11, 12, 13], 4),
    ];
    const day = summarizeDay(
      parseMetForecast(metBody(steps)),
      'Asia/Kolkata',
      new Date('2026-12-14T18:40:00Z'),
    );
    expect(day).toMatchObject({
      localDate: '2026-12-15',
      tempNowC: 30,
      tempMinC: 10,
      tempMaxC: 13,
      precipitation: false,
      season: 'SPRING_AUTUMN',
      symbol: 'heavyrain',
    });
  });

  it('K-6: todayIn saat dilimleri karışık çağrılarda doğru (önbellekli biçimlendirici)', () => {
    const at = new Date('2026-12-14T22:30:00Z');
    for (let i = 0; i < 3; i++) {
      expect(todayIn('Europe/Istanbul', at)).toBe('2026-12-15');
      expect(todayIn('America/New_York', at)).toBe('2026-12-14');
      expect(todayIn('UTC', at)).toBe('2026-12-14');
      expect(todayIn('Asia/Kolkata', at)).toBe('2026-12-15');
    }
  });

  it('sıcaklık 1 ondalığa yuvarlanır; -0 yazılmaz', () => {
    const steps = [
      { time: '2026-12-15T09:00:00Z', temp: -0.04 },
      { time: '2026-12-15T10:00:00Z', temp: 21.96 },
    ];
    const day = summarizeDay(
      parseMetForecast(metBody(steps)),
      'UTC',
      new Date('2026-12-15T09:00:00Z'),
    );
    expect(Object.is(day.tempNowC, 0)).toBe(true);
    expect(day.tempMaxC).toBe(22);
    expect(day.season).toBe('SUMMER');
  });
});

describe('sembol metinleri', () => {
  it.each([
    ['partlycloudy_day', 'Parçalı bulutlu', false],
    ['clearsky_night', 'Açık', false],
    ['lightrain', 'Hafif yağmurlu', true],
    ['heavysnowshowersandthunder_polartwilight', 'Yoğun kar sağanağı, gök gürültülü', true],
    ['sleet', 'Karla karışık yağmur', true],
    ['bilinmeyen', 'Hava durumu', false],
  ])('%s → %s', (symbol, text, wet) => {
    expect(conditionText(symbol)).toBe(text);
    expect(symbolHasPrecipitation(symbol)).toBe(wet);
  });
  it('sembol yoksa genel metin', () => {
    expect(conditionText(null)).toBe('Hava durumu');
  });
  it('K-4: prototip adları ([a-z_] desenini geçer) metin sayılmaz', () => {
    for (const symbol of ['constructor', 'tostring', 'hasownproperty', '__proto__', 'valueof']) {
      expect(conditionText(symbol)).toBe('Hava durumu');
    }
  });
});

describe('bölge önbelleği ve tavan (mimari 5.1, 5.2)', () => {
  const build = (
    upstream: WeatherUpstream & Partial<FakeUpstream> = fakeUpstream(istanbulForecast()),
    extra: Partial<ConstructorParameters<typeof WeatherService>[0]> = {},
  ) => {
    const clock = new FakeClock(new Date('2026-12-15T09:00:00.000Z'));
    const onCapped = vi.fn(() => Promise.resolve());
    const onUpstreamError = vi.fn();
    const service = new WeatherService({
      upstream,
      clock,
      perSecond: 10,
      perMinute: 300,
      onCapped,
      onUpstreamError,
      ...extra,
    });
    return { service, upstream, clock, onCapped, onUpstreamError };
  };

  /** Önbellek anahtarları (yalnız test; özel alan). */
  const cacheKeys = (service: WeatherService) => [
    ...(service as unknown as { cache: Map<string, unknown> }).cache.keys(),
  ];

  it('önbellek anahtarı kabalaştırılmış koordinattır (-0 yazılmaz)', () => {
    expect(weatherCacheKey({ lat: 41.02, lon: 29.08 })).toBe('41.02,29.08');
    expect(weatherCacheKey({ lat: 85.1, lon: 0 })).toBe('85.10,0.00');
    expect(weatherCacheKey({ lat: 0, lon: -180 })).toBe('0.00,-180.00');
  });

  it('HAVA-01 (e): ham koordinat sunucuda yeniden kabalaştırılır; servise ve anahtara ham değer girmez', async () => {
    const { service, upstream } = build();
    await service.forecast(41.012345, 29.078912);
    expect(upstream.calls).toEqual([{ lat: 41.02, lon: 29.08 }]);
    expect(cacheKeys(service)).toEqual(['41.02,29.08']);
    expect(JSON.stringify(cacheKeys(service))).not.toMatch(/41\.012|29\.078/);
    // Eski kurala göre (2 ondalık) yuvarlanmış koordinat da yeni hücreye düşer.
    await service.forecast(41.01, 29.07);
    expect(upstream.calls).toHaveLength(1);
  });

  it('HAVA-01: boylam adımı enleme göre; 80° kuzeyinde boylam 0 (halka tek bölge)', async () => {
    const { service, upstream } = build();
    await service.forecast(60.1699, 24.9384);
    await service.forecast(78.2232, 15.6267);
    await service.forecast(85.1, 40.3);
    await service.forecast(85.1, -120.5); // aynı halka → önbellek
    await service.forecast(10, 179.995);
    expect(upstream.calls).toEqual([
      { lat: 60.16, lon: 24.92 },
      { lat: 78.22, lon: 15.6 },
      { lat: 85.1, lon: 0 },
      { lat: 10, lon: -180 },
    ]);
    await service.forecast(-0.004, -0.004);
    const last = upstream.calls!.at(-1)!;
    expect(Object.is(last.lat, 0)).toBe(true);
    expect(Object.is(last.lon, 0)).toBe(true);
  });

  it('aynı bölge (kabalaştırılmış koordinat) önbellekten; servise yalnız kabalaştırılmış değer gider', async () => {
    const { service, upstream } = build();
    const a = await service.forecast(41.0112, 28.9791);
    const b = await service.forecast(41.0189, 28.9712);
    expect(upstream.calls).toEqual([{ lat: 41.02, lon: 28.98 }]);
    expect(b.fetchedAt).toEqual(a.fetchedAt);
    expect(service.size).toBe(1);
    await service.forecast(41.04, 28.98);
    expect(upstream.calls).toHaveLength(2);
  });

  it('kayıt en çok 30 dk yaşar; süresi dolan yenilenir ve temizlenir', async () => {
    const { service, upstream, clock } = build();
    await service.forecast(41.01, 28.98);
    clock.advance(29 * 60_000);
    await service.forecast(41.01, 28.98);
    expect(upstream.calls).toHaveLength(1);
    clock.advance(60_000);
    const fresh = await service.forecast(41.01, 28.98);
    expect(upstream.calls).toHaveLength(2);
    expect(fresh.fetchedAt.toISOString()).toBe('2026-12-15T09:30:00.000Z');
    clock.advance(30 * 60_000);
    service.purgeExpired();
    expect(service.size).toBe(0);
  });

  it('Ö-1: önbellek yalnız şu anki adımı ve sonraki 36 saati tutar; özet değişmez', async () => {
    // MET benzeri seri: 5 saat geçmiş + 60 saatlik saatlik + 6 saatlik adımlarla ~9 gün (85 adım).
    const hourlySteps = hourly('2026-12-15T04:00:00Z', [8, 9, 10, 11, 12, 13, 14], 65);
    const sixHourly = Array.from({ length: 20 }, (_, i) => ({
      time: new Date(Date.parse('2026-12-17T21:00:00Z') + i * 6 * 3_600_000).toISOString(),
      temp: 40,
    }));
    const full = parseMetForecast(metBody([...hourlySteps, ...sixHourly]));
    expect(full.steps).toHaveLength(85);
    const { service, clock } = build(fakeUpstream(full));
    clock.set(new Date('2026-12-15T09:10:00Z'));
    const cached = await service.forecast(41.01, 28.98);
    const times = cached.forecast.steps.map((s) => s.time.getTime());
    expect(cached.forecast.steps.length).toBeLessThanOrEqual(38);
    expect(new Date(times[0]!).toISOString()).toBe('2026-12-15T09:00:00.000Z');
    expect(Math.max(...times)).toBeLessThanOrEqual(Date.parse('2026-12-16T21:10:00Z'));
    expect(cached.forecast.steps.some((s) => s.temperatureC === 40)).toBe(false);
    // 30 dk sonra da (önbellekten) günün özeti tam seriyle aynı.
    clock.advance(29 * 60_000);
    const later = await service.forecast(41.01, 28.98);
    expect(summarizeDay(later.forecast, 'Pacific/Kiritimati', clock.now())).toEqual(
      summarizeDay(full, 'Pacific/Kiritimati', clock.now()),
    );
    expect(summarizeDay(later.forecast, 'Europe/Istanbul', clock.now())).toEqual(
      summarizeDay(full, 'Europe/Istanbul', clock.now()),
    );
  });

  it('trimForecast: bütün adımlar geçmişteyse son adım kalır', () => {
    const past = parseMetForecast(metBody(hourly('2026-12-10T00:00:00Z', [1, 2, 3])));
    expect(trimForecast(past, new Date('2026-12-15T00:00:00Z')).steps).toHaveLength(1);
    const future = parseMetForecast(metBody(hourly('2026-12-16T00:00:00Z', [1, 2, 3])));
    expect(trimForecast(future, new Date('2026-12-15T00:00:00Z')).steps).toHaveLength(3);
  });

  it('LRU: en çok kayıt sayısı aşılınca en uzun süre kullanılmayan düşer', async () => {
    const { service, upstream } = build(undefined, { maxEntries: 2 });
    await service.forecast(1, 1);
    await service.forecast(2, 2);
    await service.forecast(1, 1); // 1 son kullanılan
    await service.forecast(3, 3); // 2 düşer
    expect(service.size).toBe(2);
    expect(upstream.calls).toHaveLength(3);
    await service.forecast(1, 1);
    expect(upstream.calls).toHaveLength(3);
    await service.forecast(2, 2);
    expect(upstream.calls).toHaveLength(4);
  });

  it('aynı anahtar için süren istek varsa yenisi açılmaz', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const forecast = istanbulForecast();
    let calls = 0;
    const { service } = build({
      fetchForecast: async () => {
        calls++;
        await gate;
        return forecast;
      },
    });
    const p = Promise.all([
      service.forecast(5, 5),
      service.forecast(5.001, 4.999),
      service.forecast(5, 5),
    ]);
    release();
    const results = await p;
    expect(calls).toBe(1);
    expect(new Set(results.map((r) => r.fetchedAt.getTime())).size).toBe(1);
  });

  it('servis hatası → 503 WEATHER_UNAVAILABLE, yalnız hata türü bildirilir, önbelleğe yazılmaz', async () => {
    const upstream = fakeUpstream(new WeatherUpstreamError('network'));
    const { service, onUpstreamError } = build(upstream);
    const err = await service.forecast(41.01, 28.98).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('WEATHER_UNAVAILABLE');
    expect(onUpstreamError).toHaveBeenCalledWith('network');
    expect(service.size).toBe(0);
    upstream.next = istanbulForecast();
    await service.forecast(41.01, 28.98);
    expect(upstream.calls).toHaveLength(2);
  });

  it('saniyelik tavan dolunca servise gidilmez: 503 ve panel sayacı; sonraki saniye açılır', async () => {
    const { service, upstream, clock, onCapped } = build(undefined, { perSecond: 2 });
    await service.forecast(1, 1);
    await service.forecast(2, 2);
    await expect(service.forecast(3, 3)).rejects.toMatchObject({ code: 'WEATHER_UNAVAILABLE' });
    expect(onCapped).toHaveBeenCalledTimes(1);
    expect(upstream.calls).toHaveLength(2);
    // Önbellekteki bölge tavandan etkilenmez.
    await service.forecast(1, 1);
    clock.advance(1000);
    await service.forecast(3, 3);
    expect(upstream.calls).toHaveLength(3);
  });

  it('dakikalık tavan: saniyelik yer geri verilir; panel sayacı hatası yanıtı değiştirmez', async () => {
    const { service, upstream, clock } = build(undefined, {
      perSecond: 5,
      perMinute: 3,
      onCapped: () => Promise.reject(new Error('veritabanı yok')),
    });
    for (let i = 1; i <= 3; i++) {
      await service.forecast(i, i);
      clock.advance(1000);
    }
    await expect(service.forecast(9, 9)).rejects.toMatchObject({ code: 'WEATHER_UNAVAILABLE' });
    expect(upstream.calls).toHaveLength(3);
    clock.set(new Date('2026-12-15T09:01:00.000Z'));
    await service.forecast(9, 9);
    expect(upstream.calls).toHaveLength(4);
  });
});

describe('User-Agent yapılandırması (mimari 5.1)', () => {
  const VALID: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://kombin:sifre@kombin-postgres:5432/kombin',
    KOMBIN_DOMAIN: 'giydirio.example.net',
    KOMBIN_IP_HMAC_KEY: 'Zq8vN3xL0pR7tW2yB5mC9dF4gH6jK1sQ',
    KOMBIN_CODE_HMAC_KEY: 'Pf3Lk9Qw2Er7Ty5Ui8Op1As4Df6Gh0Jz',
    KOMBIN_EMAIL_BLOCK_HMAC_KEY: 'Mn7Bv4Cx1Zl9Kj2Hg5Fd8Sa3Qw6Er0Ty',
    TRUST_PROXY: '172.30.20.10',
    KOMBIN_SUPPORT_EMAIL: 'destek@giydirio.net',
    KOMBIN_EMAIL_TRANSPORT: 'disabled',
  };

  it('varsayılan: uygulama adı + alan adı; tavan varsayılanları 10/sn, 300/dk', () => {
    const config = loadConfig(VALID);
    expect(config.weatherUserAgent).toBe('Giydirio/1.0 https://giydirio.example.net');
    expect(config.weatherUpstreamPerSec).toBe(10);
    expect(config.weatherUpstreamPerMin).toBe(300);
  });

  it('genel destek e-postası veya https adresi kabul edilir; boşluklu/başka değer reddedilir', () => {
    expect(
      loadConfig({ ...VALID, KOMBIN_WEATHER_CONTACT: 'destek@giydirio.net' }).weatherUserAgent,
    ).toBe('Giydirio/1.0 destek@giydirio.net');
    expect(() => loadConfig({ ...VALID, KOMBIN_WEATHER_CONTACT: 'Ayşe Yılmaz 0555' })).toThrow();
    expect(() => loadConfig({ ...VALID, KOMBIN_WEATHER_CONTACT: 'http://giydirio.net' })).toThrow();
  });
});
