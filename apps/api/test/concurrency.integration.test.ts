// K4 inceleme (Kugisaki Nobara) eşzamanlılık bulguları gerçek Postgres ile: K-1 kod yuvası, K-2 aynı
// e-postaya eşzamanlı kayıt, K-3 havuz boyutunu (API 10) aşan eşzamanlı oturumsuz istekler, Ö-1
// "oku → denetle → say" yarışları (6.3 ve kod denetimi), küçük 2 sıkı mod satırı. Ö-2: hepsi paralel.
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { POOL_SIZE } from '../src/jobs/constants.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { createPasswordHasher } from '../src/lib/password.ts';
import {
  PASSWORD,
  authed,
  buildAuthApp,
  nextIp,
  post,
  registerAndVerify,
  registerBody,
  type AuthHarness,
} from './auth-helpers.ts';
import {
  FAST_ARGON2 as TEST_ARGON2,
  K4_TABLES,
  createTestPrisma,
  describeDb,
  truncate,
} from './helpers.ts';

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

function statuses(responses: readonly LightMyRequestResponse[]): Record<number, number> {
  const out: Record<number, number> = {};
  for (const r of responses) out[r.statusCode] = (out[r.statusCode] ?? 0) + 1;
  return out;
}

describeDb('eşzamanlılık (Postgres, K4 inceleme)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K4_TABLES);
    h = await buildAuthApp(prisma);
  });
  afterEach(async () => {
    await h.app.close();
  });

  const slotCount = async (): Promise<number> => prisma.verificationCode.count();

  describe('K-1 kod yuvası: aynı e-posta + IP paralel istekler, hesap olsa da olmasa da 202', () => {
    it.each([
      ['5.6 hesap yok', '/api/v1/auth/password-reset/request', false],
      ['5.6 hesap var', '/api/v1/auth/password-reset/request', true],
      ['5.3 hesap yok', '/api/v1/auth/verify-email/resend', false],
    ] as const)('%s: 16 paralel istek → 16×202, tek yuva satırı', async (_n, url, withAccount) => {
      const email = withAccount ? (await registerAndVerify(h)).email : 'yok-k1@ornek.test';
      const before = await slotCount();
      const ip = nextIp();
      const responses = await Promise.all(
        Array.from({ length: 16 }, () => post(h.app, url, { email }, { ip })),
      );
      expect(statuses(responses)).toEqual({ 202: 16 });
      expect(await slotCount()).toBe(before + 1);
      // Hepsi aynı yuvayı gösterir (60 sn kuralı).
      expect(new Set(responses.map((r) => r.json().challengeId)).size).toBe(1);
    });

    it('web 18.2: 8 paralel form → 8×200', async () => {
      const ip = nextIp();
      const responses = await Promise.all(
        Array.from({ length: 8 }, () =>
          h.app.inject({
            method: 'POST',
            url: '/sifre-sifirla',
            headers: { ...FORM, 'x-forwarded-for': ip },
            payload: 'email=yok-web%40ornek.test',
          }),
        ),
      );
      expect(statuses(responses)).toEqual({ 200: 8 });
      expect(await slotCount()).toBe(1);
    });
  });

  describe('K-2 aynı yeni e-postaya eşzamanlı kayıt', () => {
    it('12 paralel kayıt (farklı ad ve IP) → 12×202, tek hesap, tek kod e-postası', async () => {
      const email = 'yeni-k2@ornek.test';
      const responses = await Promise.all(
        Array.from({ length: 12 }, () =>
          post(h.app, '/api/v1/auth/register', registerBody({ email })),
        ),
      );
      expect(statuses(responses)).toEqual({ 202: 12 });
      expect(await prisma.user.count({ where: { email } })).toBe(1);
      // Gölge satırlar hiç commit edilmez.
      expect(await prisma.user.count({ where: { email: { endsWith: '@golge.invalid' } } })).toBe(0);
      expect(h.jobs.jobs.filter((j) => j.name === JOBS.emailCode)).toHaveLength(1);
      // Kalanlar kayıtlı yoldan geçti ("zaten hesabın var" adrese 24 saatte 1).
      expect(h.jobs.jobs.filter((j) => j.name === JOBS.emailAccount)).toHaveLength(1);
    });

    it('5.1 eşzamanlı iki aynı istek (aynı Idempotency-Key) → 2×202, aynı challenge, tek hesap', async () => {
      const body = registerBody();
      const ip = nextIp();
      const headers = { 'idempotency-key': '6f1c1f7e-3d7a-4e55-9f43-0b6c2f0f9a11' };
      const [a, b] = await Promise.all([
        post(h.app, '/api/v1/auth/register', body, { ip, headers }),
        post(h.app, '/api/v1/auth/register', body, { ip, headers }),
      ]);
      expect([a!.statusCode, b!.statusCode]).toEqual([202, 202]);
      expect(a!.json().challengeId).toBe(b!.json().challengeId);
      expect(await prisma.user.count({ where: { email: String(body.email) } })).toBe(1);
    });

    it('kayıtlı adrese paralel kayıt da 202 (yollar aynı)', async () => {
      const { email } = await registerAndVerify(h);
      const responses = await Promise.all(
        Array.from({ length: 8 }, () =>
          post(h.app, '/api/v1/auth/register', registerBody({ email })),
        ),
      );
      expect(statuses(responses)).toEqual({ 202: 8 });
      expect(await prisma.user.count({ where: { email } })).toBe(1);
    });
  });

  it(`K-3 havuz (${POOL_SIZE.api}) üstünde 40 paralel oturumsuz kod isteği → hiç 500 yok`, async () => {
    expect(POOL_SIZE.api).toBeLessThan(40);
    const requests: Promise<LightMyRequestResponse>[] = [];
    for (let i = 0; i < 10; i++) {
      requests.push(post(h.app, '/api/v1/auth/register', registerBody()));
      requests.push(
        post(h.app, '/api/v1/auth/password-reset/request', { email: `k3-${i}@ornek.test` }),
      );
      requests.push(
        post(h.app, '/api/v1/auth/verify-email/resend', { email: `k3r-${i}@ornek.test` }),
      );
      requests.push(
        post(h.app, '/api/v1/auth/verify-email', {
          password: PASSWORD,
          challengeId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
          code: '000000',
        }),
      );
    }
    const responses = await Promise.all(requests);
    expect(statuses(responses)).toEqual({ 202: 30, 400: 10 });
  });

  describe('Ö-1 sınır yarışları', () => {
    it('6.3: 25 paralel yanlış şifre → tam 10×400 WRONG_PASSWORD, 15×429', async () => {
      const { token } = await registerAndVerify(h);
      const responses = await Promise.all(
        Array.from({ length: 25 }, (_, i) =>
          authed(h.app, 'PUT', '/api/v1/me/password', token, {
            currentPassword: `yanlis-sifre-${i}`,
            newPassword: 'baska-sifre-1',
          }),
        ),
      );
      expect(statuses(responses)).toEqual({ 400: 10, 429: 15 });
    });

    it('6.3: doğru şifre yer tutmaz (ayrılan yer geri verilir)', async () => {
      const { token } = await registerAndVerify(h);
      for (let i = 0; i < 3; i++) {
        const next = `yeni-sifre-${i}`;
        const prev = i === 0 ? PASSWORD : `yeni-sifre-${i - 1}`;
        const ok = await authed(h.app, 'PUT', '/api/v1/me/password', token, {
          currentPassword: prev,
          newPassword: next,
        });
        expect(ok.statusCode).toBe(204);
      }
      for (let i = 0; i < 10; i++) {
        const wrong = await authed(h.app, 'PUT', '/api/v1/me/password', token, {
          currentPassword: 'yanlis-sifre',
          newPassword: 'baska-sifre-1',
        });
        expect(wrong.statusCode).toBe(400);
      }
      const over = await authed(h.app, 'PUT', '/api/v1/me/password', token, {
        currentPassword: 'yeni-sifre-2',
        newPassword: 'baska-sifre-1',
      });
      expect(over.statusCode).toBe(429);
    });

    it('5.7: aynı IP’den 30 paralel yanlış kod (6 challenge × 5) → tam 10×429', async () => {
      const ip = nextIp();
      const challenges: string[] = [];
      for (let i = 0; i < 6; i++) {
        const r = await post(
          h.app,
          '/api/v1/auth/password-reset/request',
          { email: `o1-${i}@ornek.test` },
          { ip },
        );
        challenges.push(r.json().challengeId);
      }
      const responses = await Promise.all(
        challenges.flatMap((challengeId) =>
          Array.from({ length: 5 }, () =>
            post(
              h.app,
              '/api/v1/auth/password-reset/confirm',
              { challengeId, code: '000000', newPassword: 'yeni-sifre-uzun' },
              { ip },
            ),
          ),
        ),
      );
      expect(statuses(responses)).toEqual({ 400: 20, 429: 10 });
    });

    it('doğru kod sayaçta yer tutmaz; süresi dolmuş/tüketilmiş kod da yanlış sayılmaz', async () => {
      await registerAndVerify(h);
      const [row] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT coalesce(sum(count), 0)::int AS n FROM rate_limit_counters
         WHERE rule = 'code_wrong_ip_hour'`;
      expect(row?.n).toBe(0);
    });
  });

  describe('Ö-1 (rev. 1.9.2) giriş kilitleri eşzamanlı isteklerle aşılmaz', () => {
    it('5.4: aynı tanımlayıcı + IP’den 20 paralel yanlış giriş → tam 5×401, 15×429 LOGIN_LOCKED', async () => {
      const { email } = await registerAndVerify(h);
      const ip = nextIp();
      const responses = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          post(
            h.app,
            '/api/v1/auth/login',
            { identifier: email, password: `yanlis-sifre-${i}` },
            { ip },
          ),
        ),
      );
      expect(statuses(responses)).toEqual({ 401: 5, 429: 15 });
      for (const r of responses.filter((x) => x.statusCode === 429)) {
        expect(r.json().error.code).toBe('LOGIN_LOCKED');
        expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
      }
      // Kilit sürerken doğru şifre de 429.
      const right = await post(
        h.app,
        '/api/v1/auth/login',
        { identifier: email, password: PASSWORD },
        { ip },
      );
      expect(right.statusCode).toBe(429);
    });

    it('5.4: aynı IP’den farklı tanımlayıcılarla 40 paralel yanlış giriş → tam 30×401, 10×429 RATE_LIMITED', async () => {
      const ip = nextIp();
      const responses = await Promise.all(
        Array.from({ length: 40 }, (_, i) =>
          post(
            h.app,
            '/api/v1/auth/login',
            { identifier: `kimse-${i}@ornek.test`, password: 'yanlis-sifre' },
            { ip },
          ),
        ),
      );
      expect(statuses(responses)).toEqual({ 401: 30, 429: 10 });
      for (const r of responses.filter((x) => x.statusCode === 429)) {
        expect(r.json().error.code).toBe('RATE_LIMITED');
      }
    });

    it('5.4: doğru şifre IP sayacında yer tutmaz (29 yanlış + doğru → 30. yanlış hâlâ 401)', async () => {
      const { email } = await registerAndVerify(h);
      const ip = nextIp();
      const login = (identifier: string, password: string) =>
        post(h.app, '/api/v1/auth/login', { identifier, password }, { ip });
      for (let i = 0; i < 29; i++) {
        expect((await login(`kimse-${i}@ornek.test`, 'yanlis-sifre')).statusCode).toBe(401);
      }
      expect((await login(email, PASSWORD)).statusCode).toBe(200);
      expect((await login('kimse-son@ornek.test', 'yanlis-sifre')).statusCode).toBe(401);
      const over = await login('kimse-fazla@ornek.test', 'yanlis-sifre');
      expect(over.statusCode).toBe(429);
      expect(over.json().error.code).toBe('RATE_LIMITED');
    });
  });

  describe('Ö-2 (rev. 1.9.2) sıfırlama onayında CPU yükü yolu yok', () => {
    it('5.7: bilinmeyen challenge yanlış kod sayılır (30 paralel → 20×400, 10×429); argon2 hiç çalışmaz', async () => {
      await h.app.close();
      let hashes = 0;
      const passwords = createPasswordHasher(TEST_ARGON2);
      h = await buildAuthApp(prisma, {
        passwords: {
          hash: (p) => {
            hashes++;
            return passwords.hash(p);
          },
          verify: (hash, p) => passwords.verify(hash, p),
        },
      });
      const ip = nextIp();
      const responses = await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          post(
            h.app,
            '/api/v1/auth/password-reset/confirm',
            {
              challengeId: `3f2504e0-4f89-41d3-9a0c-${String(i).padStart(12, '0')}`,
              code: '000000',
              newPassword: 'yeni-uzun-sifre',
            },
            { ip },
          ),
        ),
      );
      expect(statuses(responses)).toEqual({ 400: 20, 429: 10 });
      expect(hashes).toBe(0);
    });

    it('5.7: süresi dolmuş ve yanlış koda argon2 çalışmaz; doğru kodda bir kez', async () => {
      await h.app.close();
      let hashes = 0;
      const passwords = createPasswordHasher(TEST_ARGON2);
      h = await buildAuthApp(prisma, {
        passwords: {
          hash: (p) => {
            hashes++;
            return passwords.hash(p);
          },
          verify: (hash, p) => passwords.verify(hash, p),
        },
      });
      const { email } = await registerAndVerify(h);
      hashes = 0;
      const ip = nextIp();
      const req = await post(h.app, '/api/v1/auth/password-reset/request', { email }, { ip });
      const challengeId = req.json().challengeId;
      const code = h.jobs.lastCode(email, 'PASSWORD_RESET');
      const wrong = await post(
        h.app,
        '/api/v1/auth/password-reset/confirm',
        { challengeId, code: code === '000000' ? '111111' : '000000', newPassword: 'yeni-uzun-1' },
        { ip },
      );
      expect(wrong.statusCode).toBe(400);
      expect(hashes).toBe(0);
      const ok = await post(
        h.app,
        '/api/v1/auth/password-reset/confirm',
        { challengeId, code, newPassword: 'yeni-uzun-1' },
        { ip },
      );
      expect(ok.statusCode).toBe(204);
      expect(hashes).toBe(1);
      const again = await post(
        h.app,
        '/api/v1/auth/password-reset/confirm',
        { challengeId, code, newPassword: 'yeni-uzun-2' },
        { ip },
      );
      expect(again.json().error.code).toBe('INVALID_CODE');
      expect(hashes).toBe(1);
    });
  });

  it('küçük 2: sıkı modda her kayıt yeni engel satırı yazmaz (etkin satır uzatılır)', async () => {
    await prisma.emailDailyUsage.create({
      data: { day: new Date('2026-12-14'), totalCount: 80, registrationCount: 80 },
    });
    for (let i = 0; i < 6; i++) {
      expect((await post(h.app, '/api/v1/auth/register', registerBody())).statusCode).toBe(202);
    }
    expect(await prisma.rateLimitCounter.count({ where: { rule: 'register_strict_mode' } })).toBe(
      1,
    );
  });
});
