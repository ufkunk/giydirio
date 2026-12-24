// 17.1 `POST /api/v1/client-errors` gerçek Postgres ile: kayıt, maskeleme, kimliksizlik, 1 saatlik
// tekrar sayacı, 20.000 satır yazma tavanı, 10.000 satır kırpma, IP saatlik sınırı ve panel sayacı.
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { CLIENT_ERROR_LIMITS, trimClientErrors } from '../src/client-errors/store.ts';
import type { PrismaClient } from '../src/db.ts';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../src/lib/clock.ts';
import { PgRateLimitStore } from '../src/rate-limit/store.ts';
import { FakeClock, buildTestApp, createTestPrisma, describeDb, truncate } from './helpers.ts';

const TOKEN = 'q3Xv9_Lr2mT8bN4kP0sW6yZ1cF5hJ7dA2eG9uI3oK8l';
const USER_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

const BODY = {
  message: 'TypeError: ayse@ornek.com için 482913 kodu',
  stack: `at render (app/feed.tsx:120:14)\nat send (Bearer ${TOKEN})\nuser ${USER_ID}`,
  appVersion: '1.0.3',
  osVersion: 'iOS 17.5',
  screen: 'feed/index',
};

describeDb('POST /api/v1/client-errors (Postgres)', () => {
  let prisma: PrismaClient;
  let app: FastifyInstance;
  let clock: FakeClock;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma);
    clock = new FakeClock(new Date('2026-12-14T10:15:00.000Z'));
    app = await buildTestApp({ prisma, clock, rateLimitStore: new PgRateLimitStore(prisma) });
  });
  afterEach(async () => {
    await app.close();
  });

  const post = (payload: object, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: '/api/v1/client-errors', payload, headers });

  async function rows() {
    return prisma.clientError.findMany({ orderBy: { firstSeenAt: 'asc' } });
  }

  it('204; maskelenmiş yazılır, jeton/kurulum kimliği/kullanıcı/IP kayda girmez', async () => {
    const res = await post(BODY, {
      authorization: `Bearer ${TOKEN}`,
      'x-install-id': '6b1f8a52-3c4d-4e5f-9a0b-1c2d3e4f5a6b',
      'x-forwarded-for': '203.0.113.7',
    });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe('');
    const [row, ...rest] = await rows();
    expect(rest).toHaveLength(0);
    expect(row).toMatchObject({
      message: 'TypeError: [e-posta] için [sayı] kodu',
      stack: 'at render (app/feed.tsx:120:14)\nat send (Bearer [gizli]\nuser [kimlik]',
      appVersion: '1.0.3',
      osVersion: 'iOS 17.5',
      screen: 'feed/index',
      occurrenceCount: 1,
    });
    const all = JSON.stringify(await prisma.$queryRaw`SELECT * FROM client_errors`, (_k, v) =>
      typeof v === 'bigint' ? String(v) : v,
    );
    for (const secret of [TOKEN, USER_ID, 'ayse@ornek.com', '203.0.113.7', '6b1f8a52']) {
      expect(all).not.toContain(secret);
    }
  });

  it('aynı hata 1 saat içinde tekrar gelirse yalnız sayaç artar; sonra yeni satır', async () => {
    expect((await post(BODY)).statusCode).toBe(204);
    clock.advance(30 * MINUTE_MS);
    expect((await post(BODY)).statusCode).toBe(204);
    let list = await rows();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ occurrenceCount: 2, lastSeenAt: clock.now() });
    clock.advance(HOUR_MS);
    expect((await post(BODY)).statusCode).toBe(204);
    list = await rows();
    expect(list.map((r) => r.occurrenceCount)).toEqual([2, 1]);
  });

  it('eşzamanlı aynı hata tek satır yazar (danışma kilidi, K1)', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => post(BODY, { 'x-forwarded-for': `203.0.113.${i + 1}` })),
    );
    expect(results.map((r) => r.statusCode)).toEqual(Array(8).fill(204));
    const list = await rows();
    expect(list).toHaveLength(1);
    expect(list[0]?.occurrenceCount).toBe(8);
  });

  it('NUL ve diğer kontrol karakterleri 500 yerine U+FFFD ile yazılır (Ö2)', async () => {
    const res = await post({
      ...BODY,
      message: 'kötü\u0000mesaj\u0007',
      stack: 'at a (x.ts:1:2)\n\u0000\tat b\ud800',
      osVersion: 'iOS\u000017',
    });
    expect(res.statusCode).toBe(204);
    const [row] = await rows();
    expect(row).toMatchObject({
      message: 'kötü�mesaj�',
      stack: 'at a (x.ts:1:2)\n�\tat b�',
      osVersion: 'iOS�17',
    });
  });

  it('tablo 20.000 satırı geçmişse yeni kayıt yazılmaz, yanıt yine 204', async () => {
    await prisma.$executeRaw`
      INSERT INTO client_errors (fingerprint, message, app_version, os_version, screen, first_seen_at, last_seen_at)
      SELECT sha256(i::text::bytea), 'eski', '1.0.0', 'x', 'a', ${clock.now()}, ${clock.now()}
        FROM generate_series(1, ${CLIENT_ERROR_LIMITS.writeCap + 1}) AS i`;
    expect((await post(BODY)).statusCode).toBe(204);
    const [row] = await prisma.$queryRaw<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM client_errors`;
    expect(row?.n).toBe(CLIENT_ERROR_LIMITS.writeCap + 1);
  });

  it('saatlik kırpma: 30 günden eskiler ve en yeni 10.000 dışındakiler silinir', async () => {
    const now = clock.now();
    await prisma.$executeRaw`
      INSERT INTO client_errors (fingerprint, message, app_version, os_version, screen, first_seen_at, last_seen_at)
      SELECT sha256(i::text::bytea), 'k', '1.0.0', 'x', 'a',
             ${now}::timestamptz - make_interval(secs => i), ${now}
        FROM generate_series(1, 10005) AS i`;
    await prisma.$executeRaw`
      INSERT INTO client_errors (fingerprint, message, app_version, os_version, screen, first_seen_at, last_seen_at)
      VALUES (sha256('eski'::bytea), 'eski', '1.0.0', 'x', 'a',
              ${new Date(now.getTime() - 31 * DAY_MS)}, ${now})`;
    const result = await trimClientErrors(prisma, now);
    expect(result).toEqual({ expired: 1, overflow: 5 });
    const [row] = await prisma.$queryRaw<{ n: number; oldest: Date }[]>`
      SELECT count(*)::int AS n, min(first_seen_at) AS oldest FROM client_errors`;
    expect(row?.n).toBe(CLIENT_ERROR_LIMITS.keepRows);
    expect(row?.oldest).toEqual(new Date(now.getTime() - 10_000 * 1000));
  });

  it('IP başına saatte 20: 21. istek 429; sayaç IP özetiyle, panel sayacı yazılır', async () => {
    for (let i = 0; i < 20; i++) {
      expect((await post(BODY, { 'x-forwarded-for': '203.0.113.7' })).statusCode).toBe(204);
    }
    const limited = await post(BODY, { 'x-forwarded-for': '203.0.113.7' });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBe(String(45 * 60));
    expect(limited.json()).toMatchObject({
      error: { code: 'RATE_LIMITED', details: { retryAfterSeconds: 45 * 60 } },
    });
    expect((await post(BODY, { 'x-forwarded-for': '198.51.100.9' })).statusCode).toBe(204);

    const counters = await prisma.rateLimitCounter.findMany({
      where: { rule: 'client_errors_ip_hour' },
    });
    expect(counters.map((c) => c.count).sort((a, b) => a - b)).toEqual([1, 21]);
    for (const c of counters) {
      expect(c.keyType).toBe('IP');
      expect(c.keyHash).toHaveLength(32);
      expect(Buffer.from(c.keyHash).toString('latin1')).not.toContain('203.0.113.7');
      expect(c.windowStart).toEqual(new Date('2026-12-14T10:00:00.000Z'));
      expect(c.expiresAt).toEqual(new Date('2026-12-14T11:00:00.000Z'));
    }
    const ops = await prisma.opsDailyCounter.findMany();
    expect(ops).toEqual([
      {
        day: new Date('2026-12-14T00:00:00.000Z'),
        counterKey: 'rate_limited:client_errors_ip_hour',
        count: 1,
      },
    ]);
  });
});
