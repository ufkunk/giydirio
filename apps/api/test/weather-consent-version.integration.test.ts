// 10.1 test (b): son olay GRANTED ama eski metin sürümüne verilmiş → 403 LOCATION_CONSENT_REQUIRED,
// koordinat servise gitmez; aynı kullanıcı şehirle 200 alır. Güncel sürüm 2'dir (KOMBIN-HAVA-01
// rev. 16.23, karar 56: konum ~2 km); sürüm 1'e verilmiş rızalar yeniden rıza ister.
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { LOCATION_CONSENT_TEXT_VERSION } from '../src/legal/documents.ts';
import { buildAuthApp, nextIp, registerAndVerify, type AuthHarness } from './auth-helpers.ts';
import { FakeClock, K6_TABLES, createTestPrisma, describeDb, truncate } from './helpers.ts';
import { fakeUpstream, istanbulForecast, type FakeUpstream } from './weather-helpers.ts';

describeDb('10.1 konum rızasının metin sürümü (Postgres, K6)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  let upstream: FakeUpstream;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K6_TABLES);
    upstream = fakeUpstream(istanbulForecast());
    h = await buildAuthApp(prisma, {
      clock: new FakeClock(new Date('2026-12-15T09:10:00.000Z')),
      weatherUpstream: upstream,
    });
  });
  afterEach(async () => {
    await h.app.close();
  });

  const weather = (token: string, body: unknown) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/weather',
      payload: body as object,
      headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': nextIp() },
    });

  it('(b) GRANTED ama eski sürüm → 403; (e) aynı kullanıcı şehirle 200; güncel sürüme rıza → 200', async () => {
    expect(LOCATION_CONSENT_TEXT_VERSION).toBe(2);
    const me = await registerAndVerify(h);
    await prisma.locationConsentEvent.create({
      data: { userId: me.userId, action: 'GRANTED', textVersion: 1, createdAt: h.clock.now() },
    });
    const old = await weather(me.token, {
      location: { lat: 41.0123, lon: 28.9789 },
      timeZone: 'UTC',
    });
    expect(old.statusCode).toBe(403);
    expect(old.json().error.code).toBe('LOCATION_CONSENT_REQUIRED');
    expect(old.body).not.toMatch(/41\.01|28\.97/);
    expect(upstream.calls).toHaveLength(0);

    const city = await weather(me.token, { cityId: 745044, timeZone: 'UTC' });
    expect(city.statusCode).toBe(200);

    h.clock.advance(1000);
    const put = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/me/location-consent',
      payload: { action: 'GRANTED', textVersion: 2 },
      headers: { authorization: `Bearer ${me.token}`, 'x-forwarded-for': nextIp() },
    });
    expect(put.statusCode, put.body).toBe(200);
    const fresh = await weather(me.token, {
      location: { lat: 41.0123, lon: 28.9789 },
      timeZone: 'UTC',
    });
    expect(fresh.statusCode).toBe(200);
    expect(upstream.calls.at(-1)).toEqual({ lat: 41.02, lon: 28.98 });
  });
});
