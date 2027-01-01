// Sözleşme 1.11 nötr yanıt testleri (a)-(d) ve 5.1 / 5.2 / 5.4 zamanlama testleri (gerçek Postgres,
// üretim argon2id parametreleri).
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { deleteAccountTx } from '../src/account/deletion.ts';
import { convertCodesToDecoy } from '../src/auth/codes.ts';
import { emailBlockHmac, targetEmailHmac } from '../src/auth/keys.ts';
import type { PrismaClient } from '../src/db.ts';
import { runCleanupHourly } from '../src/jobs/cleanup-hourly.ts';
import { DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS } from '../src/lib/clock.ts';
import { createPasswordHasher, PRODUCTION_ARGON2 } from '../src/lib/password.ts';
import {
  PASSWORD,
  buildAuthApp,
  post,
  registerAndVerify,
  registerBody,
  uniqueName,
  wrongCode,
  type AuthHarness,
} from './auth-helpers.ts';
import { K4_TABLES, TEST_CONFIG, createTestPrisma, describeDb, truncate } from './helpers.ts';
import { SAMPLES_PER_PATH, TIMING_RATIO, measureTiming } from './timing.ts';

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

/**
 * Zamanlama testlerinin seçenekleri (Kugisaki K5 K-1): paralel tam koşuda makine yükü ölçümü bir kez
 * saptırabiliyordu. Eşik (`TIMING_RATIO`) aynı kalır; ölçüm eşleştirilmiş farkla yapılır (timing.ts) ve
 * tek yeniden deneme vardır (yeniden denemenin de aynı eşikle geçmesi gerekir).
 */
const TIMING_TEST_OPTIONS = { timeout: 180_000, retry: 1 };

/** Aynı challenge'a uygulanan istek dizisinin gözlenebilir sonucu. */
async function probe(
  h: AuthHarness,
  prisma: PrismaClient,
  input: { email: string; challengeId: string; ip: string; endpoint: string; resend: string },
): Promise<unknown[]> {
  const out: unknown[] = [];
  const lockouts = async () =>
    (
      await prisma.codeIpLockout.findMany({
        where: { targetEmailHmac: targetEmailHmac(TEST_CONFIG, input.email) },
      })
    ).map((l) => l.consecutiveLocked);
  const before = await lockouts();
  const again = await post(h.app, input.resend, { email: input.email }, { ip: input.ip });
  out.push(again.statusCode, again.json().challengeId === input.challengeId);
  for (let i = 0; i < 6; i++) {
    const r = await post(
      h.app,
      input.endpoint,
      input.endpoint.endsWith('confirm')
        ? { challengeId: input.challengeId, code: '000000', newPassword: 'yeni-uzun-sifre' }
        : { challengeId: input.challengeId, code: '000000', password: PASSWORD },
      { ip: input.ip },
    );
    out.push(r.statusCode, r.json().error?.code);
  }
  out.push({ before, after: await lockouts() });
  return out;
}

describeDb('nötr yanıtlar (1.11) ve zamanlama (5.1, 5.2, 5.4)', () => {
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

  it('(a) temizlik: silinen doğrulanmamış hesabın challenge’ı kayıtlı e-postanın tuzağıyla aynı davranır', async () => {
    const ip = '203.0.113.50';
    const { email: registered } = await registerAndVerify(h);
    const fresh = registerBody();
    const freshEmail = String(fresh.email);
    await post(h.app, '/api/v1/auth/register', registerBody({ email: registered }), { ip });
    await post(h.app, '/api/v1/auth/register', fresh, { ip });
    h.clock.advance(DAY_MS + MINUTE_MS);
    const c1 = (
      await post(h.app, '/api/v1/auth/verify-email/resend', { email: freshEmail }, { ip })
    ).json().challengeId;
    const c2 = (
      await post(h.app, '/api/v1/auth/verify-email/resend', { email: registered }, { ip })
    ).json().challengeId;
    await runCleanupHourly({ prisma, clock: h.clock, log: silentLog });
    expect(await prisma.user.count({ where: { email: freshEmail } })).toBe(0);

    const common = {
      ip,
      endpoint: '/api/v1/auth/verify-email',
      resend: '/api/v1/auth/verify-email/resend',
    };
    const a = await probe(h, prisma, { ...common, email: freshEmail, challengeId: c1 });
    const b = await probe(h, prisma, { ...common, email: registered, challengeId: c2 });
    expect(a).toEqual(b);
    expect(a.slice(0, 2)).toEqual([202, true]);
    expect(a.slice(2, 14)).toEqual([
      400,
      'INVALID_CODE',
      400,
      'INVALID_CODE',
      400,
      'INVALID_CODE',
      400,
      'INVALID_CODE',
      400,
      'CODE_LOCKED',
      400,
      'CODE_LOCKED',
    ]);
    expect(await prisma.verificationCode.count({ where: { userId: { not: null } } })).toBe(0);
  });

  it('(b) devralma: saldırganın EMAIL_VERIFY challenge’ı kayıtlı e-postanın tuzağıyla aynı', async () => {
    const attackerIp = '203.0.113.60';
    const victim = registerBody();
    const victimEmail = String(victim.email);
    const c1 = (await post(h.app, '/api/v1/auth/register', victim, { ip: attackerIp })).json()
      .challengeId;
    const realCode = h.jobs.lastCode(victimEmail, 'EMAIL_VERIFY');
    const ip2 = '198.18.0.9';
    const req = await post(
      h.app,
      '/api/v1/auth/password-reset/request',
      { email: victimEmail },
      { ip: ip2 },
    );
    await post(
      h.app,
      '/api/v1/auth/password-reset/confirm',
      {
        challengeId: req.json().challengeId,
        code: h.jobs.lastCode(victimEmail, 'PASSWORD_RESET'),
        newPassword: 'sahibin-sifresi',
      },
      { ip: ip2 },
    );
    // Gerçek kod da artık geçmez.
    const real = await post(
      h.app,
      '/api/v1/auth/verify-email',
      { password: PASSWORD, challengeId: c1, code: realCode },
      { ip: attackerIp },
    );
    expect(real.json().error.code).toBe('INVALID_CODE');

    const { email: registered } = await registerAndVerify(h);
    const c2 = (
      await post(h.app, '/api/v1/auth/register', registerBody({ email: registered }), {
        ip: attackerIp,
      })
    ).json().challengeId;
    // c2 için de bir yanlış deneme yapılır (c1'de gerçek kodla yapılan denemenin karşılığı).
    await post(
      h.app,
      '/api/v1/auth/verify-email',
      { password: PASSWORD, challengeId: c2, code: '123456' },
      { ip: attackerIp },
    );

    const common = {
      ip: attackerIp,
      endpoint: '/api/v1/auth/verify-email',
      resend: '/api/v1/auth/verify-email/resend',
    };
    const a = await probe(h, prisma, { ...common, email: victimEmail, challengeId: c1 });
    const b = await probe(h, prisma, { ...common, email: registered, challengeId: c2 });
    expect(a).toEqual(b);
    expect(a.slice(0, 2)).toEqual([202, true]);
  });

  it('(c) hesap silme sonrası bekleyen sıfırlama challenge’ı kayıtlı olmayan e-postanın tuzağıyla aynı', async () => {
    const { email, userId } = await registerAndVerify(h);
    const ip = '203.0.113.70';
    const c2 = (await post(h.app, '/api/v1/auth/password-reset/request', { email }, { ip })).json()
      .challengeId;
    // Gerçek hesap silme servisi (K8; şema bölüm 5): kodlar tuzağa çevrilir, kullanıcı silinir.
    await prisma.$transaction((tx) => deleteAccountTx(tx, TEST_CONFIG, userId, new Date()));
    const ghost = `${uniqueName('hic')}@ornek.test`;
    const c3 = (
      await post(h.app, '/api/v1/auth/password-reset/request', { email: ghost }, { ip })
    ).json().challengeId;
    const common = {
      ip,
      endpoint: '/api/v1/auth/password-reset/confirm',
      resend: '/api/v1/auth/password-reset/request',
    };
    const a = await probe(h, prisma, { ...common, email, challengeId: c2 });
    const b = await probe(h, prisma, { ...common, email: ghost, challengeId: c3 });
    expect(a).toEqual(b);
    expect(a.slice(0, 2)).toEqual([202, true]);
  });

  it('(d) ikinci savunma: bekleyen gerçek kodu olan kullanıcı silinemez (23503); çevirmeden sonra silinir', async () => {
    const body = registerBody();
    await post(h.app, '/api/v1/auth/register', body);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: String(body.email) } });
    await expect(
      prisma.$executeRaw`DELETE FROM users WHERE id = ${user.id}::uuid`,
    ).rejects.toThrow();
    await prisma.$transaction(async (tx) => {
      await convertCodesToDecoy(tx, [user.id]);
      await tx.$executeRaw`DELETE FROM users WHERE id = ${user.id}::uuid`;
    });
    expect(await prisma.user.count({ where: { id: user.id } })).toBe(0);
  });

  it(
    'zamanlama (5.1): yeni / kayıtlı / engelli e-posta yollarının medyan farkı < argon2id süresinin %20’si',
    TIMING_TEST_OPTIONS,
    async () => {
      // Her istek o yolun İLK isteği gibi olsun: kayıtlı ve engelli yolda her ölçümde başka bir adres
      // (saldırganın gerçek sorusu "bu adres kayıtlı mı?" ilk istekle sorulur). Aynı adres tekrar
      // tekrar denenirse 10. istekten sonra adres başına günlük kod sınırı devreye girer ve tuzak yollar
      // sınır kaynaklı kısa yola düşer; bu, yeni hesap yolunda olmayan bir test yapıntısıdır.
      // Kayıtlı hesaplar hızlı argon2'li uygulamayla, her biri ayrı /24 bloğundan önceden açılır. Günlük
      // e-posta payı yükseltilir: ~370 e-posta (havuz + üç yol) varsayılan 300'ü aşar ve yeni hesap yolu
      // sınır kaynaklı kısa yola düşerdi (yine test yapıntısı).
      const config = { emailDailyLimit: 100_000 };
      await h.app.close();
      h = await buildAuthApp(prisma, { config });
      const registered: string[] = [];
      for (let i = 0; i < SAMPLES_PER_PATH; i++) {
        const body = registerBody();
        const ip = `172.${16 + Math.floor(i / 200)}.${i % 200}.5`;
        const reg = await post(h.app, '/api/v1/auth/register', body, { ip });
        expect(reg.statusCode, reg.body).toBe(202);
        const code = h.jobs.lastCode(String(body.email), 'EMAIL_VERIFY');
        const ok = await post(
          h.app,
          '/api/v1/auth/verify-email',
          { challengeId: reg.json().challengeId, code, password: PASSWORD },
          { ip },
        );
        expect(ok.statusCode, ok.body).toBe(200);
        registered.push(String(body.email));
      }
      const blocked = Array.from({ length: SAMPLES_PER_PATH }, (_, i) => `engelli-${i}@ornek.test`);
      await prisma.emailBlockListEntry.createMany({
        data: blocked.map((b) => ({
          emailHmac: emailBlockHmac(TEST_CONFIG, b),
          createdAt: h.clock.now(),
          expiresAt: new Date(h.clock.now().getTime() + DAY_MS),
        })),
      });
      await h.app.close();
      const passwords = createPasswordHasher(PRODUCTION_ARGON2);
      h = await buildAuthApp(prisma, { passwords, config, clock: h.clock });

      let n = 0;
      const shapes = new Set<string>();
      const registerVia = (pool?: string[]) => async () => {
        n++;
        // Her istek ayrı /24 bloğundan (sıkı mod sayaçları etkilenmesin), sınırlar açık kalır.
        const ip = `10.${Math.floor(n / 200)}.${n % 200}.7`;
        const email = pool?.pop();
        if (pool && !email) throw new Error('adres havuzu bitti');
        const body = registerBody(email ? { email } : {});
        const t = performance.now();
        const res = await post(h.app, '/api/v1/auth/register', body, { ip });
        const ms = performance.now() - t;
        expect(res.statusCode, res.body).toBe(202);
        shapes.add(Object.keys(res.json()).sort().join(','));
        return ms;
      };
      const result = await measureTiming({
        paths: {
          yeni: registerVia(),
          kayitli: registerVia(registered),
          engelli: registerVia(blocked),
        },
        argon: () => passwords.hash('olcum-sifresi'),
      });
      expect([...shapes]).toEqual(['challengeId,codeTtlSeconds,resendAvailableAt']);
      expect(result.spread, result.describe()).toBeLessThan(TIMING_RATIO * result.argon);
    },
  );

  /** `rate_limit_counters` son boşaltıldığından beri yapılan sayaç yazıları (kural, değer). */
  const counterWrites = async (): Promise<[string, number][]> =>
    (await prisma.rateLimitCounter.findMany({ orderBy: [{ rule: 'asc' }, { count: 'asc' }] })).map(
      (r) => [r.rule, r.count],
    );

  it('eşit iş (5.1): yeni / kayıtlı / engelli e-postada aynı sayaç ve satır yazıları', async () => {
    const { email: registered } = await registerAndVerify(h);
    const blocked = 'engelli-esit@ornek.test';
    await prisma.emailBlockListEntry.create({
      data: {
        emailHmac: emailBlockHmac(TEST_CONFIG, blocked),
        createdAt: h.clock.now(),
        expiresAt: new Date(h.clock.now().getTime() + DAY_MS),
      },
    });
    const rowCounts = async () => [
      await prisma.verificationCode.count(),
      await prisma.username.count(),
    ];
    const writes = async (email: string, retry?: { username: string; key: string }) => {
      const before = await rowCounts();
      await truncate(prisma, ['rate_limit_counters']);
      const res = await post(
        h.app,
        '/api/v1/auth/register',
        registerBody({ email, ...(retry ? { username: retry.username } : {}) }),
        retry ? { headers: { 'idempotency-key': retry.key } } : {},
      );
      expect(res.statusCode, res.body).toBe(202);
      const after = await rowCounts();
      return { counters: await counterWrites(), rows: after.map((n, i) => n - before[i]!) };
    };
    const first = await writes('yeni-esit@ornek.test');
    expect(first.rows).toEqual([1, 1]);
    expect(first.counters.map(([rule]) => rule)).toEqual(
      expect.arrayContaining(['account_notice_email_day', 'register_email_global_hour']),
    );
    expect(await writes(registered)).toEqual(first);
    expect(await writes(blocked)).toEqual(first);

    // Aynı gün ikinci istek: kayıtlı adrese bilgi e-postası gitmiştir (yenisi gitmez), ilk isteği hesabı
    // açan yeni adrese gitmemiştir. Yazı sayısı yine eşit olmalı.
    const secondRequestHits = async (email: string) => {
      const total = async () => (await counterWrites()).reduce((sum, [, n]) => sum + n, 0);
      await truncate(prisma, ['rate_limit_counters']);
      await post(h.app, '/api/v1/auth/register', registerBody({ email }));
      const before = await total();
      const res = await post(h.app, '/api/v1/auth/register', registerBody({ email }));
      expect(res.statusCode, res.body).toBe(202);
      return (await total()) - before;
    };
    expect(await secondRequestHits(registered)).toBe(
      await secondRequestHits('yeni-ikinci@ornek.test'),
    );

    // Anahtarlı yeniden deneme, ad başka e-postaya ait: denenen adres kayıtlı olsa da olmasa da eşit.
    const retry = { username: uniqueName(), key: '5f0c2b1e-6a55-4c0e-9d3f-0f5d7a1c2b3e' };
    await writes('ad-sahibi@ornek.test', retry);
    const missing = await writes('hic-kayitsiz@ornek.test', retry);
    expect(missing.rows).toEqual([1, 0]);
    expect(await writes(registered, retry)).toEqual(missing);
  });

  it('eşit iş (5.1): e-posta göndermeyen kayıt istekleri gerçek GLOBAL sayacı artırmaz, sıkı mod açılmaz', async () => {
    // Adres başına günde 10 kod isteği sınırı dolmasın diye 5 engelli adrese 9'ar istek: her adresin
    // yalnız ilk isteği bilgi e-postası gönderir (5), kalan 40'ı dolguya yazar (sıkı mod eşiği 30).
    const emails = Array.from({ length: 5 }, (_, i) => `engelli-global-${i}@ornek.test`);
    await prisma.emailBlockListEntry.createMany({
      data: emails.map((email) => ({
        emailHmac: emailBlockHmac(TEST_CONFIG, email),
        createdAt: h.clock.now(),
        expiresAt: new Date(h.clock.now().getTime() + DAY_MS),
      })),
    });
    for (let i = 0; i < 9; i++) {
      for (const email of emails) {
        const res = await post(h.app, '/api/v1/auth/register', registerBody({ email }));
        expect(res.statusCode, res.body).toBe(202);
      }
    }
    expect(h.jobs.jobs).toHaveLength(5);
    const rows = await prisma.rateLimitCounter.findMany({
      where: { rule: 'register_email_global_hour' },
      orderBy: { count: 'asc' },
    });
    expect(rows.map((r) => [Buffer.from(r.keyHash).equals(Buffer.alloc(32)), r.count])).toEqual([
      [true, 5],
      [false, 40],
    ]);
    expect(await prisma.rateLimitCounter.count({ where: { rule: 'register_strict_mode' } })).toBe(
      0,
    );
  });

  it('eşit iş (5.2): gerçek ve tuzak challenge’a yanlış kodda aynı yazılar (24 sa bekleme başlatan 3. kilit dahil)', async () => {
    const { email: registered } = await registerAndVerify(h);
    const trace = async (email: string, ip: string) => {
      const out: unknown[] = [];
      let res = await post(h.app, '/api/v1/auth/register', registerBody({ email }), { ip });
      for (let round = 0; round < 3; round++) {
        expect(res.statusCode, res.body).toBe(202);
        const challengeId = res.json().challengeId as string;
        const code = wrongCode(h.jobs.lastCode(email, 'EMAIL_VERIFY'));
        for (let attempt = 0; attempt < 5; attempt++) {
          await truncate(prisma, ['rate_limit_counters']);
          const r = await post(
            h.app,
            '/api/v1/auth/verify-email',
            { challengeId, code, password: PASSWORD },
            { ip },
          );
          const row = await prisma.verificationCode.findUniqueOrThrow({ where: { challengeId } });
          const lockouts = await prisma.codeIpLockout.findMany({
            where: { targetEmailHmac: targetEmailHmac(TEST_CONFIG, email) },
          });
          out.push({
            status: r.statusCode,
            code: r.json().error.code,
            counters: await counterWrites(),
            attempts: row.attemptCount,
            locked: row.lockedAt !== null,
            lockouts: lockouts.map((l) => [l.consecutiveLocked, l.blockedUntil !== null]),
          });
        }
        h.clock.advance(HOUR_MS);
        if (round < 2) {
          res = await post(h.app, '/api/v1/auth/verify-email/resend', { email }, { ip });
        }
      }
      return out;
    };
    const real = await trace('gercek-esit@ornek.test', '203.0.113.61');
    expect(real[0]).toMatchObject({
      status: 400,
      code: 'INVALID_CODE',
      attempts: 1,
      counters: expect.arrayContaining([['code_wrong_ip_hour', 1]]),
    });
    expect(real.at(-1)).toMatchObject({
      code: 'CODE_LOCKED',
      lockouts: [[0, true]],
      counters: expect.arrayContaining([['code_lock_notice_day', 1]]),
    });
    h.jobs.clear();
    expect(await trace(registered, '203.0.113.62')).toEqual(real);
    // Tuzakta kilit bilgisi e-postası gitmez (yalnız kayıt isteğinin bilgi e-postası).
    expect(h.jobs.jobs).toHaveLength(1);
  });

  it('eşit iş (5.4): hesap yok / şifre yanlış / doğrulanmamış hesapta aynı sayaç yazıları', async () => {
    // Zamanlama ölçümünden bağımsız, kesin denetim: fazladan bir yazı (commit) hesabın varlığını
    // süreden sızdırır (A16).
    const { email: verified } = await registerAndVerify(h);
    const body = registerBody();
    await post(h.app, '/api/v1/auth/register', body);
    const writes = async (identifier: string, password: string) => {
      await truncate(prisma, ['rate_limit_counters']);
      const res = await post(h.app, '/api/v1/auth/login', { identifier, password });
      expect(res.statusCode).toBe(401);
      return counterWrites();
    };
    const missing = await writes('kimse-yok@ornek.test', PASSWORD);
    expect(missing.map(([rule]) => rule)).toContain('login_fail_account');
    expect(await writes(verified, 'yanlis-sifre')).toEqual(missing);
    expect(await writes(String(body.email), PASSWORD)).toEqual(missing);

    // Saatte 50. hatalı deneme (bilgi e-postası eşiği): yazı üç yolda da yapılır, e-posta yalnız
    // doğrulanmış hesaba gider.
    const fiftieth = async (identifier: string, password: string) => {
      await truncate(prisma, ['rate_limit_counters']);
      const alerts = async () =>
        (await counterWrites()).filter(([rule]) => rule === 'login_alert_account_day');
      for (let i = 0; i < 49; i++) {
        await post(h.app, '/api/v1/auth/login', { identifier, password });
      }
      expect(await alerts()).toEqual([]);
      h.jobs.clear();
      const res = await post(h.app, '/api/v1/auth/login', { identifier, password });
      expect(res.statusCode).toBe(401);
      return { alerts: await alerts(), mails: h.jobs.jobs.length };
    };
    const alerts = [['login_alert_account_day', 1]];
    expect(await fiftieth('kimse-yok@ornek.test', PASSWORD)).toEqual({ alerts, mails: 0 });
    expect(await fiftieth(String(body.email), PASSWORD)).toEqual({ alerts, mails: 0 });
    expect(await fiftieth(verified, 'yanlis-sifre')).toEqual({ alerts, mails: 1 });
  });

  it(
    'zamanlama (5.4): hesap yok / şifre yanlış / doğrulanmamış hesap aynı yanıt ve yakın süre',
    TIMING_TEST_OPTIONS,
    async () => {
      await h.app.close();
      const passwords = createPasswordHasher(PRODUCTION_ARGON2);
      h = await buildAuthApp(prisma, { passwords });
      // Ölçüm yol başına `SAMPLES_PER_PATH` istek atar; hesap başına saatte 50 hatalı deneme bilgi
      // e-postası (5.4) tetiklenmesin diye her yol kendi sırasıyla `LOGIN_ACCOUNTS` hesap arasında
      // dönüşümlü gider (hesap başına en çok 40 deneme).
      const LOGIN_ACCOUNTS = Math.ceil(SAMPLES_PER_PATH / 40);
      const verified: string[] = [];
      const unverified: string[] = [];
      for (let i = 0; i < LOGIN_ACCOUNTS; i++) {
        verified.push((await registerAndVerify(h)).email);
        const body = registerBody();
        await post(h.app, '/api/v1/auth/register', body);
        unverified.push(String(body.email));
      }

      h.jobs.clear();
      const bodies = new Set<string>();
      let n = 0;
      const loginAs = (body: (i: number) => Record<string, string>) => {
        let own = 0;
        return async () => {
          n++;
          const ip = `10.${100 + Math.floor(n / 200)}.${n % 200}.9`;
          const t = performance.now();
          const res = await post(h.app, '/api/v1/auth/login', body(own++ % LOGIN_ACCOUNTS), {
            ip,
          });
          const ms = performance.now() - t;
          expect(res.statusCode).toBe(401);
          bodies.add(res.body);
          return ms;
        };
      };
      const result = await measureTiming({
        paths: {
          yok: loginAs((i) => ({ identifier: `kimse-yok-${i}@ornek.test`, password: PASSWORD })),
          yanlis: loginAs((i) => ({ identifier: verified[i]!, password: 'yanlis-sifre' })),
          dogrulanmamis: loginAs((i) => ({ identifier: unverified[i]!, password: PASSWORD })),
        },
        argon: () => passwords.verify(null, 'olcum-sifresi'),
      });
      expect(bodies.size).toBe(1);
      // Başarısız girişler hiçbir iş atmaz (doğrulanmamış hesaba kod gönderilmez, K-2).
      expect(h.jobs.jobs).toEqual([]);
      expect(result.spread, result.describe()).toBeLessThan(TIMING_RATIO * result.argon);
    },
  );

  it(
    'zamanlama (5.2): gerçek ve tuzak challenge’a yanlış kod aynı yanıt ve yakın süre',
    TIMING_TEST_OPTIONS,
    async () => {
      await h.app.close();
      const passwords = createPasswordHasher(PRODUCTION_ARGON2);
      h = await buildAuthApp(prisma, { passwords });
      const { email: registered } = await registerAndVerify(h);

      // Her challenge'a en çok 4 yanlış deneme (5.'si CODE_LOCKED olurdu); her deneme ayrı IP'den
      // (IP'nin saatlik 20 yanlış kod sınırı dolmasın). Gerçek challenge: yeni hesabın kaydı. Tuzak:
      // kayıtlı e-postayla kayıt (1.11). Kod ve şifre iki yolda aynı (bilinmeyen kod, doğru biçimli şifre).
      const PER_CHALLENGE = 4;
      let n = 0;
      const nextIpFor = () => {
        n++;
        return `10.${200 + Math.floor(n / 200)}.${n % 200}.11`;
      };
      const pools: Record<
        'gercek' | 'tuzak',
        { challengeId: string; code: string; left: number }[]
      > = { gercek: [], tuzak: [] };
      const newChallenge = async (kind: 'gercek' | 'tuzak') => {
        const body = registerBody(kind === 'tuzak' ? { email: registered } : {});
        const res = await post(h.app, '/api/v1/auth/register', body, { ip: nextIpFor() });
        expect(res.statusCode, res.body).toBe(202);
        const realCode =
          kind === 'gercek' ? h.jobs.lastCode(String(body.email), 'EMAIL_VERIFY') : null;
        if (kind === 'gercek') expect(realCode).not.toBeNull();
        return {
          challengeId: res.json().challengeId as string,
          code: wrongCode(realCode),
          left: PER_CHALLENGE,
        };
      };
      const bodies = new Set<string>();
      const verifyOn = (kind: 'gercek' | 'tuzak') => async () => {
        let c = pools[kind].at(-1);
        if (!c || c.left === 0) {
          c = await newChallenge(kind);
          pools[kind].push(c);
        }
        c.left--;
        const ip = nextIpFor();
        const payload = { challengeId: c.challengeId, code: c.code, password: PASSWORD };
        const t = performance.now();
        const res = await post(h.app, '/api/v1/auth/verify-email', payload, { ip });
        const ms = performance.now() - t;
        expect(res.statusCode, res.body).toBe(400);
        bodies.add(res.body);
        return ms;
      };
      const result = await measureTiming({
        paths: { gercek: verifyOn('gercek'), tuzak: verifyOn('tuzak') },
        argon: () => passwords.verify(null, 'olcum-sifresi'),
      });
      expect([...bodies].map((b) => JSON.parse(b).error.code)).toEqual(['INVALID_CODE']);
      expect(bodies.size).toBe(1);
      expect(result.spread, result.describe()).toBeLessThan(TIMING_RATIO * result.argon);
    },
  );

  it('60 sn kuralı sınır kaynaklıdır: gerçek ve olmayan hesapta aynı challenge döner', async () => {
    const ip = '203.0.113.80';
    const { email } = await registerAndVerify(h);
    const ghost = 'olmayan@ornek.test';
    const r1 = await post(h.app, '/api/v1/auth/password-reset/request', { email }, { ip });
    const g1 = await post(h.app, '/api/v1/auth/password-reset/request', { email: ghost }, { ip });
    h.clock.advance(30 * SECOND_MS);
    const r2 = await post(h.app, '/api/v1/auth/password-reset/request', { email }, { ip });
    const g2 = await post(h.app, '/api/v1/auth/password-reset/request', { email: ghost }, { ip });
    expect(r2.json().challengeId).toBe(r1.json().challengeId);
    expect(g2.json().challengeId).toBe(g1.json().challengeId);
  });
});
