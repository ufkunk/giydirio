// Veritabanısız HTTP testleri: hata biçimi (1.7), başlıklar (1.6, 1.12), sürüm kontrolü (1.3, 8.7),
// IP sınırı (1.9; bellek deposuyla), `GET /meta` (4.2), sağlık ucu veritabanı yokken (4.1) ve
// `POST /client-errors` doğrulama/sınır yolları (17.1).
import {
  apiErrorBodySchema,
  healthResponseSchema,
  META_LIMITS,
  metaResponseSchema,
} from '@kombin/contract';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { MINUTE_MS } from '../src/lib/clock.ts';
import { MemoryRateLimitStore } from '../src/rate-limit/store.ts';
import { FakeClock, buildTestApp } from './helpers.ts';

const VALID_ERROR = {
  message: 'TypeError: undefined is not an object',
  stack: 'at render (app/feed.tsx:120:14)',
  appVersion: '1.0.3',
  osVersion: 'iOS 17.5',
  screen: 'feed/index',
};

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** Sürüm kontrolünü denemek için muaf olmayan `/api/v1` ucu (K3'teki uçların hepsi muaf). */
const withProbeRoute = (a: FastifyInstance) => {
  a.get('/api/v1/__probe', { config: { auth: 'none' } }, async () => ({ ok: true }));
};

function errorCode(body: string): string {
  return apiErrorBodySchema.parse(JSON.parse(body)).error.code;
}

describe('hata biçimi ve başlıklar (1.6, 1.7, 1.12)', () => {
  it('bilinmeyen yol 404 NOT_FOUND, sözleşme biçiminde', async () => {
    app = await buildTestApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/yok-boyle-bir-uc' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Bulunamadı.' } });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('beklenmeyen hata 500 INTERNAL_ERROR, ayrıntı ve yığın dönmez', async () => {
    app = await buildTestApp({
      extend: (a) =>
        a.get('/api/v1/__boom', { config: { auth: 'none' } }, async () => {
          throw new Error('gizli iç ayrıntı');
        }),
    });
    const res = await app.inject({ method: 'GET', url: '/api/v1/__boom' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Bir şeyler ters gitti, tekrar dene.' },
    });
    expect(res.body).not.toContain('gizli');
  });

  it('yetki türü bildirmeyen /api ucu açılışta reddedilir', async () => {
    await expect(
      buildTestApp({
        extend: (a) => a.get('/api/v1/__yetkisiz', async () => ({})),
      }),
    ).rejects.toThrow(/config\.auth/);
  });
});

describe('sağlık ucu veritabanı yokken (4.1)', () => {
  it('503 {"status":"unavailable"}', async () => {
    app = await buildTestApp();
    const res = await app.inject({ method: 'GET', url: '/api/health', remoteAddress: '10.0.0.5' });
    expect(res.statusCode).toBe(503);
    expect(healthResponseSchema.parse(res.json())).toEqual({ status: 'unavailable' });
  });
});

describe('GET /api/v1/meta (4.2)', () => {
  it('sözleşme şemasına uyar, adresler alan adından kurulur', async () => {
    app = await buildTestApp({ config: { minAppVersion: '1.2.0' } });
    const res = await app.inject({ method: 'GET', url: '/api/v1/meta' });
    expect(res.statusCode).toBe(200);
    const body = metaResponseSchema.parse(res.json());
    expect(body).toMatchObject({
      minAppVersion: '1.2.0',
      locationConsentTextVersion: 2,
      supportEmail: 'destek@kombin.test',
      accountDeletionUrl: 'https://kombin.test/hesap/sil',
      passwordResetUrl: 'https://kombin.test/sifre-sifirla',
      weatherAttribution: 'Hava verisi: MET Norway',
      registrationOpen: true,
      uploadsOpen: true,
    });
    expect(body.legal).toEqual({
      TERMS_OF_USE: { version: 1, url: 'https://kombin.test/yasal/kullanici-sozlesmesi' },
      COMMUNITY_GUIDELINES: { version: 1, url: 'https://kombin.test/yasal/topluluk-kurallari' },
      PRIVACY_POLICY: { version: 1, url: 'https://kombin.test/yasal/gizlilik' },
      KVKK_NOTICE: { version: 1, url: 'https://kombin.test/yasal/kvkk' },
    });
    expect(body.limits).toEqual(META_LIMITS);
  });

  it('jeton yok sayılır ve eski sürüm de 200 alır (muaf)', async () => {
    app = await buildTestApp({ config: { minAppVersion: '2.0.0' } });
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/meta',
      headers: { authorization: 'Bearer bozuk', 'x-app-version': '1.0.0' },
    });
    expect(res.statusCode).toBe(200);
  });

  it('IP başına dakikada 60; 61. istek 429, dakika dolunca açılır', async () => {
    const clock = new FakeClock(new Date('2026-12-14T10:00:30.000Z'));
    const store = new MemoryRateLimitStore();
    app = await buildTestApp({ clock, rateLimitStore: store });
    const get = (ip: string) =>
      app!.inject({ method: 'GET', url: '/api/v1/meta', headers: { 'x-forwarded-for': ip } });
    for (let i = 0; i < 60; i++) expect((await get('203.0.113.7')).statusCode).toBe(200);
    const limited = await get('203.0.113.7');
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBe('30');
    expect(limited.json()).toEqual({
      error: {
        code: 'RATE_LIMITED',
        message: 'Çok fazla istek gönderdin, biraz sonra tekrar dene.',
        details: { retryAfterSeconds: 30 },
      },
    });
    expect(store.rejections.get('2026-12-14|rate_limited:unauth_ip_min')).toBe(1);
    // Başka IP etkilenmez; pencere dolunca aynı IP açılır.
    expect((await get('198.51.100.9')).statusCode).toBe(200);
    clock.advance(MINUTE_MS);
    expect((await get('203.0.113.7')).statusCode).toBe(200);
  });
});

describe('X-App-Version denetimi (1.3, mimari 8.7)', () => {
  it('eski sürüm 426 APP_UPDATE_REQUIRED; yok, bozuk, eşit veya yeni sürüm geçer', async () => {
    app = await buildTestApp({ config: { minAppVersion: '1.4.0' }, extend: withProbeRoute });
    const probe = (version?: string) =>
      app!.inject({
        method: 'GET',
        url: '/api/v1/__probe',
        headers: version === undefined ? {} : { 'x-app-version': version },
      });
    const old = await probe('1.3.9');
    expect(old.statusCode).toBe(426);
    expect(old.json()).toEqual({
      error: { code: 'APP_UPDATE_REQUIRED', message: 'Uygulamanın yeni sürümünü yükle.' },
    });
    for (const ok of [undefined, 'bozuk', '1.4', '1.4.0', '1.10.0', '2.0.0']) {
      expect((await probe(ok)).statusCode).toBe(200);
    }
  });

  it('0.0.0 = denetim kapalı', async () => {
    app = await buildTestApp({ config: { minAppVersion: '0.0.0' }, extend: withProbeRoute });
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/__probe',
      headers: { 'x-app-version': '0.0.1' },
    });
    expect(res.statusCode).toBe(200);
  });

  it('426, IP sınırından önce gelir (hata önceliği 1.7)', async () => {
    app = await buildTestApp({ config: { minAppVersion: '1.0.0' }, extend: withProbeRoute });
    for (let i = 0; i < 60; i++) {
      await app.inject({ method: 'GET', url: '/api/v1/__probe' });
    }
    expect((await app.inject({ method: 'GET', url: '/api/v1/__probe' })).statusCode).toBe(429);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/__probe',
      headers: { 'x-app-version': '0.9.0' },
    });
    expect(res.statusCode).toBe(426);
  });

  it('client-errors eski sürümde de kabul edilir (muaf); doğrulamaya geçer', async () => {
    app = await buildTestApp({ config: { minAppVersion: '9.0.0' } });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/client-errors',
      headers: { 'x-app-version': '1.0.0' },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /api/v1/client-errors doğrulama ve sınırlar (17.1)', () => {
  it('eksik/bilinmeyen/uzun alan 400 VALIDATION_ERROR; değerler yanıta girmez', async () => {
    app = await buildTestApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/client-errors',
      payload: {
        stack: 'x',
        appVersion: '1'.repeat(33),
        osVersion: 'iOS',
        screen: 'Feed Index',
        userId: 'ayse@ornek.com',
      },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details.fields).toEqual(
      expect.arrayContaining([
        { path: 'message', issue: 'required' },
        { path: 'appVersion', issue: 'too_long' },
        { path: 'screen', issue: 'invalid' },
        { path: 'userId', issue: 'not_allowed' },
      ]),
    );
    expect(res.body).not.toContain('ayse@ornek.com');
  });

  it('JSON dışı tür 415, bozuk JSON 400, 8 KB üstü 413', async () => {
    app = await buildTestApp();
    const text = await app.inject({
      method: 'POST',
      url: '/api/v1/client-errors',
      headers: { 'content-type': 'text/plain' },
      payload: 'merhaba',
    });
    expect(text.statusCode).toBe(415);
    expect(errorCode(text.body)).toBe('UNSUPPORTED_MEDIA_TYPE');

    const broken = await app.inject({
      method: 'POST',
      url: '/api/v1/client-errors',
      headers: { 'content-type': 'application/json' },
      payload: '{"message": "a",',
    });
    expect(broken.statusCode).toBe(400);
    expect(errorCode(broken.body)).toBe('VALIDATION_ERROR');

    const big = await app.inject({
      method: 'POST',
      url: '/api/v1/client-errors',
      payload: { ...VALID_ERROR, stack: 'a'.repeat(8_200) },
    });
    expect(big.statusCode).toBe(413);
    expect(errorCode(big.body)).toBe('PAYLOAD_TOO_LARGE');
  });

  it('IP başına saatte 20; 21. istek 429 (gövde geçersiz olsa da sayılır), başka IP etkilenmez', async () => {
    const clock = new FakeClock(new Date('2026-12-14T10:15:00.000Z'));
    const store = new MemoryRateLimitStore();
    app = await buildTestApp({ clock, rateLimitStore: store });
    const post = (ip: string) =>
      app!.inject({
        method: 'POST',
        url: '/api/v1/client-errors',
        headers: { 'x-forwarded-for': ip },
        payload: {},
      });
    for (let i = 0; i < 20; i++) expect((await post('203.0.113.7')).statusCode).toBe(400);
    const limited = await post('203.0.113.7');
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBe(String(45 * 60));
    expect(limited.json().error.details).toEqual({ retryAfterSeconds: 45 * 60 });
    expect(store.rejections.get('2026-12-14|rate_limited:client_errors_ip_hour')).toBe(1);
    expect((await post('198.51.100.9')).statusCode).toBe(400);
  });
});
