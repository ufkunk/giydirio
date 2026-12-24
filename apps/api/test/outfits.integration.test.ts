// K6 uçları gerçek Postgres ile: 10.1 hava, 6.5 tercihler, 11.1 öneri, 11.2-11.4 geri bildirim,
// 12.1-12.2 "Giydiklerim". Hava servisi sahtedir (MET Norway'e istek atılmaz); saat sahtedir.
import { Writable } from 'node:stream';
import {
  likedOutfitsResponseSchema,
  meResponseSchema,
  outfitFeedbackResponseSchema,
  preferencesResponseSchema,
  suggestionsResponseSchema,
  wearLogResponseSchema,
  wearLogsResponseSchema,
  weatherResponseSchema,
  type ItemCategory,
} from '@kombin/contract';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Prisma, PrismaClient } from '../src/db.ts';
import { LOCATION_CONSENT_TEXT_VERSION } from '../src/legal/documents.ts';
import { DAY_MS, HOUR_MS } from '../src/lib/clock.ts';
import { outfitKey } from '../src/outfits/outfit.ts';
import { WeatherUpstreamError } from '../src/weather/met-client.ts';
import { buildAuthApp, nextIp, registerAndVerify, type AuthHarness } from './auth-helpers.ts';
import { FakeClock, K6_TABLES, createTestPrisma, describeDb, truncate } from './helpers.ts';
import { insertItem, opsCount } from './wardrobe-helpers.ts';
import { fakeUpstream, istanbulForecast, type FakeUpstream } from './weather-helpers.ts';

const TZ = 'Europe/Istanbul';
const ISTANBUL = 745044;
const ANKARA = 323786;
const NOW = new Date('2026-12-15T09:10:00.000Z');
const WEATHER = { type: 'WEATHER', tempMaxC: 13.8, precipitation: true } as const;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

function call(
  app: FastifyInstance,
  method: Method,
  url: string,
  token: string | null,
  payload?: unknown,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'x-forwarded-for': nextIp(),
    },
  });
}

const ALL_SEASONS = ['WINTER', 'SPRING_AUTUMN', 'SUMMER'] as const;

describeDb('hava, öneri, geri bildirim ve giydiklerim (Postgres, K6)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  let upstream: FakeUpstream;
  let me: { token: string; userId: string };
  let other: { token: string; userId: string };
  let candidates: { userId: string; ids: string[]; keys: string[] }[];

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K6_TABLES);
    upstream = fakeUpstream(istanbulForecast());
    candidates = [];
    h = await buildAuthApp(prisma, {
      clock: new FakeClock(NOW),
      weatherUpstream: upstream,
      testHooks: {
        onSuggestionCandidates: (userId, ids, keys) => candidates.push({ userId, ids, keys }),
      },
    });
    me = await registerAndVerify(h);
    other = await registerAndVerify(h);
  });
  afterEach(async () => {
    await h.app.close();
  });

  /** Etiketli `READY` parça (varsayılan siyah, her mevsim, her aktivite). */
  const tagged = (
    ownerId: string,
    category: ItemCategory,
    extra: Partial<Prisma.WardrobeItemUncheckedCreateInput> = {},
  ) =>
    insertItem(prisma, ownerId, {
      category,
      colors: ['BLACK'],
      seasons: [...ALL_SEASONS],
      isTagged: true,
      ...extra,
    });

  /** 3 üst × 2 alt + 2 ayakkabı + dış giyim + aksesuar. */
  async function wardrobe(ownerId: string) {
    const tops = [
      await tagged(ownerId, 'TOP'),
      await tagged(ownerId, 'TOP', { colors: ['RED'] }),
      await tagged(ownerId, 'TOP', { colors: ['BLUE'] }),
    ];
    const bottoms = [
      await tagged(ownerId, 'BOTTOM', { colors: ['NAVY'] }),
      await tagged(ownerId, 'BOTTOM', { colors: ['BEIGE'] }),
    ];
    const shoes = [
      await tagged(ownerId, 'SHOES'),
      await tagged(ownerId, 'SHOES', { colors: ['WHITE'] }),
    ];
    const coat = await tagged(ownerId, 'OUTERWEAR');
    const accessory = await tagged(ownerId, 'ACCESSORY');
    return { tops, bottoms, shoes, coat, accessory };
  }

  const suggest = (token: string, extra: Record<string, unknown> = {}) =>
    call(h.app, 'POST', '/api/v1/suggestions', token, {
      activity: 'WORK_SCHOOL',
      timeZone: TZ,
      conditions: WEATHER,
      ...extra,
    });

  const consent = (
    userId: string,
    action: 'GRANTED' | 'WITHDRAWN',
    textVersion = LOCATION_CONSENT_TEXT_VERSION,
  ) =>
    prisma.locationConsentEvent.create({
      data: { userId, action, textVersion, createdAt: new Date(h.clock.now().getTime() - 1000) },
    });

  const keyOf = (ids: { id: string; category: ItemCategory | null }[]) =>
    outfitKey(ids.map((r) => ({ id: r.id, category: r.category! }))).toString('hex');

  // ---------------------------------------------------------------- 10.1
  describe('10.1 POST /weather', () => {
    const weather = (token: string | null, body: unknown) =>
      call(h.app, 'POST', '/api/v1/weather', token, body);

    it('401: oturumsuz', async () => {
      const r = await weather(null, { cityId: ISTANBUL, timeZone: TZ });
      expect(r.statusCode).toBe(401);
      expect(upstream.calls).toHaveLength(0);
    });

    it('şehirle 200: özet, kaynak gösterimi; şehrin koordinatı kabalaştırılır; tercih ve rıza yazılmaz', async () => {
      const r = await weather(me.token, { cityId: ISTANBUL, timeZone: TZ });
      expect(r.statusCode, r.body).toBe(200);
      const { weather: w } = weatherResponseSchema.parse(r.json());
      expect(w).toEqual({
        localDate: '2026-12-15',
        timeZone: TZ,
        source: 'CITY',
        cityId: ISTANBUL,
        tempNowC: 12,
        tempMinC: 5,
        tempMaxC: 14,
        precipitation: true,
        symbol: 'cloudy',
        conditionText: 'Bulutlu',
        season: 'SPRING_AUTUMN',
        fetchedAt: NOW.toISOString(),
        attribution: 'Hava verisi: MET Norway',
      });
      // İstanbul merkezi (41,0138, 28,9497) → 0,02° ızgarası (KOMBIN-HAVA-01).
      expect(upstream.calls).toEqual([{ lat: 41.02, lon: 28.94 }]);
      expect(await prisma.userPreference.count({ where: { userId: me.userId } })).toBe(0);
      expect(await prisma.locationConsentEvent.count({ where: { userId: me.userId } })).toBe(0);
    });

    it('(a) güncel GRANTED → 200; yanıt koordinat içermez; servise yalnız kabalaştırılmış değer gider', async () => {
      await consent(me.userId, 'GRANTED');
      const r = await weather(me.token, { location: { lat: 41.0123, lon: 28.9789 }, timeZone: TZ });
      expect(r.statusCode, r.body).toBe(200);
      const body = weatherResponseSchema.parse(r.json());
      expect(body.weather).toMatchObject({ source: 'LOCATION', cityId: null });
      expect(r.body).not.toMatch(/41\.0|28\.97|28\.98|"lat"|"lon"/);
      expect(upstream.calls).toEqual([{ lat: 41.02, lon: 28.98 }]);
    });

    it('HAVA-01 (e): istemci yuvarlamadan ham koordinat gönderse de servise ızgara değeri gider', async () => {
      await consent(me.userId, 'GRANTED');
      const raw = { lat: 41.012345, lon: 29.078912 };
      const r = await weather(me.token, { location: raw, timeZone: TZ });
      expect(r.statusCode, r.body).toBe(200);
      expect(upstream.calls).toEqual([{ lat: 41.02, lon: 29.08 }]);
      // Aynı hücredeki başka bir ham nokta önbellekten döner (anahtar ham değer değil).
      const near = await weather(me.token, {
        location: { lat: 41.0189, lon: 29.0712 },
        timeZone: TZ,
      });
      expect(near.statusCode).toBe(200);
      expect(upstream.calls).toHaveLength(1);
      // 80° kuzeyinde boylam 0 gider (enlem halkası tek bölge).
      await weather(me.token, { location: { lat: 85.1, lon: 40.3 }, timeZone: TZ });
      expect(upstream.calls.at(-1)).toEqual({ lat: 85.1, lon: 0 });
    });

    it('rıza metni sürümü arttı (v1 → v2): v1 GRANTED → 403, yeni sürüme rıza → 200', async () => {
      expect(LOCATION_CONSENT_TEXT_VERSION).toBe(2);
      await consent(me.userId, 'GRANTED', 1);
      const old = await weather(me.token, { location: { lat: 41.01, lon: 28.98 }, timeZone: TZ });
      expect(old.statusCode).toBe(403);
      expect(old.json().error.code).toBe('LOCATION_CONSENT_REQUIRED');
      expect(upstream.calls).toHaveLength(0);
      const stale = await call(h.app, 'PUT', '/api/v1/me/location-consent', me.token, {
        action: 'GRANTED',
        textVersion: 1,
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe('LEGAL_VERSION_MISMATCH');
      const put = await call(h.app, 'PUT', '/api/v1/me/location-consent', me.token, {
        action: 'GRANTED',
        textVersion: 2,
      });
      expect(put.statusCode, put.body).toBe(200);
      const fresh = await weather(me.token, { location: { lat: 41.01, lon: 28.98 }, timeZone: TZ });
      expect(fresh.statusCode).toBe(200);
      expect(upstream.calls).toEqual([{ lat: 41.02, lon: 28.98 }]);
    });

    it('(c) son olay WITHDRAWN → 403; (d) hiç olay yok → 403; servise gidilmez', async () => {
      const body = { location: { lat: 41.01, lon: 28.98 }, timeZone: TZ };
      const none = await weather(me.token, body);
      expect(none.statusCode).toBe(403);
      expect(none.json().error.code).toBe('LOCATION_CONSENT_REQUIRED');
      await consent(me.userId, 'GRANTED');
      await prisma.locationConsentEvent.create({
        data: { userId: me.userId, action: 'WITHDRAWN', textVersion: 1, createdAt: h.clock.now() },
      });
      const withdrawn = await weather(me.token, body);
      expect(withdrawn.statusCode).toBe(403);
      expect(withdrawn.json().error.code).toBe('LOCATION_CONSENT_REQUIRED');
      expect(upstream.calls).toHaveLength(0);
    });

    it('(e) rızasız kullanıcı şehirle 200 alır; (f) başkasının GRANTED olayı etkilemez', async () => {
      await consent(other.userId, 'GRANTED');
      const loc = await weather(me.token, { location: { lat: 41.01, lon: 28.98 }, timeZone: TZ });
      expect(loc.statusCode).toBe(403);
      const city = await weather(me.token, { cityId: ANKARA, timeZone: TZ });
      expect(city.statusCode).toBe(200);
      expect(city.json().weather).toMatchObject({ source: 'CITY', cityId: ANKARA });
      expect(upstream.calls).toEqual([{ lat: 39.92, lon: 32.86 }]);
    });

    it('400: ikisi birden, hiçbiri, aralık dışı, fazladan alan; ayrıntı değer içermez', async () => {
      const cases = [
        { location: { lat: 41.0123, lon: 28.9789 }, cityId: ISTANBUL, timeZone: TZ },
        { timeZone: TZ },
        { location: { lat: 91.4567, lon: 28.9789 }, timeZone: TZ },
        { location: { lat: 41.0123, lon: 28.9789, accuracy: 5 }, timeZone: TZ },
        { cityId: ISTANBUL, timeZone: TZ, userId: me.userId },
        { cityId: 2_147_483_648, timeZone: TZ },
      ];
      for (const body of cases) {
        const r = await weather(me.token, body);
        expect(r.statusCode, JSON.stringify(body)).toBe(400);
        expect(r.json().error.code).toBe('VALIDATION_ERROR');
        expect(r.body).not.toMatch(/41\.01|28\.97|91\.45|2147483648/);
      }
      expect(upstream.calls).toHaveLength(0);
    });

    it('400 INVALID_TIME_ZONE; 422 UNKNOWN_CITY; 503 WEATHER_UNAVAILABLE', async () => {
      const tz = await weather(me.token, { cityId: ISTANBUL, timeZone: 'Mars/Olympus_Mons' });
      expect(tz.statusCode).toBe(400);
      expect(tz.json().error.code).toBe('INVALID_TIME_ZONE');
      const unknown = await weather(me.token, { cityId: 999_999_999, timeZone: TZ });
      expect(unknown.statusCode).toBe(422);
      expect(unknown.json().error.code).toBe('UNKNOWN_CITY');
      expect(upstream.calls).toHaveLength(0);
      upstream.next = new WeatherUpstreamError('timeout');
      const down = await weather(me.token, { cityId: ISTANBUL, timeZone: TZ });
      expect(down.statusCode).toBe(503);
      expect(down.json().error.code).toBe('WEATHER_UNAVAILABLE');
    });

    it('kullanıcı başına saatte 30 istek (önbellekten dönenler dahil) → 31. 429; başka kullanıcı etkilenmez', async () => {
      for (let i = 0; i < 30; i++) {
        const r = await weather(me.token, { cityId: ISTANBUL, timeZone: TZ });
        expect(r.statusCode).toBe(200);
      }
      const limited = await weather(me.token, { cityId: ISTANBUL, timeZone: TZ });
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error.code).toBe('RATE_LIMITED');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      expect(upstream.calls).toHaveLength(1);
      expect((await weather(other.token, { cityId: ISTANBUL, timeZone: TZ })).statusCode).toBe(200);
      h.clock.advance(HOUR_MS);
      expect((await weather(me.token, { cityId: ISTANBUL, timeZone: TZ })).statusCode).toBe(200);
    });

    it('sistem tavanı dolunca 503 ve panel sayacı weather_upstream_capped', async () => {
      await h.app.close();
      h = await buildAuthApp(prisma, {
        clock: new FakeClock(NOW),
        weatherUpstream: upstream,
        config: { weatherUpstreamPerSec: 1 },
      });
      expect((await weather(me.token, { cityId: ISTANBUL, timeZone: TZ })).statusCode).toBe(200);
      const capped = await weather(me.token, { cityId: ANKARA, timeZone: TZ });
      expect(capped.statusCode).toBe(503);
      expect(capped.json().error.code).toBe('WEATHER_UNAVAILABLE');
      expect(upstream.calls).toHaveLength(1);
      expect(await opsCount(prisma, 'weather_upstream_capped')).toBe(1);
      // Önbellekteki bölge tavandan etkilenmez.
      expect((await weather(me.token, { cityId: ISTANBUL, timeZone: TZ })).statusCode).toBe(200);
    });

    it('konum hiçbir log satırına yazılmaz (başarı, 400, 403, 503 yolları)', async () => {
      const lines: string[] = [];
      const stream = new Writable({
        write(chunk: Buffer, _enc, done) {
          lines.push(chunk.toString('utf8'));
          done();
        },
      });
      await h.app.close();
      h = await buildAuthApp(prisma, {
        clock: new FakeClock(NOW),
        weatherUpstream: upstream,
        logger: { level: 'trace', stream },
      });
      const loc = { lat: 41.0123, lon: 28.9789 };
      expect((await weather(me.token, { location: loc, timeZone: TZ })).statusCode).toBe(403);
      await consent(me.userId, 'GRANTED');
      expect((await weather(me.token, { location: loc, timeZone: TZ })).statusCode).toBe(200);
      expect((await weather(me.token, { location: loc, timeZone: 'Mars/X' })).statusCode).toBe(400);
      expect(
        (await weather(me.token, { location: { ...loc, extra: 1 }, timeZone: TZ })).statusCode,
      ).toBe(400);
      upstream.next = new WeatherUpstreamError('network');
      expect(
        (await weather(me.token, { location: { lat: 40.0123, lon: 29.0789 }, timeZone: TZ }))
          .statusCode,
      ).toBe(503);
      const all = lines.join('\n');
      expect(lines.length).toBeGreaterThan(4);
      expect(all).toContain('weatherError');
      expect(all).not.toMatch(
        /41\.0[12]|28\.97|28\.98|40\.0[12]|29\.07|29\.08|"lat"|"lon"|location/,
      );
    });
  });

  // ---------------------------------------------------------------- 6.6 (K-1)
  describe('6.6 eşzamanlı rıza yazımı (K-1)', () => {
    it('aynı milisaniyede eşzamanlı istekler: olaylar tekil ve artan anlı, son olay GET /me ile aynı', async () => {
      // Saat sabit: bütün istekler aynı "şimdi"yi görür.
      const actions = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? 'GRANTED' : 'WITHDRAWN'));
      const results = await Promise.all(
        actions.map((action) =>
          call(h.app, 'PUT', '/api/v1/me/location-consent', me.token, {
            action,
            textVersion: LOCATION_CONSENT_TEXT_VERSION,
          }),
        ),
      );
      for (const r of results) expect(r.statusCode, r.body).toBe(200);
      const events = await prisma.locationConsentEvent.findMany({
        where: { userId: me.userId },
        orderBy: [{ createdAt: 'asc' }],
      });
      expect(events.length).toBeGreaterThan(0);
      const times = events.map((e) => e.createdAt.getTime());
      expect(new Set(times).size).toBe(times.length);
      for (let i = 1; i < events.length; i++) {
        // Aynı duruma art arda olay yazılmaz (oku-yaz kilit altında).
        expect(events[i]!.action).not.toBe(events[i - 1]!.action);
      }
      const me1 = meResponseSchema.parse(
        (await call(h.app, 'GET', '/api/v1/me', me.token)).json(),
      ).me;
      expect(me1.locationConsent.status).toBe(events.at(-1)!.action);
      expect(me1.locationConsent.updatedAt).toBe(events.at(-1)!.createdAt.toISOString());
    });
  });

  // ---------------------------------------------------------------- K-8
  describe('eşzamanlılık: "Bunu giydim", geri bildirim ve parça silme (K-8)', () => {
    const wearBody = (itemIds: string[]) => ({
      itemIds,
      activity: 'CASUAL',
      timeZone: TZ,
      conditions: WEATHER,
    });

    it('aynı kombine eşzamanlı "Bunu giydim" ve geri bildirim: 500 yok, tek kayıt, tek geri bildirim', async () => {
      const top = await tagged(me.userId, 'TOP');
      const bottom = await tagged(me.userId, 'BOTTOM');
      const shoe = await tagged(me.userId, 'SHOES');
      const ids = [top.id, bottom.id, shoe.id];
      const statuses: number[] = [];
      for (let round = 0; round < 5; round++) {
        const rs = await Promise.all([
          call(h.app, 'POST', '/api/v1/wear-logs', me.token, wearBody(ids)),
          call(h.app, 'PUT', '/api/v1/outfit-feedback', me.token, {
            itemIds: ids,
            verdict: 'LIKE',
          }),
          call(h.app, 'POST', '/api/v1/wear-logs', me.token, wearBody([...ids].reverse())),
          call(h.app, 'PUT', '/api/v1/outfit-feedback', me.token, {
            itemIds: ids,
            verdict: 'DISLIKE',
          }),
          call(h.app, 'POST', '/api/v1/wear-logs', me.token, wearBody(ids)),
        ]);
        for (const r of rs) expect([200, 201], r.body).toContain(r.statusCode);
        statuses.push(rs[0]!.statusCode, rs[2]!.statusCode, rs[4]!.statusCode);
        const logIds = new Set([rs[0], rs[2], rs[4]].map((r) => r!.json().wearLog.id));
        expect(logIds.size).toBe(1);
      }
      expect(statuses.filter((s) => s === 201)).toHaveLength(1);
      expect(await prisma.wearLog.count({ where: { userId: me.userId } })).toBe(1);
      expect(await prisma.wearLogItem.count()).toBe(3);
      const fb = await prisma.outfitFeedback.findMany({ include: { items: true } });
      expect(fb).toHaveLength(1);
      expect(fb[0]!.items).toHaveLength(3);
    });

    it('parça silme ile yarış: 500 yok; silinen parçaya kayıt kalmaz', async () => {
      for (let round = 0; round < 5; round++) {
        const top = await tagged(me.userId, 'TOP');
        const bottom = await tagged(me.userId, 'BOTTOM');
        const ids = [top.id, bottom.id];
        const [wear, fb, del] = await Promise.all([
          call(h.app, 'POST', '/api/v1/wear-logs', me.token, wearBody(ids)),
          call(h.app, 'PUT', '/api/v1/outfit-feedback', me.token, {
            itemIds: ids,
            verdict: 'LIKE',
          }),
          call(h.app, 'DELETE', `/api/v1/wardrobe/items/${top.id}`, me.token),
        ]);
        expect([200, 201, 404], wear!.body).toContain(wear!.statusCode);
        expect([200, 404], fb!.body).toContain(fb!.statusCode);
        expect(del!.statusCode, del!.body).toBe(204);
        expect(await prisma.wardrobeItem.count({ where: { id: top.id } })).toBe(0);
        expect(await prisma.wearLogItem.count({ where: { wardrobeItemId: top.id } })).toBe(0);
        expect(await prisma.outfitFeedbackItem.count({ where: { wardrobeItemId: top.id } })).toBe(
          0,
        );
        h.clock.advance(DAY_MS);
      }
    });
  });

  // ---------------------------------------------------------------- 6.5
  describe('6.5 PATCH /me/preferences', () => {
    const patch = (token: string, body: unknown) =>
      call(h.app, 'PATCH', '/api/v1/me/preferences', token, body);
    const getMe = async (token: string) =>
      meResponseSchema.parse((await call(h.app, 'GET', '/api/v1/me', token)).json()).me;

    it('(a) avatarId 14 → 200; GET /me aynı; (c) yalnız lastActivity avatarı korur; (f) 14 → 7', async () => {
      const r = await patch(me.token, { avatarId: 14 });
      expect(r.statusCode, r.body).toBe(200);
      expect(preferencesResponseSchema.parse(r.json()).preferences).toEqual({
        cityId: null,
        lastActivity: null,
        avatarId: 14,
      });
      expect((await getMe(me.token)).preferences.avatarId).toBe(14);
      const c = await patch(me.token, { lastActivity: 'SPORT' });
      expect(c.json().preferences).toEqual({ cityId: null, lastActivity: 'SPORT', avatarId: 14 });
      const f = await patch(me.token, { avatarId: 7 });
      expect(f.json().preferences.avatarId).toBe(7);
    });

    it('(b) satırsız kullanıcıda avatarId null; yalnız cityId satırı oluşturur; null = sil', async () => {
      expect((await getMe(me.token)).preferences).toEqual({
        cityId: null,
        lastActivity: null,
        avatarId: null,
      });
      const r = await patch(me.token, { cityId: ISTANBUL });
      expect(r.json().preferences).toEqual({
        cityId: ISTANBUL,
        lastActivity: null,
        avatarId: null,
      });
      const cleared = await patch(me.token, { cityId: null });
      expect(cleared.json().preferences.cityId).toBeNull();
      expect((await getMe(other.token)).preferences.cityId).toBeNull();
    });

    it('(d) geçersiz avatarId → 400, değer değişmez, ayrıntı değer içermez; (e) aynı istekteki cityId yazılmaz', async () => {
      await patch(me.token, { avatarId: 14 });
      for (const avatarId of [0, 21, 1.5, '14', null]) {
        const r = await patch(me.token, { avatarId });
        expect(r.statusCode).toBe(400);
        expect(r.json().error.code).toBe('VALIDATION_ERROR');
        expect(JSON.stringify(r.json().error.details)).not.toMatch(
          /"(0|21|1\.5|14)"|:\s*(21|1\.5)/,
        );
      }
      const e = await patch(me.token, { avatarId: 21, cityId: ISTANBUL });
      expect(e.statusCode).toBe(400);
      expect((await getMe(me.token)).preferences).toEqual({
        cityId: null,
        lastActivity: null,
        avatarId: 14,
      });
    });

    it('422 UNKNOWN_CITY; 400 fazladan alan; 401 oturumsuz', async () => {
      const unknown = await patch(me.token, { cityId: 1 });
      expect(unknown.statusCode).toBe(422);
      expect(unknown.json().error.code).toBe('UNKNOWN_CITY');
      expect((await patch(me.token, { theme: 'dark' })).statusCode).toBe(400);
      for (const cityId of [0, -5, 2_147_483_648, 1.5, '745044']) {
        const r = await patch(me.token, { cityId });
        expect(r.statusCode).toBe(400);
        expect(r.json().error.code).toBe('VALIDATION_ERROR');
      }
      expect((await call(h.app, 'PATCH', '/api/v1/me/preferences', null, {})).statusCode).toBe(401);
      expect(await prisma.userPreference.count()).toBe(0);
    });

    it('K1 K-3: boş istek {} → 200, değer değişmez (satır yoksa boş satır oluşur)', async () => {
      const empty = await patch(me.token, {});
      expect(empty.statusCode, empty.body).toBe(200);
      expect(empty.json().preferences).toEqual({
        cityId: null,
        lastActivity: null,
        avatarId: null,
      });
      await patch(me.token, { avatarId: 3, cityId: ISTANBUL });
      const again = await patch(me.token, {});
      expect(again.json().preferences).toEqual({
        cityId: ISTANBUL,
        lastActivity: null,
        avatarId: 3,
      });
    });

    it('(h) avatarı olmayan kullanıcı öneri alır; (i) avatar öneriyi değiştirmez', async () => {
      await wardrobe(me.userId);
      const none = await suggest(me.token);
      expect(none.statusCode, none.body).toBe(200);
      await patch(me.token, { avatarId: 1 });
      const male = await suggest(me.token);
      await patch(me.token, { avatarId: 11 });
      const female = await suggest(me.token);
      expect(female.json().outfits).toEqual(male.json().outfits);
      const mine = candidates.filter((c) => c.userId === me.userId);
      expect(mine).toHaveLength(3);
      expect(mine[2]).toEqual(mine[1]);
      expect(mine[1]!.ids.length).toBeGreaterThan(0);
      const withAvatar = await suggest(me.token, { avatarId: 1 });
      expect(withAvatar.statusCode).toBe(400);
    });
  });

  // ---------------------------------------------------------------- 11.1
  describe('11.1 POST /suggestions', () => {
    it('401 oturumsuz; 400 INVALID_TIME_ZONE; 400 eksik/yanlış alan', async () => {
      expect(
        (await call(h.app, 'POST', '/api/v1/suggestions', null, { activity: 'CASUAL' })).statusCode,
      ).toBe(401);
      const tz = await suggest(me.token, { timeZone: 'Mars/Olympus_Mons' });
      expect(tz.statusCode).toBe(400);
      expect(tz.json().error.code).toBe('INVALID_TIME_ZONE');
      expect((await suggest(me.token, { activity: 'PARTY' })).statusCode).toBe(400);
      expect(
        (
          await suggest(me.token, {
            conditions: { type: 'WEATHER', tempMaxC: 99, precipitation: false },
          })
        ).statusCode,
      ).toBe(400);
      expect((await suggest(me.token, { location: { lat: 41, lon: 29 } })).statusCode).toBe(400);
    });

    it('OK: 3 kombin, çeşitlilik, dış giyim (yağış), yan etkiler (son aktivite, gösterimler)', async () => {
      const w = await wardrobe(me.userId);
      await wardrobe(other.userId);
      const r = await suggest(me.token);
      expect(r.statusCode, r.body).toBe(200);
      const body = suggestionsResponseSchema.parse(r.json());
      expect(body).toMatchObject({
        status: 'OK',
        localDate: '2026-12-15',
        season: 'SPRING_AUTUMN',
        message: null,
        actions: [],
        canRelax: false,
      });
      expect(body.outfits).toHaveLength(3);
      const mains = body.outfits.map((o) =>
        o.items
          .filter((i) => i.slot === 'TOP' || i.slot === 'BOTTOM')
          .map((i) => i.itemId)
          .sort()
          .join(','),
      );
      expect(new Set(mains).size).toBe(3);
      const own = new Set(
        Object.values(w)
          .flat()
          .map((i) => i.id),
      );
      for (const o of body.outfits) {
        expect(o.items.map((i) => i.slot)).toEqual([
          'TOP',
          'BOTTOM',
          'OUTERWEAR',
          'SHOES',
          'ACCESSORY',
        ]);
        for (const i of o.items) expect(own.has(i.itemId)).toBe(true);
        expect(o.feedback).toBeNull();
        expect(o.wornToday).toBe(false);
        expect(o.notes).toEqual([]);
      }
      const prefs = await prisma.userPreference.findUniqueOrThrow({ where: { userId: me.userId } });
      expect(prefs.lastActivity).toBe('WORK_SCHOOL');
      const shown = await prisma.$queryRaw<{ key: string; local_date: string }[]>`
        SELECT encode(outfit_key, 'hex') AS key, local_date::text FROM outfit_impressions
         WHERE user_id = ${me.userId}::uuid`;
      expect(shown.map((s) => s.key).sort()).toEqual(body.outfits.map((o) => o.outfitKey).sort());
      expect(new Set(shown.map((s) => s.local_date))).toEqual(new Set(['2026-12-15']));
    });

    it('INITIAL aynı gün aynı girdiyle aynı kümeyi verir; MANUAL mevsim; sıcakta dış giyim yok', async () => {
      await wardrobe(me.userId);
      const a = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      const b = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      expect(b.outfits.map((o) => o.outfitKey)).toEqual(a.outfits.map((o) => o.outfitKey));
      const manual = suggestionsResponseSchema.parse(
        (await suggest(me.token, { conditions: { type: 'MANUAL', season: 'SUMMER' } })).json(),
      );
      expect(manual.season).toBe('SUMMER');
      for (const o of manual.outfits) expect(o.items.map((i) => i.slot)).not.toContain('OUTERWEAR');
      const warm = suggestionsResponseSchema.parse(
        (
          await suggest(me.token, {
            conditions: { type: 'WEATHER', tempMaxC: 25, precipitation: false },
          })
        ).json(),
      );
      expect(warm.season).toBe('SUMMER');
      for (const o of warm.outfits) expect(o.items.map((i) => i.slot)).not.toContain('OUTERWEAR');
    });

    it('kirli ve etiketsiz parça öneriye girmez; ayakkabı yoksa NO_SHOES', async () => {
      const top = await tagged(me.userId, 'TOP');
      const dirtyTop = await tagged(me.userId, 'TOP', { isDirty: true });
      const bottom = await tagged(me.userId, 'BOTTOM');
      await insertItem(prisma, me.userId);
      const r = suggestionsResponseSchema.parse(
        (
          await suggest(me.token, {
            conditions: { type: 'WEATHER', tempMaxC: 20, precipitation: false },
          })
        ).json(),
      );
      expect(r.status).toBe('SINGLE');
      expect(r.actions).toEqual(['ADD_ITEMS', 'SHOW_DIRTY']);
      expect(r.outfits[0]!.items.map((i) => i.itemId).sort()).toEqual([top.id, bottom.id].sort());
      expect(r.outfits[0]!.notes).toEqual(['NO_SHOES']);
      expect(candidates.at(-1)!.ids).not.toContain(dirtyTop.id);
    });

    it('(a) yalnız PROCESSING ve FAILED parça → EMPTY_WARDROBE', async () => {
      await insertItem(prisma, me.userId, { status: 'PROCESSING' });
      await insertItem(prisma, me.userId, { status: 'FAILED' });
      const r = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      expect(r).toMatchObject({
        status: 'EMPTY_WARDROBE',
        outfits: [],
        actions: ['UPLOAD_WARDROBE'],
      });
      expect(r.message).not.toBeNull();
    });

    it('(b) bütün READY parçalar etiketsiz → INSUFFICIENT, TAG_ITEMS + ADD_ITEMS', async () => {
      for (let i = 0; i < 4; i++) await insertItem(prisma, me.userId);
      const r = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      expect(r).toMatchObject({
        status: 'INSUFFICIENT',
        actions: ['TAG_ITEMS', 'ADD_ITEMS'],
        message: '4 parçan etiket bekliyor. Etiketlediğin parçalarla kombin önerebiliriz.',
      });
    });

    it('(c) etiketsiz READY + kirli üst → TAG_ITEMS, ADD_ITEMS, SHOW_DIRTY; (d) yalnız PROCESSING etiketsiz → TAG_ITEMS yok', async () => {
      await tagged(me.userId, 'TOP', { isDirty: true });
      await tagged(me.userId, 'BOTTOM');
      await insertItem(prisma, me.userId);
      const c = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      expect(c.status).toBe('INSUFFICIENT');
      expect(c.actions).toEqual(['TAG_ITEMS', 'ADD_ITEMS', 'SHOW_DIRTY']);

      await tagged(other.userId, 'TOP', { isDirty: true });
      await tagged(other.userId, 'BOTTOM');
      await insertItem(prisma, other.userId, { status: 'PROCESSING' });
      const d = suggestionsResponseSchema.parse((await suggest(other.token)).json());
      expect(d.status).toBe('INSUFFICIENT');
      expect(d.actions).toEqual(['ADD_ITEMS', 'SHOW_DIRTY']);
      expect(d.message).toBe('Bu hava için temiz bir üstün yok. Kirli 1 üstün var.');
    });

    it('(e) başka kullanıcının etiketsiz parçası TAG_ITEMS doğurmaz; canRelax mevsim yüzündense', async () => {
      await insertItem(prisma, other.userId);
      await tagged(me.userId, 'TOP', { seasons: ['SUMMER'] });
      await tagged(me.userId, 'BOTTOM');
      const r = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      expect(r).toMatchObject({ status: 'INSUFFICIENT', actions: ['ADD_ITEMS'], canRelax: true });
      const relaxed = suggestionsResponseSchema.parse(
        (await suggest(me.token, { relaxRules: true })).json(),
      );
      expect(relaxed.status).toBe('SINGLE');
    });

    it('"Beğenmedim": INITIAL 10 çağrının hiçbirinde yok, yerine yeni aday; ignoreDislikes gösterir; MORE gösterilenleri dışlar', async () => {
      await wardrobe(me.userId);
      const first = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      const disliked = first.outfits[1]!;
      h.clock.advance(60_000);
      const fb = await call(h.app, 'PUT', '/api/v1/outfit-feedback', me.token, {
        itemIds: disliked.items.map((i) => i.itemId),
        verdict: 'DISLIKE',
      });
      expect(fb.statusCode, fb.body).toBe(200);
      expect(fb.json().outfitKey).toBe(disliked.outfitKey);
      const firstKeys = new Set(first.outfits.map((o) => o.outfitKey));
      let previous: string[] | null = null;
      for (let i = 0; i < 10; i++) {
        h.clock.advance(60_000);
        const r = suggestionsResponseSchema.parse((await suggest(me.token)).json());
        const keys = r.outfits.map((o) => o.outfitKey);
        expect(keys).toHaveLength(3);
        expect(keys).not.toContain(disliked.outfitKey);
        expect(keys.slice(0, 2)).toEqual([
          first.outfits[0]!.outfitKey,
          first.outfits[2]!.outfitKey,
        ]);
        // Yedek, ilk açılışta gösterilmemiş bir kombindir ve sonraki açılışlarda aynı kalır.
        expect(firstKeys.has(keys[2]!)).toBe(false);
        if (previous) expect(keys).toEqual(previous);
        previous = keys;
      }
      const ignored = suggestionsResponseSchema.parse(
        (await suggest(me.token, { ignoreDislikes: true })).json(),
      );
      const shownDisliked = ignored.outfits.find((o) => o.outfitKey === disliked.outfitKey);
      expect(shownDisliked?.feedback).toBe('DISLIKE');

      const shownToday = new Set(
        (
          await prisma.$queryRaw<{ key: string }[]>`
            SELECT encode(outfit_key, 'hex') AS key FROM outfit_impressions WHERE user_id = ${me.userId}::uuid`
        ).map((s) => s.key),
      );
      const more = suggestionsResponseSchema.parse(
        (await suggest(me.token, { mode: 'MORE' })).json(),
      );
      for (const o of more.outfits) expect(shownToday.has(o.outfitKey)).toBe(false);
    });

    it('Ö-1: aynı gün iki ardışık "Beğenmedim": önceki yedek kalır (4 üst + 1 alt → [C, D] OK); MORE tek kombinde OK', async () => {
      for (let i = 0; i < 4; i++) await tagged(me.userId, 'TOP');
      await tagged(me.userId, 'BOTTOM');
      const dislike = (o: { items: { itemId: string }[] }) =>
        call(h.app, 'PUT', '/api/v1/outfit-feedback', me.token, {
          itemIds: o.items.map((i) => i.itemId),
          verdict: 'DISLIKE',
        });
      const first = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      expect(first.status).toBe('OK');
      const [a, b, c] = first.outfits;
      h.clock.advance(60_000);
      expect((await dislike(a!)).statusCode).toBe(200);
      h.clock.advance(60_000);
      const afterA = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      const d = afterA.outfits[2]!;
      expect(afterA.outfits.map((o) => o.outfitKey)).toEqual([
        b!.outfitKey,
        c!.outfitKey,
        d.outfitKey,
      ]);
      h.clock.advance(60_000);
      expect((await dislike(b!)).statusCode).toBe(200);
      for (let i = 0; i < 3; i++) {
        h.clock.advance(60_000);
        const r = suggestionsResponseSchema.parse((await suggest(me.token)).json());
        expect(r.status).toBe('OK');
        expect(r.outfits.map((o) => o.outfitKey)).toEqual([c!.outfitKey, d.outfitKey]);
        expect(r.message).toBeNull();
      }
      // Ekranda C ve D varken D'ye de "Beğenmedim": C kalır; yeni kombin kalmadığı için SINGLE.
      h.clock.advance(60_000);
      expect((await dislike(d)).statusCode).toBe(200);
      h.clock.advance(60_000);
      const afterD = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      expect(afterD.outfits.map((o) => o.outfitKey)).toEqual([c!.outfitKey]);
    });

    it('K-1: MORE tek yeni kombin bulunca OK (SINGLE değil), sonra NO_MORE', async () => {
      for (let i = 0; i < 4; i++) await tagged(me.userId, 'TOP');
      await tagged(me.userId, 'BOTTOM');
      const first = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      expect(first.outfits).toHaveLength(3);
      const more = suggestionsResponseSchema.parse(
        (await suggest(me.token, { mode: 'MORE' })).json(),
      );
      expect(more).toMatchObject({ status: 'OK', message: null, actions: [] });
      expect(more.outfits).toHaveLength(1);
      const done = suggestionsResponseSchema.parse(
        (await suggest(me.token, { mode: 'MORE' })).json(),
      );
      expect(done.status).toBe('NO_MORE');
    });

    it('"Beğenmedim" 30 gün sürer; LIKE feedback alanında görünür; wornToday', async () => {
      await wardrobe(me.userId);
      const first = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      const [a, b] = first.outfits;
      await call(h.app, 'PUT', '/api/v1/outfit-feedback', me.token, {
        itemIds: a!.items.map((i) => i.itemId),
        verdict: 'LIKE',
      });
      await call(h.app, 'PUT', '/api/v1/outfit-feedback', me.token, {
        itemIds: b!.items.map((i) => i.itemId),
        verdict: 'DISLIKE',
      });
      const worn = await call(h.app, 'POST', '/api/v1/wear-logs', me.token, {
        itemIds: a!.items.map((i) => i.itemId),
        activity: 'WORK_SCHOOL',
        timeZone: TZ,
        conditions: WEATHER,
      });
      expect(worn.statusCode, worn.body).toBe(201);
      const again = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      const liked = again.outfits.find((o) => o.outfitKey === a!.outfitKey)!;
      expect(liked.feedback).toBe('LIKE');
      expect(liked.wornToday).toBe(true);

      h.clock.advance(29 * DAY_MS);
      const during = suggestionsResponseSchema.parse(
        (await suggest(me.token, { mode: 'MORE' })).json(),
      );
      expect(during.outfits.map((o) => o.outfitKey)).not.toContain(b!.outfitKey);
      h.clock.advance(DAY_MS + 60_000);
      const keys = new Set<string>();
      for (let i = 0; i < 6; i++) {
        const r = suggestionsResponseSchema.parse(
          (await suggest(me.token, { mode: 'MORE' })).json(),
        );
        for (const o of r.outfits) {
          keys.add(o.outfitKey);
          // Kilidi dolan kayıt motora girmez ama kartın `feedback` alanı kaydı gösterir (K-2).
          if (o.outfitKey === b!.outfitKey) expect(o.feedback).toBe('DISLIKE');
        }
        if (r.outfits.length === 0) break;
      }
      expect(keys.has(b!.outfitKey)).toBe(true);
    });

    it('ALL_DISLIKED: tek kombin beğenilmedi → SHOW_DISLIKED; MORE kalmayınca NO_MORE', async () => {
      const top = await tagged(me.userId, 'TOP');
      const bottom = await tagged(me.userId, 'BOTTOM');
      await call(h.app, 'PUT', '/api/v1/outfit-feedback', me.token, {
        itemIds: [top.id, bottom.id],
        verdict: 'DISLIKE',
      });
      const r = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      expect(r).toMatchObject({ status: 'ALL_DISLIKED', actions: ['ADD_ITEMS', 'SHOW_DISLIKED'] });
      await call(h.app, 'DELETE', `/api/v1/outfit-feedback/${keyOf([top, bottom])}`, me.token);
      const ok = suggestionsResponseSchema.parse((await suggest(me.token)).json());
      expect(ok.status).toBe('SINGLE');
      const more = suggestionsResponseSchema.parse(
        (await suggest(me.token, { mode: 'MORE' })).json(),
      );
      expect(more).toMatchObject({ status: 'NO_MORE', outfits: [], actions: [] });
    });
  });

  // ---------------------------------------------------------------- 11.2-11.4
  describe('11.2-11.4 geri bildirim', () => {
    const put = (token: string, body: unknown) =>
      call(h.app, 'PUT', '/api/v1/outfit-feedback', token, body);

    it('PUT: anahtar aksesuarsız hesaplanır; parçalar kaydedilir; aynı karar updated_at’i uzatmaz', async () => {
      const w = await wardrobe(me.userId);
      const ids = [w.tops[0]!, w.bottoms[0]!, w.shoes[0]!, w.accessory];
      const r = await put(me.token, { itemIds: ids.map((i) => i.id), verdict: 'LIKE' });
      expect(r.statusCode, r.body).toBe(200);
      const body = outfitFeedbackResponseSchema.parse(r.json());
      expect(body).toEqual({ outfitKey: keyOf(ids.slice(0, 3)), verdict: 'LIKE' });
      const row = await prisma.outfitFeedback.findFirstOrThrow({
        where: { userId: me.userId },
        include: { items: true },
      });
      expect(row.items.map((i) => i.wardrobeItemId).sort()).toEqual(ids.map((i) => i.id).sort());
      h.clock.advance(HOUR_MS);
      await put(me.token, { itemIds: ids.map((i) => i.id), verdict: 'LIKE' });
      const same = await prisma.outfitFeedback.findFirstOrThrow({ where: { userId: me.userId } });
      expect(same.updatedAt).toEqual(row.updatedAt);
      // Aksesuarsız aynı kombin aynı kayıttır; karar değişince updated_at değişir.
      await put(me.token, { itemIds: ids.slice(0, 3).map((i) => i.id), verdict: 'DISLIKE' });
      const rows = await prisma.outfitFeedback.findMany({
        where: { userId: me.userId },
        include: { items: true },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.verdict).toBe('DISLIKE');
      expect(rows[0]!.updatedAt.getTime()).toBe(h.clock.now().getTime());
      expect(rows[0]!.items).toHaveLength(3);
    });

    it('404 başkasının veya olmayan parça; 422 geçersiz bileşim / tekrar; 422 ITEM_NOT_READY; 400; 401', async () => {
      const top = await tagged(me.userId, 'TOP');
      const top2 = await tagged(me.userId, 'TOP');
      const bottom = await tagged(me.userId, 'BOTTOM');
      const othersBottom = await tagged(other.userId, 'BOTTOM');
      const processing = await insertItem(prisma, me.userId, { status: 'PROCESSING' });
      const untagged = await insertItem(prisma, me.userId);

      const expectCode = async (body: unknown, status: number, code: string) => {
        const r = await put(me.token, body);
        expect(r.statusCode, JSON.stringify(body)).toBe(status);
        expect(r.json().error.code).toBe(code);
      };
      await expectCode({ itemIds: [top.id, othersBottom.id], verdict: 'LIKE' }, 404, 'NOT_FOUND');
      await expectCode(
        { itemIds: [top.id, '00000000-0000-4000-8000-000000000000'], verdict: 'LIKE' },
        404,
        'NOT_FOUND',
      );
      await expectCode(
        { itemIds: [top.id, top2.id, bottom.id], verdict: 'LIKE' },
        422,
        'INVALID_OUTFIT',
      );
      await expectCode(
        { itemIds: [top.id, top.id, bottom.id], verdict: 'LIKE' },
        422,
        'INVALID_OUTFIT',
      );
      await expectCode({ itemIds: [top.id], verdict: 'LIKE' }, 422, 'INVALID_OUTFIT');
      await expectCode(
        { itemIds: [top.id, bottom.id, untagged.id], verdict: 'LIKE' },
        422,
        'INVALID_OUTFIT',
      );
      await expectCode(
        { itemIds: [top.id, processing.id], verdict: 'LIKE' },
        422,
        'ITEM_NOT_READY',
      );
      await expectCode({ itemIds: [top.id, bottom.id], verdict: 'MEH' }, 400, 'VALIDATION_ERROR');
      await expectCode({ itemIds: ['x'], verdict: 'LIKE' }, 400, 'VALIDATION_ERROR');
      await expectCode({ itemIds: [], verdict: 'LIKE' }, 400, 'VALIDATION_ERROR');
      expect(
        (await put(other.token, { itemIds: [top.id, bottom.id], verdict: 'LIKE' })).statusCode,
      ).toBe(404);
      expect(
        (
          await call(h.app, 'PUT', '/api/v1/outfit-feedback', null, {
            itemIds: [top.id],
            verdict: 'LIKE',
          })
        ).statusCode,
      ).toBe(401);
      expect(await prisma.outfitFeedback.count()).toBe(0);
    });

    it('DELETE: 204 (yoksa da); 64 hex değilse 404; başkasının kaydı silinmez', async () => {
      const top = await tagged(me.userId, 'TOP');
      const bottom = await tagged(me.userId, 'BOTTOM');
      const key = keyOf([top, bottom]);
      await put(me.token, { itemIds: [top.id, bottom.id], verdict: 'LIKE' });
      // "Gövde yok" (1.5): dolu gövde 400, kayıt kalır.
      const withBody = await call(h.app, 'DELETE', `/api/v1/outfit-feedback/${key}`, me.token, {
        x: 1,
      });
      expect(withBody.statusCode).toBe(400);
      expect(withBody.json().error.code).toBe('VALIDATION_ERROR');
      expect(await prisma.outfitFeedback.count()).toBe(1);
      const byOther = await call(h.app, 'DELETE', `/api/v1/outfit-feedback/${key}`, other.token);
      expect(byOther.statusCode).toBe(204);
      expect(await prisma.outfitFeedback.count()).toBe(1);
      expect(
        (await call(h.app, 'DELETE', `/api/v1/outfit-feedback/${key}`, me.token)).statusCode,
      ).toBe(204);
      expect(await prisma.outfitFeedback.count()).toBe(0);
      expect(
        (await call(h.app, 'DELETE', `/api/v1/outfit-feedback/${key}`, me.token)).statusCode,
      ).toBe(204);
      for (const bad of ['abc', key.toUpperCase(), `${key}0`]) {
        expect(
          (await call(h.app, 'DELETE', `/api/v1/outfit-feedback/${bad}`, me.token)).statusCode,
        ).toBe(404);
      }
      expect((await call(h.app, 'DELETE', `/api/v1/outfit-feedback/${key}`, null)).statusCode).toBe(
        401,
      );
    });

    it('GET liked: yalnız kendi LIKE kayıtları, en yeniden eskiye, imleçle sayfalı', async () => {
      const w = await wardrobe(me.userId);
      const combos = [
        [w.tops[0]!, w.bottoms[0]!],
        [w.tops[1]!, w.bottoms[0]!, w.shoes[0]!],
        [w.tops[2]!, w.bottoms[1]!, w.accessory],
        [w.tops[0]!, w.bottoms[1]!],
      ];
      for (const [i, combo] of combos.entries()) {
        await put(me.token, {
          itemIds: combo.map((c) => c.id),
          verdict: i === 3 ? 'DISLIKE' : 'LIKE',
        });
        h.clock.advance(60_000);
      }
      const p1 = await call(h.app, 'GET', '/api/v1/outfit-feedback/liked?limit=2', me.token);
      expect(p1.statusCode, p1.body).toBe(200);
      const page1 = likedOutfitsResponseSchema.parse(p1.json());
      expect(page1.items.map((i) => i.outfitKey)).toEqual([keyOf(combos[2]!), keyOf(combos[1]!)]);
      expect(page1.items[0]!.items.map((i) => i.slot)).toEqual(['TOP', 'BOTTOM', 'ACCESSORY']);
      expect(page1.nextCursor).not.toBeNull();
      const p2 = likedOutfitsResponseSchema.parse(
        (
          await call(
            h.app,
            'GET',
            `/api/v1/outfit-feedback/liked?limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`,
            me.token,
          )
        ).json(),
      );
      expect(p2.items.map((i) => i.outfitKey)).toEqual([keyOf(combos[0]!)]);
      expect(p2.nextCursor).toBeNull();
      const others = likedOutfitsResponseSchema.parse(
        (await call(h.app, 'GET', '/api/v1/outfit-feedback/liked', other.token)).json(),
      );
      expect(others.items).toEqual([]);
      const bad = await call(h.app, 'GET', '/api/v1/outfit-feedback/liked?cursor=bozuk', me.token);
      expect(bad.statusCode).toBe(400);
      expect((await call(h.app, 'GET', '/api/v1/outfit-feedback/liked', null)).statusCode).toBe(
        401,
      );
    });
  });

  // ---------------------------------------------------------------- 12.1-12.2
  describe('12.1-12.2 Giydiklerim', () => {
    const wear = (token: string, itemIds: string[], extra: Record<string, unknown> = {}) =>
      call(h.app, 'POST', '/api/v1/wear-logs', token, {
        itemIds,
        activity: 'WORK_SCHOOL',
        timeZone: TZ,
        conditions: WEATHER,
        ...extra,
      });

    it('201 yeni kayıt; aynı gün aynı kombin 200 aynı kayıt; kirli parça engel değil; ertesi gün yeni kayıt', async () => {
      const top = await tagged(me.userId, 'TOP', { isDirty: true });
      const bottom = await tagged(me.userId, 'BOTTOM');
      const shoe = await tagged(me.userId, 'SHOES');
      const first = await wear(me.token, [top.id, bottom.id, shoe.id]);
      expect(first.statusCode, first.body).toBe(201);
      const log = wearLogResponseSchema.parse(first.json()).wearLog;
      expect(log).toMatchObject({
        localDate: '2026-12-15',
        activity: 'WORK_SCHOOL',
        conditions: WEATHER,
        outfitKey: keyOf([top, bottom, shoe]),
        share: null,
        createdAt: NOW.toISOString(),
      });
      expect(log.items.map((i) => [i.itemId, i.slot])).toEqual([
        [top.id, 'TOP'],
        [bottom.id, 'BOTTOM'],
        [shoe.id, 'SHOES'],
      ]);
      const again = await wear(me.token, [shoe.id, bottom.id, top.id], {
        activity: 'SPORT',
        conditions: { type: 'MANUAL', season: 'WINTER' },
      });
      expect(again.statusCode).toBe(200);
      expect(again.json().wearLog).toEqual(log);
      h.clock.advance(DAY_MS);
      const next = await wear(me.token, [top.id, bottom.id], {
        conditions: { type: 'MANUAL', season: 'WINTER' },
      });
      expect(next.statusCode).toBe(201);
      expect(next.json().wearLog).toMatchObject({
        localDate: '2026-12-16',
        conditions: { type: 'MANUAL', season: 'WINTER' },
      });
      expect(await prisma.wearLog.count({ where: { userId: me.userId } })).toBe(2);
    });

    it('404 başkasının parçası; 422 geçersiz kombin; 400 saat dilimi ve gövde; 401', async () => {
      const top = await tagged(me.userId, 'TOP');
      const bottom = await tagged(me.userId, 'BOTTOM');
      const theirs = await tagged(other.userId, 'BOTTOM');
      expect((await wear(me.token, [top.id, theirs.id])).statusCode).toBe(404);
      expect((await wear(other.token, [top.id, bottom.id])).statusCode).toBe(404);
      const invalid = await wear(me.token, [top.id]);
      expect(invalid.statusCode).toBe(422);
      expect(invalid.json().error.code).toBe('INVALID_OUTFIT');
      const tz = await wear(me.token, [top.id, bottom.id], { timeZone: 'Mars/Olympus_Mons' });
      expect(tz.json().error.code).toBe('INVALID_TIME_ZONE');
      expect((await wear(me.token, [top.id, bottom.id], { shareNow: true })).statusCode).toBe(400);
      expect((await call(h.app, 'POST', '/api/v1/wear-logs', null, {})).statusCode).toBe(401);
      expect(await prisma.wearLog.count()).toBe(0);
    });

    it('GET: yalnız kendi kayıtları, en yeniden eskiye, sayfalı; silinen parça görünmez; FAILED paylaşım döner', async () => {
      const tops = [await tagged(me.userId, 'TOP'), await tagged(me.userId, 'TOP')];
      const bottom = await tagged(me.userId, 'BOTTOM');
      const ids: string[] = [];
      for (const top of [...tops, tops[0]!]) {
        const r = await wear(me.token, [top.id, bottom.id]);
        expect(r.statusCode).toBeLessThan(202);
        ids.push(r.json().wearLog.id);
        h.clock.advance(DAY_MS);
      }
      await prisma.share.create({
        data: {
          authorId: me.userId,
          clientRequestId: '11111111-1111-4111-8111-111111111111',
          wearLogId: ids[0]!,
          activity: 'WORK_SCHOOL',
          tempMaxC: 13.8,
          precipitation: true,
          status: 'FAILED',
        },
      });
      await prisma.wardrobeItem.delete({ where: { id: tops[1]!.id } });

      const p1 = await call(h.app, 'GET', '/api/v1/wear-logs?limit=2', me.token);
      expect(p1.statusCode, p1.body).toBe(200);
      const page1 = wearLogsResponseSchema.parse(p1.json());
      expect(page1.items.map((l) => l.id)).toEqual([ids[2], ids[1]]);
      expect(page1.items[1]!.items.map((i) => i.itemId)).toEqual([bottom.id]);
      const p2 = wearLogsResponseSchema.parse(
        (
          await call(
            h.app,
            'GET',
            `/api/v1/wear-logs?limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`,
            me.token,
          )
        ).json(),
      );
      expect(p2.items.map((l) => l.id)).toEqual([ids[0]]);
      expect(p2.items[0]!.share).toMatchObject({ status: 'FAILED' });
      expect(p2.nextCursor).toBeNull();
      const theirs = wearLogsResponseSchema.parse(
        (await call(h.app, 'GET', '/api/v1/wear-logs', other.token)).json(),
      );
      expect(theirs.items).toEqual([]);
      expect((await call(h.app, 'GET', '/api/v1/wear-logs?limit=0', me.token)).statusCode).toBe(
        400,
      );
      expect(
        (await call(h.app, 'GET', '/api/v1/wear-logs?cursor=bozuk', me.token)).statusCode,
      ).toBe(400);
      expect((await call(h.app, 'GET', '/api/v1/wear-logs', null)).statusCode).toBe(401);
    });
  });
});
