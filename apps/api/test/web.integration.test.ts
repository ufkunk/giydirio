// W-03 şifre sıfırlama sayfaları (sözleşme 18.2) gerçek Postgres ile: 5.6/5.7 ile aynı servis, alan
// hataları alanın altında, biçim hatasında kod denetimine geçilmez, başarı, kod hataları, 429 sayfası.
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import {
  PASSWORD,
  buildAuthApp,
  nextIp,
  post,
  registerAndVerify,
  type AuthHarness,
} from './auth-helpers.ts';
import { K4_TABLES, createTestPrisma, describeDb, truncate } from './helpers.ts';

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

describeDb('W-03 şifre sıfırlama sayfaları (Postgres)', () => {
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

  const form = (url: string, fields: Record<string, string>, ip: string, origin?: string) =>
    h.app.inject({
      method: 'POST',
      url,
      headers: { ...FORM, 'x-forwarded-for': ip, ...(origin ? { origin } : {}) },
      payload: new URLSearchParams(fields).toString(),
    });

  async function step1(email: string, ip: string): Promise<string> {
    const res = await form('/sifre-sifirla', { email }, ip, 'https://kombin.test');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Bu adres kayıtlıysa sıfırlama kodu gönderdik.');
    const match = /name="challengeId" value="([0-9a-f-]{36})"/.exec(res.body);
    expect(match).not.toBeNull();
    return match![1]!;
  }

  it('başarı: kod + yeni şifre → 200 sayfası; bütün oturumlar kapanır; yeni şifreyle giriş', async () => {
    const { email } = await registerAndVerify(h);
    const ip = nextIp();
    const challengeId = await step1(email, ip);
    const code = h.jobs.lastCode(email, 'PASSWORD_RESET')!;
    const res = await form(
      '/sifre-sifirla/kod',
      { challengeId, email, code, password: 'web-yeni-sifre', passwordRepeat: 'web-yeni-sifre' },
      ip,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(
      '<div class="w-box w-box-ok">Şifren değişti. Uygulamada yeni şifrenle giriş yap.</div>',
    );
    expect(await prisma.session.count()).toBe(0);
    expect(
      (await post(h.app, '/api/v1/auth/login', { identifier: email, password: 'web-yeni-sifre' }))
        .statusCode,
    ).toBe(200);
    expect(
      (await post(h.app, '/api/v1/auth/login', { identifier: email, password: PASSWORD }))
        .statusCode,
    ).toBe(401);
  });

  it('olmayan adres: aynı 2. adım sayfası (nötr), e-posta gitmez', async () => {
    const challengeId = await step1('kimse@ornek.test', nextIp());
    expect(challengeId).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.jobs.jobs).toEqual([]);
  });

  it('kısa şifre: 400, hata yeni şifre alanının altında, hata kutusu yok, deneme sayılmaz; şifre geri yazılmaz', async () => {
    const { email } = await registerAndVerify(h);
    const ip = nextIp();
    const challengeId = await step1(email, ip);
    const res = await form(
      '/sifre-sifirla/kod',
      { challengeId, email, code: '123456', password: 'kisa123', passwordRepeat: 'kisa123' },
      ip,
    );
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatch(
      /id="password" name="password" type="password" value="" required autocomplete="new-password" minlength="8" aria-invalid="true" aria-describedby="password-e"><span class="w-err" id="password-e">En az 8 karakter\.<\/span>/,
    );
    expect(res.body).not.toContain('w-box-err');
    expect(res.body).not.toContain('kisa123');
    expect(res.body).toContain('value="123456"');
    expect(
      (await prisma.verificationCode.findUniqueOrThrow({ where: { challengeId } })).attemptCount,
    ).toBe(0);

    const both = await form(
      '/sifre-sifirla/kod',
      { challengeId, email, code: '123456', password: 'kisa', passwordRepeat: 'baska' },
      ip,
    );
    expect(both.statusCode).toBe(400);
    expect(both.body).toContain('<span class="w-err" id="password-e">En az 8 karakter.</span>');
    expect(both.body).toContain(
      '<span class="w-err" id="passwordRepeat-e">Şifreler aynı değil.</span>',
    );
    const long = await form(
      '/sifre-sifirla/kod',
      {
        challengeId,
        email,
        code: '123456',
        password: 'x'.repeat(129),
        passwordRepeat: 'x'.repeat(129),
      },
      ip,
    );
    expect(long.body).toContain('En çok 128 karakter.');
    expect(long.body).not.toMatch(/maxlength="128"/);
  });

  it('kod hataları formun üstünde kutuda (400); kilitli kodda "Yeni kod iste." bağlantısı', async () => {
    const { email } = await registerAndVerify(h);
    const ip = nextIp();
    const challengeId = await step1(email, ip);
    const fields = {
      challengeId,
      email,
      code: '000000',
      password: 'web-yeni-sifre',
      passwordRepeat: 'web-yeni-sifre',
    };
    if (h.jobs.lastCode(email, 'PASSWORD_RESET') === '000000') fields.code = '111111';
    const wrong = await form('/sifre-sifirla/kod', fields, ip);
    expect(wrong.statusCode).toBe(400);
    expect(wrong.body).toContain('<div class="w-box w-box-err">Kod hatalı.</div>');
    for (let i = 0; i < 4; i++) await form('/sifre-sifirla/kod', fields, ip);
    const locked = await form('/sifre-sifirla/kod', fields, ip);
    expect(locked.body).toContain(
      '<div class="w-box w-box-err">Çok fazla yanlış deneme. <a href="/sifre-sifirla">Yeni kod iste.</a></div>',
    );
  });

  it('sıfırlama sınırı (IP saatte 20 yanlış kod) ayrı 429 sayfası', async () => {
    const ip = nextIp();
    const challenges: string[] = [];
    for (let i = 0; i < 5; i++) challenges.push(await step1(`yok${i}@ornek.test`, ip));
    for (const challengeId of challenges.slice(0, 4)) {
      for (let i = 0; i < 5; i++) {
        await form(
          '/sifre-sifirla/kod',
          {
            challengeId,
            email: 'x@ornek.test',
            code: '000000',
            password: 'web-yeni-sifre',
            passwordRepeat: 'web-yeni-sifre',
          },
          ip,
        );
      }
    }
    const res = await form(
      '/sifre-sifirla/kod',
      {
        challengeId: challenges[4]!,
        email: 'x@ornek.test',
        code: '000000',
        password: 'web-yeni-sifre',
        passwordRepeat: 'web-yeni-sifre',
      },
      ip,
    );
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
    expect(res.body).toContain('<h1>Biraz bekle</h1>');
    expect(res.body).toContain('Çok fazla istek gönderdin, biraz sonra tekrar dene.');
  });
});
