// K8 `moderation.alerts` gerçek Postgres ile (sözleşme 19.2, şema 3.8): yeni kayıtta ve 20. saatte
// uyarı, moderatör başına 30 dakikada en çok bir e-posta, aynı uyarı iki kez gitmez, yalnız alıcının
// görebildiği kayıtlar sayılır (kendi hakkındaki ve kendi şikayet ettiği kayıt yok), e-postada içerik yok.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteAccountTx } from '../src/account/deletion.ts';
import type { PrismaClient } from '../src/db.ts';
import { handleEmailAlert } from '../src/jobs/email.ts';
import { MemoryJobQueue, type EmailAlertJob } from '../src/jobs/enqueue.ts';
import { runModerationAlerts } from '../src/jobs/moderation-alerts.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { HOUR_MS, MINUTE_MS } from '../src/lib/clock.ts';
import type { EmailSender, OutgoingEmail } from '../src/email/sender.ts';
import { buildAuthApp, registerAndVerify, type AuthHarness } from './auth-helpers.ts';
import {
  FakeClock,
  K8_TABLES,
  TEST_CONFIG,
  createTestPrisma,
  describeDb,
  truncate,
} from './helpers.ts';
import { silentLog } from './wardrobe-helpers.ts';

const NOW = new Date('2026-12-15T10:00:00.000Z');

type User = { userId: string; username: string; email: string };

describeDb('moderation.alerts (Postgres, K8)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  let queue: MemoryJobQueue;
  const clock = new FakeClock(NOW);
  let mod: User;
  let target: User;
  let other: User;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K8_TABLES);
    clock.set(NOW);
    h = await buildAuthApp(prisma, { clock });
    queue = new MemoryJobQueue();
    mod = await registerAndVerify(h);
    target = await registerAndVerify(h);
    other = await registerAndVerify(h);
    await prisma.user.update({ where: { id: mod.userId }, data: { role: 'MODERATOR' } });
  });
  afterEach(async () => {
    await h.app.close();
  });

  const run = () => runModerationAlerts({ prisma, clock, log: silentLog, jobs: queue });
  const alerts = () => queue.of(JOBS.emailAlert);

  async function openCase(about: User, firstReportAt: Date, reporter: User | null = null) {
    const [row] = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO moderation_cases (target_type, target_user_id, target_username, first_report_at)
      VALUES ('USER', ${about.userId}::uuid, ${about.username}, ${firstReportAt})
      RETURNING id`;
    await prisma.$executeRaw`
      INSERT INTO reports (case_id, target_type, reporter_id, reason, friend_requests_30d, created_at)
      VALUES (${row!.id}::uuid, 'USER', ${reporter?.userId ?? null}::uuid, 'OTHER', 0, ${firstReportAt})`;
    return row!.id;
  }

  it('yeni kayıt: tek e-posta, sayı ve içerik yok; 30 dk içinde ikinci kayıt beklenir, sonra gider', async () => {
    await openCase(target, NOW);
    expect((await run()).emailed).toBe(1);
    expect(alerts()).toEqual([
      { userId: mod.userId, kind: 'MODERATION_CASES', openCases: 1, nearDeadline: false },
    ]);
    // Aynı kayıt için ikinci uyarı yok.
    clock.advance(31 * MINUTE_MS);
    expect((await run()).emailed).toBe(0);

    // Yeni kayıt 30 dk dolmadan: bekler; dolunca toplanmış tek e-posta.
    await openCase(other, clock.now());
    clock.advance(MINUTE_MS);
    expect((await run()).emailed).toBe(1);
    queue.clear();
    await openCase(await registerAndVerify(h), clock.now());
    clock.advance(10 * MINUTE_MS);
    expect((await run()).emailed).toBe(0);
    clock.advance(20 * MINUTE_MS);
    expect((await run()).emailed).toBe(1);
    expect(alerts()[0]).toMatchObject({ openCases: 3 });
  });

  it('eşzamanlı hesap silme ile kilitlenme yok: tur silmeyi bekler, hesap gidince atlanır (K8 küçük 1)', async () => {
    await openCase(target, NOW);
    expect((await run()).emailed).toBe(1); // durum satırı artık var
    clock.advance(31 * MINUTE_MS);
    await openCase(other, clock.now());
    queue.clear();

    const errors: unknown[] = [];
    const log = { ...silentLog, error: (obj: unknown) => void errors.push(obj) };
    const second = createTestPrisma();
    let locked!: () => void;
    const lockedP = new Promise<void>((resolve) => (locked = resolve));
    try {
      // Silme önce `users FOR UPDATE` alır (6.7 sırası); uyarı turu bu arada başlar.
      const deletion = second.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM users WHERE id = ${mod.userId}::uuid FOR UPDATE`;
          locked();
          await new Promise((resolve) => setTimeout(resolve, 400));
          await deleteAccountTx(tx, TEST_CONFIG, mod.userId, clock.now());
        },
        { timeout: 10_000 },
      );
      await lockedP;
      const alerting = runModerationAlerts({ prisma, clock, log, jobs: queue });
      await deletion;
      expect((await alerting).emailed).toBe(0);
    } finally {
      await second.$disconnect();
    }
    expect(errors).toEqual([]);
    expect(alerts()).toEqual([]);
    expect(await prisma.user.count({ where: { id: mod.userId } })).toBe(0);
  });

  it('20. saat uyarısı bir kez; görünmeyen kayıtlar (kendi hakkında, kendi şikayeti) sayılmaz', async () => {
    await openCase(mod, NOW); // moderatör hakkında: ona görünmez
    await openCase(target, NOW, mod); // kendi şikayeti: görünmez
    expect((await run()).emailed).toBe(0);

    const id = await openCase(other, NOW);
    expect((await run()).emailed).toBe(1);
    clock.advance(20 * HOUR_MS);
    expect((await run()).emailed).toBe(1);
    expect(alerts()[1]).toMatchObject({ openCases: 1, nearDeadline: true });
    const kinds = await prisma.moderatorCaseAlert.findMany({ where: { caseId: id } });
    expect(kinds.map((k) => k.kind).sort()).toEqual(['DEADLINE_20H', 'NEW_CASE']);
    clock.advance(HOUR_MS);
    expect((await run()).emailed).toBe(0);
  });

  it('yetki: USER, askıdaki moderatör ve kapanmış kayıt uyarı almaz; rolü kalkan kişiye e-posta gitmez', async () => {
    const id = await openCase(target, NOW);
    // Askı rolü düşürür (şema `users_suspended_consistency_chk`; 16.5).
    await prisma.user.update({
      where: { id: mod.userId },
      data: { suspendedAt: NOW, role: 'USER', suspendedWasModerator: true },
    });
    expect((await run()).emailed).toBe(0);
    await prisma.user.update({
      where: { id: mod.userId },
      data: { suspendedAt: null, role: 'MODERATOR', suspendedWasModerator: false },
    });
    await prisma.moderationCase.update({
      where: { id },
      data: { status: 'RESOLVED', outcome: 'DISMISSED', resolvedAt: NOW },
    });
    expect((await run()).emailed).toBe(0);

    await openCase(other, NOW);
    expect((await run()).emailed).toBe(1);
    await prisma.user.update({ where: { id: mod.userId }, data: { role: 'USER' } });
    const sent: OutgoingEmail[] = [];
    const sender: EmailSender = {
      name: 'test',
      send: (mail) => {
        sent.push(mail);
        return Promise.resolve();
      },
    };
    const deps = {
      prisma,
      clock,
      log: silentLog,
      sender,
      config: { emailDailyLimit: 300, emailDayTz: 'UTC', supportEmail: 'destek@kombin.test' },
    };
    const job = alerts()[0] as EmailAlertJob;
    expect(await handleEmailAlert(deps, job)).toBe('skipped');
    await prisma.user.update({ where: { id: mod.userId }, data: { role: 'MODERATOR' } });
    expect(await handleEmailAlert(deps, job)).toBe('sent');
    expect(sent[0]!.to).toBe(mod.email);
    expect(sent[0]!.text).toContain('1 şikayet kaydı');
    expect(sent[0]!.text).not.toContain(other.username);
  });
});

describe('moderasyon uyarısı metni (birim)', () => {
  it('tam 100 "100"; yalnız 100\'ün üstü "100+"; iş yükü en çok 101 taşır', async () => {
    const { moderationAlertEmail } = await import('../src/email/templates.ts');
    const { ALERT_COUNT_CAP } = await import('../src/jobs/moderation-alerts.ts');
    expect(ALERT_COUNT_CAP).toBe(100);
    expect(moderationAlertEmail('a@b.test', 99, false).text).toContain('bekleyen 99 şikayet');
    expect(moderationAlertEmail('a@b.test', 100, false).text).toContain('bekleyen 100 şikayet');
    expect(moderationAlertEmail('a@b.test', 101, false).text).toContain('bekleyen 100+ şikayet');
    expect(moderationAlertEmail('a@b.test', 5000, false).text).toContain('bekleyen 100+ şikayet');
    expect(moderationAlertEmail('a@b.test', 2, true).text).toContain('4 saat içinde');
  });
});
