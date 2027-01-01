// E-posta işleri (sözleşme 19.2; mimari 4.5) gerçek Postgres ile: günlük kota, kayıt payı, %80 durması,
// sağlayıcının günlük sınırı, uyarı e-postasının adresi gönderimde okuması.
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { dailyUsage } from '../src/email/quota.ts';
import { MemoryEmailSender, type EmailSender } from '../src/email/sender.ts';
import {
  handleEmailAccount,
  handleEmailAlert,
  handleEmailCode,
  type EmailJobDeps,
} from '../src/jobs/email.ts';
import { FakeClock, K4_TABLES, createTestPrisma, describeDb, truncate } from './helpers.ts';

const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const CONFIG = {
  emailDailyLimit: 10,
  emailDayTz: 'Europe/Istanbul',
  supportEmail: 'destek@x.test',
};

describeDb('e-posta işleri ve günlük kota (Postgres)', () => {
  let prisma: PrismaClient;
  let clock: FakeClock;
  let sender: MemoryEmailSender;
  let deps: EmailJobDeps;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K4_TABLES);
    // İstanbul'da 15 Aralık 00:30 (UTC 14 Aralık 21:30): sayaç günü saat dilimine göre.
    clock = new FakeClock(new Date('2026-12-14T21:30:00.000Z'));
    sender = new MemoryEmailSender();
    deps = { prisma, clock, log: silentLog, sender, config: CONFIG };
  });

  const codeExpiresAt = () => new Date(clock.now().getTime() + 60_000).toISOString();
  const code = (registration: boolean) =>
    handleEmailCode(deps, {
      to: 'a@b.test',
      code: '123456',
      codeExpiresAt: codeExpiresAt(),
      purpose: 'EMAIL_VERIFY',
      registration,
    });

  it('kayıt payı %50: 5 kayıt e-postasından sonra kayıt kodu gitmez, sıfırlama kodu sürer; gün TZ’ye göre', async () => {
    for (let i = 0; i < 5; i++) expect(await code(true)).toBe('sent');
    expect(await code(true)).toBe('quota');
    expect(await code(false)).toBe('sent');
    expect(await dailyUsage(prisma, CONFIG, clock.now())).toEqual({ total: 6, registration: 5 });
    const row = await prisma.emailDailyUsage.findFirstOrThrow();
    expect(row.day.toISOString().slice(0, 10)).toBe('2026-12-15');
  });

  it('%80’de öncelik 2 ve 3 durur, kodlar kotanın sonuna kadar sürer', async () => {
    for (let i = 0; i < 8; i++) expect(await code(false)).toBe('sent');
    expect(
      await handleEmailAccount(deps, { to: 'a@b.test', kind: 'CODE_LOCKOUT', registration: false }),
    ).toBe('quota');
    expect(await code(false)).toBe('sent');
    expect(await code(false)).toBe('sent');
    expect(await code(false)).toBe('quota');
    expect(sender.sent).toHaveLength(10);
  });

  it('sağlayıcı günlük sınırı: sayaç sınıra çekilir, sonraki işler gönderilmez', async () => {
    const limited: EmailSender = {
      name: 'test',
      send: async () => {
        const { EmailSendError } = await import('../src/email/sender.ts');
        throw new EmailSendError('daily_limit', 402);
      },
    };
    expect(
      await handleEmailCode(
        { ...deps, sender: limited },
        {
          to: 'a@b.test',
          code: '1',
          codeExpiresAt: codeExpiresAt(),
          purpose: 'PASSWORD_RESET',
          registration: false,
        },
      ),
    ).toBe('quota');
    expect((await dailyUsage(prisma, CONFIG, clock.now())).total).toBe(10);
    expect(await code(false)).toBe('quota');
  });

  it('geçici hata işi yeniden denetir (hata fırlar)', async () => {
    const flaky: EmailSender = {
      name: 'test',
      send: async () => {
        const { EmailSendError } = await import('../src/email/sender.ts');
        throw new EmailSendError('transient', 503);
      },
    };
    await expect(
      handleEmailCode(
        { ...deps, sender: flaky },
        {
          to: 'a@b.test',
          code: '1',
          codeExpiresAt: codeExpiresAt(),
          purpose: 'PASSWORD_RESET',
          registration: false,
        },
      ),
    ).rejects.toThrow();
  });

  it('uyarı e-postası adresi gönderimde okur; silinmiş/askıdaki hesaba gitmez', async () => {
    await prisma.username.create({ data: { usernameKey: 'uyari_kul' } });
    const user = await prisma.user.create({
      data: {
        email: 'uyari@ornek.test',
        username: 'uyari_kul',
        usernameKey: 'uyari_kul',
        displayName: 'Uyarı',
        passwordHash: 'x',
        ageCheckPassedAt: clock.now(),
        emailVerifiedAt: clock.now(),
      },
    });
    expect(await handleEmailAlert(deps, { userId: user.id, kind: 'LOGIN_FAILURES' })).toBe('sent');
    expect(sender.sent[0]?.to).toBe('uyari@ornek.test');
    await prisma.user.update({ where: { id: user.id }, data: { suspendedAt: clock.now() } });
    expect(await handleEmailAlert(deps, { userId: user.id, kind: 'LOGIN_FAILURES' })).toBe(
      'skipped',
    );
    expect(
      await handleEmailAlert(deps, {
        userId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
        kind: 'LOGIN_FAILURES',
      }),
    ).toBe('skipped');
  });

  it('işletim uyarısı yalnız gönderim anındaki sahibe gider (K8 küçük 3)', async () => {
    await prisma.username.create({ data: { usernameKey: 'sahip_kul' } });
    const user = await prisma.user.create({
      data: {
        email: 'sahip@ornek.test',
        username: 'sahip_kul',
        usernameKey: 'sahip_kul',
        displayName: 'Sahip',
        passwordHash: 'x',
        role: 'OWNER',
        ageCheckPassedAt: clock.now(),
        emailVerifiedAt: clock.now(),
      },
    });
    const job = {
      userId: user.id,
      kind: 'OPS_ALERT',
      alertKey: 'disk_70',
      value: 71,
      urgent: false,
    } as const;
    expect(await handleEmailAlert(deps, job)).toBe('sent');
    expect(sender.sent[0]?.to).toBe('sahip@ornek.test');
    // Sahiplik iş kuyruktayken devredildi (`set-owner`): eski sahibe gitmez.
    await prisma.user.update({ where: { id: user.id }, data: { role: 'MODERATOR' } });
    expect(await handleEmailAlert(deps, job)).toBe('skipped');
    await prisma.user.update({ where: { id: user.id }, data: { role: 'USER' } });
    expect(await handleEmailAlert(deps, job)).toBe('skipped');
    expect(sender.sent).toHaveLength(1);
  });
});
