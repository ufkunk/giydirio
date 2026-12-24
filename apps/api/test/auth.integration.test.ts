// K4 hesap uçları (sözleşme 5.1-5.7) gerçek Postgres ile: başarı, temel hatalar ve istek sınırları.
import { challengeResponseSchema, sessionResponseSchema } from '@kombin/contract';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { emailBlockHmac, targetEmailHmac } from '../src/auth/keys.ts';
import type { PrismaClient } from '../src/db.ts';
import { codeEmail, VERIFY_NOT_YOU_TEXT } from '../src/email/templates.ts';
import type { EmailCodeJob } from '../src/jobs/enqueue.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { runCleanupHourly } from '../src/jobs/cleanup-hourly.ts';
import { DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS } from '../src/lib/clock.ts';
import {
  PASSWORD,
  authed,
  buildAuthApp,
  nextIp,
  post,
  registerAndVerify,
  registerBody,
  uniqueName,
  wrongCode,
  type AuthHarness,
} from './auth-helpers.ts';
import { K4_TABLES, TEST_CONFIG, createTestPrisma, describeDb, truncate } from './helpers.ts';

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

describeDb('hesap uçları (Postgres, K4)', () => {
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

  const codeRow = (challengeId: string) =>
    prisma.verificationCode.findUnique({ where: { challengeId } });

  // ---------------- 5.1 ----------------
  describe('5.1 POST /auth/register', () => {
    it('202: hesap doğrulanmamış açılır, iki yasal kabul, ad 24 sa ayrılır, kod kuyruğa girer', async () => {
      const body = registerBody();
      const res = await post(h.app, '/api/v1/auth/register', body);
      expect(res.statusCode, res.body).toBe(202);
      const json = challengeResponseSchema.parse(res.json());
      expect(json.codeTtlSeconds).toBe(900);
      expect(json.resendAvailableAt).toBe(new Date(h.clock.now().getTime() + 60_000).toISOString());

      const user = await prisma.user.findUniqueOrThrow({ where: { email: String(body.email) } });
      expect(user.emailVerifiedAt).toBeNull();
      expect(user.username).toBe(body.username);
      expect(await prisma.legalAcceptance.count({ where: { userId: user.id } })).toBe(2);
      const name = await prisma.username.findUniqueOrThrow({
        where: { usernameKey: String(body.username).toLowerCase() },
      });
      expect(name.reservedUntil?.getTime()).toBe(h.clock.now().getTime() + DAY_MS);
      const row = await codeRow(json.challengeId);
      expect(row).toMatchObject({ isDecoy: false, userId: user.id, purpose: 'EMAIL_VERIFY' });
      expect(h.jobs.lastCode(String(body.email), 'EMAIL_VERIFY')).toMatch(/^\d{6}$/);
      expect(h.jobs.of(JOBS.emailCode)[0]?.registration).toBe(true);
      // Doğum tarihi hiçbir yere yazılmaz (users'ta kolon yok; kayıt satırında da yok).
      expect(JSON.stringify(user)).not.toContain('2001-04-17');
    });

    it("400: örnek hesap alanı (@ornek.invalid) kayıt, 5.3, 5.6 ve web 18.2'de reddedilir; hiçbir şey yazılmaz (K9 K-2)", async () => {
      for (const email of ['biri@ornek.invalid', ' Biri@ORNEK.Invalid ']) {
        const reg = await post(h.app, '/api/v1/auth/register', registerBody({ email }));
        expect(reg.statusCode, reg.body).toBe(400);
        expect(reg.json().error.code).toBe('VALIDATION_ERROR');
        for (const url of [
          '/api/v1/auth/verify-email/resend',
          '/api/v1/auth/password-reset/request',
        ]) {
          const res = await post(h.app, url, { email });
          expect(res.statusCode, url).toBe(400);
          expect(res.json().error.code).toBe('VALIDATION_ERROR');
        }
      }
      const web = await h.app.inject({
        method: 'POST',
        url: '/sifre-sifirla',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: TEST_CONFIG.publicBaseUrl,
        },
        payload: 'email=biri%40ornek.invalid',
      });
      expect(web.statusCode).toBe(400);
      expect(await prisma.user.count()).toBe(0);
      expect(await prisma.username.count()).toBe(0);
      expect(await prisma.verificationCode.count()).toBe(0);
      expect(h.jobs.of(JOBS.emailCode)).toHaveLength(0);
      // Alt alan veya benzer ad örnek alanı değildir.
      const sub = await post(
        h.app,
        '/api/v1/auth/register',
        registerBody({ email: `${uniqueName('alt')}@x.ornek.invalid` }),
      );
      expect(sub.statusCode, sub.body).toBe(202);
    });

    it('400: bilinmeyen alan, bozuk Idempotency-Key, gelecekteki doğum tarihi; INVALID_TIME_ZONE', async () => {
      const extra = await post(h.app, '/api/v1/auth/register', registerBody({ x: 1 }));
      expect(extra.statusCode).toBe(400);
      expect(extra.json().error.code).toBe('VALIDATION_ERROR');
      const key = await post(h.app, '/api/v1/auth/register', registerBody(), {
        headers: { 'idempotency-key': 'bozuk' },
      });
      expect(key.statusCode).toBe(400);
      const future = await post(
        h.app,
        '/api/v1/auth/register',
        registerBody({ birthDate: '2026-12-15' }),
      );
      expect(future.statusCode).toBe(400);
      expect(future.json().error.details.fields[0].path).toBe('birthDate');
      const tz = await post(
        h.app,
        '/api/v1/auth/register',
        registerBody({ timeZone: 'Mars/Base' }),
      );
      expect(tz.statusCode).toBe(400);
      expect(tz.json().error.code).toBe('INVALID_TIME_ZONE');
      expect(await prisma.user.count()).toBe(0);
    });

    it('409 LEGAL_VERSION_MISMATCH, 422 AGE_RESTRICTED, 422 BANNED_CONTENT (alan adıyla)', async () => {
      // Liste 60 sn önbellekle okunur: ilk kayıttan önce yazılır.
      await prisma.bannedWord.create({ data: { term: 'kotukelime', matchMode: 'WHOLE_WORD' } });
      const legal = await post(
        h.app,
        '/api/v1/auth/register',
        registerBody({ acceptedLegal: { TERMS_OF_USE: 2, COMMUNITY_GUIDELINES: 1 } }),
      );
      expect(legal.statusCode).toBe(409);
      expect(legal.json().error.code).toBe('LEGAL_VERSION_MISMATCH');
      // 2026-12-14'te 2010-12-15 doğumlu 15 yaşında; 2010-12-14 doğumlu 16.
      const young = await post(
        h.app,
        '/api/v1/auth/register',
        registerBody({ birthDate: '2010-12-15' }),
      );
      expect(young.statusCode).toBe(422);
      expect(young.json().error.code).toBe('AGE_RESTRICTED');
      const sixteen = await post(
        h.app,
        '/api/v1/auth/register',
        registerBody({ birthDate: '2010-12-14' }),
      );
      expect(sixteen.statusCode).toBe(202);

      const banned = await post(
        h.app,
        '/api/v1/auth/register',
        registerBody({ displayName: 'Kötükelime Ayşe' }),
      );
      expect(banned.statusCode).toBe(422);
      expect(banned.json().error).toMatchObject({
        code: 'BANNED_CONTENT',
        details: { field: 'displayName' },
      });
      expect(JSON.stringify(banned.json())).not.toContain('kotukelime');
    });

    it('409 USERNAME_TAKEN (büyük/küçük harfe duyarsız); anahtarsız tekrar da 409', async () => {
      const body = registerBody();
      expect((await post(h.app, '/api/v1/auth/register', body)).statusCode).toBe(202);
      const again = await post(
        h.app,
        '/api/v1/auth/register',
        registerBody({ username: String(body.username).toUpperCase() }),
      );
      expect(again.statusCode).toBe(409);
      expect(again.json().error.code).toBe('USERNAME_TAKEN');
    });

    it('kayıtlı ve engelli e-posta: aynı 202 biçimi, hesap açılmaz, tuzak satır ve bilgi e-postası', async () => {
      const { email } = await registerAndVerify(h);
      h.jobs.clear();
      const res = await post(h.app, '/api/v1/auth/register', registerBody({ email }));
      expect(res.statusCode).toBe(202);
      const json = challengeResponseSchema.parse(res.json());
      expect(await prisma.user.count()).toBe(1);
      expect(await codeRow(json.challengeId)).toMatchObject({ isDecoy: true, userId: null });
      expect(h.jobs.of(JOBS.emailAccount)).toEqual([
        { to: email, kind: 'ALREADY_REGISTERED', registration: true },
      ]);
      expect(h.jobs.of(JOBS.emailCode)).toEqual([]);
      // 24 saatte 1: ikinci deneme bilgi e-postası göndermez.
      await post(h.app, '/api/v1/auth/register', registerBody({ email }));
      expect(h.jobs.of(JOBS.emailAccount)).toHaveLength(1);

      const blocked = 'engelli@ornek.test';
      await prisma.emailBlockListEntry.create({
        data: {
          emailHmac: emailBlockHmac(TEST_CONFIG, blocked),
          createdAt: h.clock.now(),
          expiresAt: new Date(h.clock.now().getTime() + 365 * DAY_MS),
        },
      });
      const b = await post(h.app, '/api/v1/auth/register', registerBody({ email: blocked }));
      expect(b.statusCode).toBe(202);
      expect(await prisma.user.count()).toBe(1);
      expect(h.jobs.of(JOBS.emailAccount).at(-1)).toEqual({
        to: blocked,
        kind: 'REGISTRATION_BLOCKED',
        registration: true,
      });
    });

    it('Ö-D yeniden deneme: aynı anahtar 202 ve aynı challenge; şifre yazılmaz; başka/yok anahtar 409; süre dolunca 409', async () => {
      const key = '6b1f8a52-3c4d-4e5f-9a0b-1c2d3e4f5a6b';
      const ip = nextIp();
      const body = registerBody();
      const first = await post(h.app, '/api/v1/auth/register', body, {
        ip,
        headers: { 'idempotency-key': key },
      });
      expect(first.statusCode).toBe(202);
      const hashBefore = (await prisma.user.findFirstOrThrow()).passwordHash;
      const retry = await post(
        h.app,
        '/api/v1/auth/register',
        { ...body, password: 'baska-bir-sifre' },
        { ip, headers: { 'idempotency-key': key } },
      );
      expect(retry.statusCode).toBe(202);
      expect(retry.json()).toEqual(first.json());
      expect((await prisma.user.findFirstOrThrow()).passwordHash).toBe(hashBefore);
      expect(await prisma.user.count()).toBe(1);

      const otherKey = await post(h.app, '/api/v1/auth/register', body, {
        ip,
        headers: { 'idempotency-key': '7c2f8a52-3c4d-4e5f-9a0b-1c2d3e4f5a6b' },
      });
      expect(otherKey.statusCode).toBe(409);
      expect((await post(h.app, '/api/v1/auth/register', body, { ip })).statusCode).toBe(409);

      h.clock.advance(DAY_MS + MINUTE_MS);
      const expired = await post(h.app, '/api/v1/auth/register', body, {
        ip,
        headers: { 'idempotency-key': key },
      });
      expect(expired.statusCode).toBe(409);
    });

    it('K-1: süresi dolmuş iki ayırma (kayıtlı ve yeni e-posta) temizliğe kadar 409, temizlikten sonra 202', async () => {
      const { email: registered } = await registerAndVerify(h);
      const a = registerBody({ email: registered });
      const b = registerBody();
      expect((await post(h.app, '/api/v1/auth/register', a)).statusCode).toBe(202);
      expect((await post(h.app, '/api/v1/auth/register', b)).statusCode).toBe(202);
      h.clock.advance(DAY_MS + MINUTE_MS);
      for (const body of [a, b]) {
        const res = await post(
          h.app,
          '/api/v1/auth/register',
          registerBody({ username: body.username }),
        );
        expect(res.statusCode).toBe(409);
      }
      await runCleanupHourly({ prisma, clock: h.clock, log: silentLog });
      for (const body of [a, b]) {
        const res = await post(
          h.app,
          '/api/v1/auth/register',
          registerBody({ username: body.username }),
        );
        expect(res.statusCode, res.body).toBe(202);
      }
      // Doğrulanmamış hesap silindi; kodları tuzağa çevrildi (kimlik taşıyan satır yok).
      expect(await prisma.user.count({ where: { email: String(b.email) } })).toBe(0);
    });

    it('503 REGISTRATION_UNAVAILABLE: kayıt e-posta payı dolu (Retry-After 3600)', async () => {
      await prisma.emailDailyUsage.create({
        data: { day: new Date('2026-12-14'), totalCount: 150, registrationCount: 150 },
      });
      const res = await post(h.app, '/api/v1/auth/register', registerBody());
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('REGISTRATION_UNAVAILABLE');
      expect(res.headers['retry-after']).toBe('3600');
    });

    it('429: IP saatte 10, kurulum saatte 5', async () => {
      const ip = nextIp();
      for (let i = 0; i < 10; i++) {
        expect(
          (await post(h.app, '/api/v1/auth/register', registerBody(), { ip })).statusCode,
        ).toBe(202);
      }
      const over = await post(h.app, '/api/v1/auth/register', registerBody(), { ip });
      expect(over.statusCode).toBe(429);
      expect(over.json().error.code).toBe('RATE_LIMITED');
      expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);

      const install = { 'x-install-id': '0b1f8a52-3c4d-4e5f-9a0b-1c2d3e4f5a6b' };
      for (let i = 0; i < 5; i++) {
        const r = await post(h.app, '/api/v1/auth/register', registerBody(), { headers: install });
        expect(r.statusCode).toBe(202);
      }
      const installOver = await post(h.app, '/api/v1/auth/register', registerBody(), {
        headers: install,
      });
      expect(installOver.statusCode).toBe(429);
    });

    it('sıkı mod: kayıt payının yarısı dolunca aynı IP 3. kayıtta 429 REGISTRATION_NETWORK_BLOCKED (24 sa)', async () => {
      await prisma.emailDailyUsage.create({
        data: { day: new Date('2026-12-14'), totalCount: 80, registrationCount: 80 },
      });
      const ip = nextIp();
      expect((await post(h.app, '/api/v1/auth/register', registerBody(), { ip })).statusCode).toBe(
        202,
      );
      expect((await post(h.app, '/api/v1/auth/register', registerBody(), { ip })).statusCode).toBe(
        202,
      );
      const third = await post(h.app, '/api/v1/auth/register', registerBody(), { ip });
      expect(third.statusCode).toBe(429);
      expect(third.json().error.code).toBe('REGISTRATION_NETWORK_BLOCKED');
      expect(Number(third.headers['retry-after'])).toBeGreaterThan(23 * 3600);
      // Başka ağdan kayıt sürer.
      expect(
        (await post(h.app, '/api/v1/auth/register', registerBody(), { ip: '203.0.113.9' }))
          .statusCode,
      ).toBe(202);
    });
  });

  // ---------------- 5.2 ----------------
  describe('5.2 POST /auth/verify-email', () => {
    it('200: jeton + Me; e-posta doğrulanır, ad kalıcı olur, kod tüketilir', async () => {
      const body = registerBody();
      const ip = nextIp();
      const reg = await post(h.app, '/api/v1/auth/register', body, { ip });
      const code = h.jobs.lastCode(String(body.email));
      const res = await post(
        h.app,
        '/api/v1/auth/verify-email',
        { password: PASSWORD, challengeId: reg.json().challengeId, code },
        { ip },
      );
      expect(res.statusCode, res.body).toBe(200);
      const json = sessionResponseSchema.parse(res.json());
      expect(json.me).toMatchObject({
        username: body.username,
        role: 'USER',
        legal: { pendingDocuments: [], firstAcceptance: false },
        preferences: { cityId: null, lastActivity: null, avatarId: null },
        locationConsent: { status: 'NONE', textVersion: null, updatedAt: null },
        pendingAlerts: [],
        friendCount: 0,
      });
      expect(json.expiresAt).toBe(new Date(h.clock.now().getTime() + 90 * DAY_MS).toISOString());
      const name = await prisma.username.findFirstOrThrow();
      expect(name).toMatchObject({ reservedUntil: null, reservedByKeyHash: null });
      expect((await codeRow(reg.json().challengeId))?.consumedAt).not.toBeNull();
      // Tek kullanımlık: ikinci giriş INVALID_CODE.
      const twice = await post(
        h.app,
        '/api/v1/auth/verify-email',
        { password: PASSWORD, challengeId: reg.json().challengeId, code },
        { ip },
      );
      expect(twice.json().error.code).toBe('INVALID_CODE');
    });

    it('K4 K-1 (rev. 1.9.3): başarılı doğrulama hesabın diğer kodlarını tuzağa çevirir (5.7 gibi)', async () => {
      const body = registerBody();
      const reg = await post(h.app, '/api/v1/auth/register', body);
      expect(reg.statusCode).toBe(202);
      h.clock.advance(61 * SECOND_MS);
      // Başka IP'den yeniden gönderme: aynı hesaba ikinci kod satırı.
      const resend = await post(h.app, '/api/v1/auth/verify-email/resend', { email: body.email });
      expect(resend.statusCode).toBe(202);
      const other = resend.json().challengeId as string;
      expect(await codeRow(other)).toMatchObject({ isDecoy: false });
      const code = h.jobs.lastCode(String(body.email));
      expect(code).not.toBeNull();
      const res = await post(h.app, '/api/v1/auth/verify-email', {
        password: PASSWORD,
        challengeId: other,
        code,
      });
      expect(res.statusCode, res.body).toBe(200);
      // Kullanılan kod tüketilmiş ve hesaba bağlı; öbür kod hesap bağı olmayan tuzak.
      expect(await codeRow(other)).toMatchObject({ isDecoy: false });
      expect((await codeRow(other))?.consumedAt).not.toBeNull();
      expect(await codeRow(reg.json().challengeId)).toMatchObject({ isDecoy: true, userId: null });
    });

    it('Ö-3: doğru kod + yanlış şifre yanlış kodla birebir aynı (400 INVALID_CODE, deneme +1, IP sayacı); şifre zorunlu', async () => {
      const body = registerBody();
      const ip = nextIp();
      const reg = await post(h.app, '/api/v1/auth/register', body, { ip });
      const challengeId = reg.json().challengeId;
      const code = h.jobs.lastCode(String(body.email));
      const wrongPw = await post(
        h.app,
        '/api/v1/auth/verify-email',
        { challengeId, code, password: 'baska-bir-sifre' },
        { ip },
      );
      const wrongCodeRes = await post(
        h.app,
        '/api/v1/auth/verify-email',
        { challengeId, code: wrongCode(code), password: PASSWORD },
        { ip },
      );
      expect(wrongPw.statusCode).toBe(400);
      expect(wrongPw.body).toBe(wrongCodeRes.body);
      expect(wrongPw.json().error.code).toBe('INVALID_CODE');
      expect((await codeRow(challengeId))?.attemptCount).toBe(2);
      const [counter] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT coalesce(sum(count), 0)::int AS n FROM rate_limit_counters
         WHERE rule = 'code_wrong_ip_hour'`;
      expect(counter?.n).toBe(2);
      const missing = await post(h.app, '/api/v1/auth/verify-email', { challengeId, code }, { ip });
      expect(missing.statusCode).toBe(400);
      expect(missing.json().error.code).toBe('VALIDATION_ERROR');
      const ok = await post(
        h.app,
        '/api/v1/auth/verify-email',
        { challengeId, code, password: PASSWORD },
        { ip },
      );
      expect(ok.statusCode).toBe(200);
    });

    it('Ö-3: başkasının açtığı hesap e-posta sahibinin koduyla ele geçirilemez; sahibi sıfırlamayla devralır', async () => {
      const victim = registerBody({ password: 'saldirganin-sifresi' });
      const victimEmail = String(victim.email);
      await post(h.app, '/api/v1/auth/register', victim, { ip: nextIp() });
      // Kurban girişte 401 alır, "Kodu yeniden gönder" ile kodu alır ve kendi şifresiyle girer.
      const ip = nextIp();
      h.clock.advance(2 * MINUTE_MS);
      const resend = await post(
        h.app,
        '/api/v1/auth/verify-email/resend',
        { email: victimEmail },
        { ip },
      );
      const code = h.jobs.lastCode(victimEmail, 'EMAIL_VERIFY');
      expect(code).not.toBeNull();
      const attempt = await post(
        h.app,
        '/api/v1/auth/verify-email',
        { challengeId: resend.json().challengeId, code, password: 'kurbanin-sifresi' },
        { ip },
      );
      expect(attempt.statusCode).toBe(400);
      expect(attempt.json().error.code).toBe('INVALID_CODE');
      const user = await prisma.user.findUniqueOrThrow({ where: { email: victimEmail } });
      expect(user.emailVerifiedAt).toBeNull();
      expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
      // Yeniden gönderme e-postasında uyarı cümlesi var.
      const mail = h.jobs.jobs.filter((j) => j.name === JOBS.emailCode).at(-1);
      expect(mail?.data).toMatchObject({ to: victimEmail, purpose: 'EMAIL_VERIFY' });
      expect(codeEmail(mail!.data as EmailCodeJob).text).toContain(VERIFY_NOT_YOU_TEXT);
      // Sahibi şifre sıfırlamayla devralır; saldırganın şifresi geçersiz olur.
      const req = await post(
        h.app,
        '/api/v1/auth/password-reset/request',
        { email: victimEmail },
        { ip },
      );
      const done = await post(
        h.app,
        '/api/v1/auth/password-reset/confirm',
        {
          challengeId: req.json().challengeId,
          code: h.jobs.lastCode(victimEmail, 'PASSWORD_RESET'),
          newPassword: 'kurbanin-sifresi',
        },
        { ip },
      );
      expect(done.statusCode).toBe(204);
      const attacker = await post(h.app, '/api/v1/auth/login', {
        identifier: victimEmail,
        password: 'saldirganin-sifresi',
      });
      expect(attacker.statusCode).toBe(401);
      const owner = await post(h.app, '/api/v1/auth/login', {
        identifier: victimEmail,
        password: 'kurbanin-sifresi',
      });
      expect(owner.statusCode).toBe(200);
    });

    it('yanlış kod sayılır, 5.de CODE_LOCKED, sonra doğru kod da CODE_LOCKED; süre dolunca CODE_EXPIRED', async () => {
      const body = registerBody();
      const reg = await post(h.app, '/api/v1/auth/register', body);
      const challengeId = reg.json().challengeId;
      const code = h.jobs.lastCode(String(body.email));
      for (let i = 1; i <= 4; i++) {
        const r = await post(h.app, '/api/v1/auth/verify-email', {
          password: PASSWORD,
          challengeId,
          code: wrongCode(code),
        });
        expect(r.statusCode).toBe(400);
        expect(r.json().error.code).toBe('INVALID_CODE');
        expect((await codeRow(challengeId))?.attemptCount).toBe(i);
      }
      const fifth = await post(h.app, '/api/v1/auth/verify-email', {
        password: PASSWORD,
        challengeId,
        code: wrongCode(code),
      });
      expect(fifth.json().error.code).toBe('CODE_LOCKED');
      const right = await post(h.app, '/api/v1/auth/verify-email', {
        password: PASSWORD,
        challengeId,
        code,
      });
      expect(right.json().error.code).toBe('CODE_LOCKED');

      const other = registerBody();
      const reg2 = await post(h.app, '/api/v1/auth/register', other);
      h.clock.advance(15 * MINUTE_MS + SECOND_MS);
      const expired = await post(h.app, '/api/v1/auth/verify-email', {
        password: PASSWORD,
        challengeId: reg2.json().challengeId,
        code: h.jobs.lastCode(String(other.email)),
      });
      expect(expired.json().error.code).toBe('CODE_EXPIRED');
    });

    it('sıfırlama challenge’ı doğrulama ucunda: deneme sayılır, INVALID_CODE; 400 biçim', async () => {
      const { email } = await registerAndVerify(h);
      const ip = nextIp();
      const reset = await post(h.app, '/api/v1/auth/password-reset/request', { email }, { ip });
      const challengeId = reset.json().challengeId;
      const res = await post(
        h.app,
        '/api/v1/auth/verify-email',
        { password: PASSWORD, challengeId, code: h.jobs.lastCode(email, 'PASSWORD_RESET') },
        { ip },
      );
      expect(res.json().error.code).toBe('INVALID_CODE');
      expect((await codeRow(challengeId))?.attemptCount).toBe(1);
      const bad = await post(h.app, '/api/v1/auth/verify-email', {
        password: PASSWORD,
        challengeId,
        code: '12345',
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.code).toBe('VALIDATION_ERROR');
    });

    it('429: IP saatte 20 yanlış kod', async () => {
      const ip = nextIp();
      const challenges: string[] = [];
      for (let i = 0; i < 5; i++) {
        const r = await post(
          h.app,
          '/api/v1/auth/verify-email/resend',
          { email: `${uniqueName('yok')}@ornek.test` },
          { ip },
        );
        challenges.push(r.json().challengeId);
      }
      let n = 0;
      for (const challengeId of challenges.slice(0, 4)) {
        for (let i = 0; i < 5; i++) {
          const r = await post(
            h.app,
            '/api/v1/auth/verify-email',
            { password: PASSWORD, challengeId, code: '000000' },
            { ip },
          );
          expect(r.statusCode).toBe(400);
          n++;
        }
      }
      expect(n).toBe(20);
      const over = await post(
        h.app,
        '/api/v1/auth/verify-email',
        { password: PASSWORD, challengeId: challenges[4], code: '000000' },
        { ip },
      );
      expect(over.statusCode).toBe(429);
      expect(over.json().error.code).toBe('RATE_LIMITED');
      expect((await codeRow(challenges[4]!))?.attemptCount).toBe(0);
    });

    it('aynı IP’den 3 kod üst üste kilitlenince o IP o e-posta için 24 sa INVALID_CODE (sayaç artmaz); kilit bilgisi e-postası', async () => {
      const body = registerBody();
      const email = String(body.email);
      const ip = nextIp();
      let reg = await post(h.app, '/api/v1/auth/register', body, { ip });
      let challengeId: string = reg.json().challengeId;
      for (let round = 0; round < 3; round++) {
        for (let i = 0; i < 5; i++) {
          await post(
            h.app,
            '/api/v1/auth/verify-email',
            { password: PASSWORD, challengeId, code: wrongCode(h.jobs.lastCode(email)) },
            { ip },
          );
        }
        h.clock.advance(HOUR_MS);
        if (round < 2) {
          reg = await post(h.app, '/api/v1/auth/verify-email/resend', { email }, { ip });
          challengeId = reg.json().challengeId;
        }
      }
      expect(h.jobs.of(JOBS.emailAccount)).toEqual([
        { to: email, kind: 'CODE_LOCKOUT', registration: false },
      ]);
      // Başka IP'den gerçek kod; kilitli IP doğru kodla da INVALID_CODE alır, deneme sayılmaz.
      const ip2 = nextIp();
      const fresh = await post(h.app, '/api/v1/auth/verify-email/resend', { email }, { ip: ip2 });
      const freshCode = h.jobs.lastCode(email);
      const blocked = await post(
        h.app,
        '/api/v1/auth/verify-email',
        { password: PASSWORD, challengeId: fresh.json().challengeId, code: freshCode },
        { ip },
      );
      expect(blocked.json().error.code).toBe('INVALID_CODE');
      expect((await codeRow(fresh.json().challengeId))?.attemptCount).toBe(0);
      const ok = await post(
        h.app,
        '/api/v1/auth/verify-email',
        { password: PASSWORD, challengeId: fresh.json().challengeId, code: freshCode },
        { ip: ip2 },
      );
      expect(ok.statusCode).toBe(200);
      const lockout = await prisma.codeIpLockout.findFirstOrThrow({
        where: { targetEmailHmac: targetEmailHmac(TEST_CONFIG, email) },
      });
      expect(lockout.blockedUntil?.getTime()).toBeGreaterThan(h.clock.now().getTime());
    });
  });

  // ---------------- 5.3 ----------------
  describe('5.3 POST /auth/verify-email/resend', () => {
    it('60 sn içinde previousChallengeId aynen döner, iş yok; 60 sn sonra yeni kod ve eski satır silinir', async () => {
      const body = registerBody();
      const email = String(body.email);
      const ip = nextIp();
      const reg = await post(h.app, '/api/v1/auth/register', body, { ip });
      const first = reg.json().challengeId;
      h.jobs.clear();
      h.clock.advance(10 * SECOND_MS);
      const prev = '5a1f8a52-3c4d-4e5f-9a0b-1c2d3e4f5a6b';
      const soon = await post(
        h.app,
        '/api/v1/auth/verify-email/resend',
        { email, previousChallengeId: prev },
        { ip },
      );
      expect(soon.statusCode).toBe(202);
      expect(soon.json().challengeId).toBe(prev);
      expect(soon.json().resendAvailableAt).toBe(reg.json().resendAvailableAt);
      const soonNoPrev = await post(h.app, '/api/v1/auth/verify-email/resend', { email }, { ip });
      expect(soonNoPrev.json().challengeId).toBe(first);
      expect(h.jobs.jobs).toEqual([]);

      h.clock.advance(60 * SECOND_MS);
      const later = await post(h.app, '/api/v1/auth/verify-email/resend', { email }, { ip });
      expect(later.json().challengeId).not.toBe(first);
      expect(await codeRow(first)).toBeNull();
      expect(h.jobs.lastCode(email)).toMatch(/^\d{6}$/);
    });

    it('olmayan e-posta: aynı biçim, tuzak, e-posta yok; 400 bozuk e-posta', async () => {
      const res = await post(h.app, '/api/v1/auth/verify-email/resend', {
        email: 'yok@ornek.test',
      });
      expect(res.statusCode).toBe(202);
      expect(await codeRow(challengeResponseSchema.parse(res.json()).challengeId)).toMatchObject({
        isDecoy: true,
      });
      expect(h.jobs.jobs).toEqual([]);
      const bad = await post(h.app, '/api/v1/auth/verify-email/resend', { email: 'bozuk' });
      expect(bad.statusCode).toBe(400);
    });

    it('sınır kaynaklı: e-posta + IP saatte 3 koddan sonra etkin satırın challenge’ı döner, kod gitmez', async () => {
      const body = registerBody();
      const email = String(body.email);
      const ip = nextIp();
      await post(h.app, '/api/v1/auth/register', body, { ip });
      let last = '';
      for (let i = 0; i < 2; i++) {
        h.clock.advance(61 * SECOND_MS);
        last = (await post(h.app, '/api/v1/auth/verify-email/resend', { email }, { ip })).json()
          .challengeId;
      }
      h.jobs.clear();
      h.clock.advance(61 * SECOND_MS);
      const limited = await post(h.app, '/api/v1/auth/verify-email/resend', { email }, { ip });
      expect(limited.json().challengeId).toBe(last);
      expect(h.jobs.jobs).toEqual([]);
    });
  });

  // ---------------- 5.4 ----------------
  describe('5.4 POST /auth/login', () => {
    it('200: kullanıcı adı (harf duyarsız) ve e-posta (büyük harfli) ile; Me döner', async () => {
      const { username, email } = await registerAndVerify(h);
      const a = await post(h.app, '/api/v1/auth/login', {
        identifier: username.toUpperCase(),
        password: PASSWORD,
      });
      expect(a.statusCode, a.body).toBe(200);
      sessionResponseSchema.parse(a.json());
      const b = await post(h.app, '/api/v1/auth/login', {
        identifier: email.toUpperCase(),
        password: PASSWORD,
      });
      expect(b.statusCode).toBe(200);
    });

    it('401 aynı gövde: yanlış şifre, olmayan hesap, doğrulanmamış hesaba doğru şifre (iş atılmaz)', async () => {
      const { email } = await registerAndVerify(h);
      const unverified = registerBody();
      await post(h.app, '/api/v1/auth/register', unverified);
      h.jobs.clear();
      const bodies = await Promise.all([
        post(h.app, '/api/v1/auth/login', { identifier: email, password: 'yanlis-sifre' }),
        post(h.app, '/api/v1/auth/login', { identifier: 'yok@ornek.test', password: PASSWORD }),
        post(h.app, '/api/v1/auth/login', { identifier: unverified.email, password: PASSWORD }),
      ]);
      for (const r of bodies) {
        expect(r.statusCode).toBe(401);
        expect(r.json()).toEqual(bodies[0]!.json());
      }
      expect(bodies[0]!.json().error.code).toBe('INVALID_CREDENTIALS');
      expect(h.jobs.jobs).toEqual([]);
    });

    it('5 hatadan sonra tanımlayıcı + IP kilidi (LOGIN_LOCKED); kullanıcı adıyla 401; başka IP 200; olmayan e-postada da kilit', async () => {
      const { email, username } = await registerAndVerify(h);
      const ip = nextIp();
      for (let i = 0; i < 5; i++) {
        const r = await post(
          h.app,
          '/api/v1/auth/login',
          { identifier: email, password: 'yanlis-sifre' },
          { ip },
        );
        expect(r.statusCode).toBe(401);
      }
      const locked = await post(
        h.app,
        '/api/v1/auth/login',
        { identifier: email.toUpperCase(), password: PASSWORD },
        { ip },
      );
      expect(locked.statusCode).toBe(429);
      expect(locked.json().error.code).toBe('LOGIN_LOCKED');
      expect(locked.headers['retry-after']).toBe('900');
      const byName = await post(
        h.app,
        '/api/v1/auth/login',
        { identifier: username, password: 'yanlis-sifre' },
        { ip },
      );
      expect(byName.statusCode).toBe(401);
      const elsewhere = await post(h.app, '/api/v1/auth/login', {
        identifier: email,
        password: PASSWORD,
      });
      expect(elsewhere.statusCode).toBe(200);
      h.clock.advance(15 * MINUTE_MS + SECOND_MS);
      expect(
        (await post(h.app, '/api/v1/auth/login', { identifier: email, password: PASSWORD }, { ip }))
          .statusCode,
      ).toBe(200);

      const ip2 = nextIp();
      for (let i = 0; i < 5; i++) {
        await post(
          h.app,
          '/api/v1/auth/login',
          { identifier: 'hayalet@ornek.test', password: PASSWORD },
          { ip: ip2 },
        );
      }
      const ghost = await post(
        h.app,
        '/api/v1/auth/login',
        { identifier: 'hayalet@ornek.test', password: PASSWORD },
        { ip: ip2 },
      );
      expect(ghost.json().error.code).toBe('LOGIN_LOCKED');
    });

    it('IP saatte 30 hatalı → 429 RATE_LIMITED (15 dk)', async () => {
      const ip = nextIp();
      for (let i = 0; i < 30; i++) {
        const r = await post(
          h.app,
          '/api/v1/auth/login',
          { identifier: `yok${i}@ornek.test`, password: PASSWORD },
          { ip },
        );
        expect(r.statusCode).toBe(401);
      }
      const over = await post(
        h.app,
        '/api/v1/auth/login',
        { identifier: 'baska@ornek.test', password: PASSWORD },
        { ip },
      );
      expect(over.statusCode).toBe(429);
      expect(over.json().error.code).toBe('RATE_LIMITED');
      expect(over.headers['retry-after']).toBe('900');
    });

    it('hesaba saatte 50 hatalı: kilit yok, sahibine bir kez email.alert', async () => {
      const { email, userId } = await registerAndVerify(h);
      h.jobs.clear();
      for (let ipIndex = 0; ipIndex < 10; ipIndex++) {
        const ip = nextIp();
        for (let i = 0; i < 5; i++) {
          await post(
            h.app,
            '/api/v1/auth/login',
            { identifier: email, password: 'yanlis-sifre' },
            { ip },
          );
        }
      }
      expect(h.jobs.of(JOBS.emailAlert)).toEqual([{ userId, kind: 'LOGIN_FAILURES' }]);
      expect(
        (await post(h.app, '/api/v1/auth/login', { identifier: email, password: PASSWORD }))
          .statusCode,
      ).toBe(200);
    });

    it('403 ACCOUNT_SUSPENDED (destek adresiyle); moderatör oturumu 14 gün mutlak; 400 biçim', async () => {
      const { email, userId } = await registerAndVerify(h);
      await prisma.user.update({ where: { id: userId }, data: { role: 'MODERATOR' } });
      const mod = await post(h.app, '/api/v1/auth/login', {
        identifier: email,
        password: PASSWORD,
      });
      expect(mod.json().expiresAt).toBe(
        new Date(h.clock.now().getTime() + 14 * DAY_MS).toISOString(),
      );

      await prisma.user.update({
        where: { id: userId },
        data: { role: 'USER', suspendedAt: h.clock.now() },
      });
      const res = await post(h.app, '/api/v1/auth/login', {
        identifier: email,
        password: PASSWORD,
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toMatchObject({
        code: 'ACCOUNT_SUSPENDED',
        details: { supportEmail: TEST_CONFIG.supportEmail },
      });
      const bad = await post(h.app, '/api/v1/auth/login', { identifier: email });
      expect(bad.statusCode).toBe(400);
    });
  });

  // ---------------- 5.5 ----------------
  describe('5.5 POST /auth/logout', () => {
    it('204 ve oturum silinir; geçersiz veya eksik jetonla da 204', async () => {
      const { token } = await registerAndVerify(h);
      const res = await post(h.app, '/api/v1/auth/logout', undefined, { token });
      expect(res.statusCode).toBe(204);
      expect((await authed(h.app, 'GET', '/api/v1/me', token)).statusCode).toBe(401);
      expect((await post(h.app, '/api/v1/auth/logout', undefined, { token })).statusCode).toBe(204);
      expect((await post(h.app, '/api/v1/auth/logout', undefined)).statusCode).toBe(204);
    });
  });

  // ---------------- 5.6 / 5.7 ----------------
  describe('5.6 / 5.7 şifre sıfırlama', () => {
    it('istek nötr (202 aynı biçim); onay 204: şifre değişir, bütün oturumlar silinir', async () => {
      const { email, token } = await registerAndVerify(h);
      h.jobs.clear();
      const unknown = await post(h.app, '/api/v1/auth/password-reset/request', {
        email: 'yok@ornek.test',
      });
      expect(unknown.statusCode).toBe(202);
      expect(challengeResponseSchema.parse(unknown.json()).codeTtlSeconds).toBe(3600);
      expect(h.jobs.jobs).toEqual([]);

      const ip = nextIp();
      const req = await post(h.app, '/api/v1/auth/password-reset/request', { email }, { ip });
      expect(req.statusCode).toBe(202);
      const code = h.jobs.lastCode(email, 'PASSWORD_RESET');
      expect(h.jobs.of(JOBS.emailCode)[0]?.registration).toBe(false);

      const short = await post(h.app, '/api/v1/auth/password-reset/confirm', {
        challengeId: req.json().challengeId,
        code,
        newPassword: 'kisa',
      });
      expect(short.statusCode).toBe(400);
      expect((await codeRow(req.json().challengeId))?.attemptCount).toBe(0);

      const ok = await post(
        h.app,
        '/api/v1/auth/password-reset/confirm',
        { challengeId: req.json().challengeId, code, newPassword: 'yeni-uzun-sifre' },
        { ip },
      );
      expect(ok.statusCode, ok.body).toBe(204);
      expect((await authed(h.app, 'GET', '/api/v1/me', token)).statusCode).toBe(401);
      expect(
        (await post(h.app, '/api/v1/auth/login', { identifier: email, password: PASSWORD }))
          .statusCode,
      ).toBe(401);
      expect(
        (
          await post(h.app, '/api/v1/auth/login', {
            identifier: email,
            password: 'yeni-uzun-sifre',
          })
        ).statusCode,
      ).toBe(200);
      const wrong = await post(h.app, '/api/v1/auth/password-reset/confirm', {
        challengeId: req.json().challengeId,
        code,
        newPassword: 'yeni-uzun-sifre',
      });
      expect(wrong.json().error.code).toBe('INVALID_CODE');
    });

    it('devralma: doğrulanmamış hesap sıfırlamayla doğrulanır, yasal kabuller silinir, temizlikte silinmez', async () => {
      const body = registerBody();
      const email = String(body.email);
      const attackerIp = nextIp();
      const reg = await post(h.app, '/api/v1/auth/register', body, { ip: attackerIp });
      const c1 = reg.json().challengeId;
      const ip = nextIp();
      const req = await post(h.app, '/api/v1/auth/password-reset/request', { email }, { ip });
      const ok = await post(
        h.app,
        '/api/v1/auth/password-reset/confirm',
        {
          challengeId: req.json().challengeId,
          code: h.jobs.lastCode(email, 'PASSWORD_RESET'),
          newPassword: 'sahibin-sifresi',
        },
        { ip },
      );
      expect(ok.statusCode).toBe(204);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.emailVerifiedAt).not.toBeNull();
      expect(await prisma.legalAcceptance.count()).toBe(0);
      // Kaydı yapanın challenge'ı tuzak gibi davranır; hesabın kimliğini taşıyan tek satır kullanılan kod.
      expect(await codeRow(c1)).toMatchObject({ isDecoy: true, userId: null });
      expect(await prisma.verificationCode.count({ where: { userId: user.id } })).toBe(1);

      h.clock.advance(DAY_MS + HOUR_MS);
      await runCleanupHourly({ prisma, clock: h.clock, log: silentLog });
      expect(await prisma.user.count({ where: { email } })).toBe(1);
      const login = await post(h.app, '/api/v1/auth/login', {
        identifier: email,
        password: 'sahibin-sifresi',
      });
      expect(login.statusCode).toBe(200);
      expect(login.json().me.legal).toEqual({
        pendingDocuments: ['TERMS_OF_USE', 'COMMUNITY_GUIDELINES'],
        firstAcceptance: true,
      });
    });

    it('sınırlar nötr: e-posta + IP saatte 3’ten sonra 202, etkin challenge döner, kod gitmez', async () => {
      const { email } = await registerAndVerify(h);
      const ip = nextIp();
      let last = '';
      for (let i = 0; i < 3; i++) {
        last = (await post(h.app, '/api/v1/auth/password-reset/request', { email }, { ip })).json()
          .challengeId;
        h.clock.advance(61 * SECOND_MS);
      }
      h.jobs.clear();
      const fourth = await post(h.app, '/api/v1/auth/password-reset/request', { email }, { ip });
      expect(fourth.statusCode).toBe(202);
      expect(fourth.json().challengeId).toBe(last);
      expect(h.jobs.jobs).toEqual([]);
    });
  });
});
