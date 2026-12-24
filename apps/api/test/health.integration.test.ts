// 4.1 `GET /api/health` gerçek Postgres ile: 200/503 ve iç ağ / Caddy ayrımı (hız sınırı).
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { PgRateLimitStore } from '../src/rate-limit/store.ts';
import { buildTestApp, createTestPrisma, describeDb, truncate } from './helpers.ts';

describeDb('GET /api/health (Postgres)', () => {
  let prisma: PrismaClient;
  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma);
  });

  it('veritabanı, ICU harmanlaması ve destek adresi tamamsa 200 {"status":"ok"}', async () => {
    const app = await buildTestApp({ prisma });
    const res = await app.inject({ method: 'GET', url: '/api/health', remoteAddress: '10.0.0.5' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    expect(res.headers['cache-control']).toBe('no-store');
    await app.close();
  });

  it('KOMBIN_SUPPORT_EMAIL boşsa 503 {"status":"unavailable"} (mimari 4.6)', async () => {
    const app = await buildTestApp({ prisma, config: { supportEmail: null } });
    const res = await app.inject({ method: 'GET', url: '/api/health', remoteAddress: '10.0.0.5' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'unavailable' });
    await app.close();
  });

  it('iç ağdan sınırsız; Caddy üzerinden oturumsuz genel IP sınırına girer', async () => {
    const app = await buildTestApp({ prisma, rateLimitStore: new PgRateLimitStore(prisma) });
    for (let i = 0; i < 61; i++) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/health',
        remoteAddress: '10.0.0.5',
      });
      expect(res.statusCode).toBe(200);
    }
    expect(await prisma.rateLimitCounter.count()).toBe(0);

    const viaCaddy = () =>
      app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { 'x-forwarded-for': '203.0.113.7' },
      });
    for (let i = 0; i < 60; i++) expect((await viaCaddy()).statusCode).toBe(200);
    const limited = await viaCaddy();
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('RATE_LIMITED');
    await app.close();
  });
});
