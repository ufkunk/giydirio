// İstemci IP'sinin belirlenmesi (1.9, mimari 3.1): yalnız güvenilen vekilin (Caddy, TRUST_PROXY)
// `X-Forwarded-For` başlığı dikkate alınır. Testte güvenilen vekil 127.0.0.1'dir (helpers TEST_CONFIG).
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRateLimitStore } from '../src/rate-limit/store.ts';
import { buildTestApp } from './helpers.ts';

const CADDY = '127.0.0.1';
const LIMIT = 60;

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function meta(remoteAddress: string, xff?: string) {
  return app!.inject({
    method: 'GET',
    url: '/api/v1/meta',
    remoteAddress,
    headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
  });
}

describe('istemci IP adresi ve X-Forwarded-For (1.9)', () => {
  it('güvenilmeyen soketten gelen sahte X-Forwarded-For yok sayılır: farklı XFF tek sayaç', async () => {
    app = await buildTestApp({ rateLimitStore: new MemoryRateLimitStore() });
    for (let i = 0; i < LIMIT; i++) {
      expect((await meta('198.51.100.20', `203.0.113.${i}`)).statusCode).toBe(200);
    }
    expect((await meta('198.51.100.20', '203.0.113.250')).statusCode).toBe(429);
    expect((await meta('198.51.100.20')).statusCode).toBe(429);
    // Sayaç soket adresine bağlı: başka soket etkilenmez.
    expect((await meta('198.51.100.21', '203.0.113.250')).statusCode).toBe(200);
  });

  it('Caddy üzerinden `sahte, gerçek` zincirinde gerçek (en sağdaki) adres seçilir', async () => {
    app = await buildTestApp({ rateLimitStore: new MemoryRateLimitStore() });
    for (let i = 0; i < LIMIT; i++) {
      // İstemcinin kendi yazdığı sol kısım her istekte değişir; Caddy'nin eklediği adres aynı.
      expect((await meta(CADDY, `10.9.9.${i}, 203.0.113.7`)).statusCode).toBe(200);
    }
    expect((await meta(CADDY, '1.2.3.4, 203.0.113.7')).statusCode).toBe(429);
    expect((await meta(CADDY, '203.0.113.7')).statusCode).toBe(429);
    // Sahte sol adresin kendi sayacı yoktur, gerçek adresi olarak gelen başka istemci etkilenmez.
    expect((await meta(CADDY, '1.2.3.4')).statusCode).toBe(200);
  });

  it('`::ffff:<caddy>` soket adresi de güvenilen vekil sayılır; `::ffff:` istemci yazımı aynı sayaca düşer', async () => {
    app = await buildTestApp({ rateLimitStore: new MemoryRateLimitStore() });
    for (let i = 0; i < LIMIT / 2; i++) {
      expect((await meta(`::ffff:${CADDY}`, '203.0.113.8')).statusCode).toBe(200);
      expect((await meta(CADDY, '::ffff:203.0.113.8')).statusCode).toBe(200);
    }
    expect((await meta(`::ffff:${CADDY}`, '203.0.113.8')).statusCode).toBe(429);
    expect((await meta(`::ffff:${CADDY}`, '203.0.113.9')).statusCode).toBe(200);
  });

  it('sağlık ucu: `::ffff:<caddy>` üzerinden gelen istek sınıra girer, iç ağ sınırsız', async () => {
    app = await buildTestApp({ rateLimitStore: new MemoryRateLimitStore() });
    const health = (remoteAddress: string) =>
      app!.inject({
        method: 'GET',
        url: '/api/health',
        remoteAddress,
        headers: { 'x-forwarded-for': '203.0.113.10' },
      });
    // Veritabanı yok: sınır içindeki yanıt 503, sınır aşılınca 429.
    for (let i = 0; i < LIMIT; i++) expect((await health(`::ffff:${CADDY}`)).statusCode).toBe(503);
    expect((await health(`::ffff:${CADDY}`)).statusCode).toBe(429);
    for (let i = 0; i < LIMIT + 1; i++) expect((await health('10.0.0.5')).statusCode).toBe(503);
  });
});
