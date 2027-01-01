// K8 işletim: 4.3 `GET /ops/status` (panel anahtarı, 404 davranışı, IP sınırı, yanıt biçimi) ve
// `ops.measure` (eşik bir kez, 5 puan aşağı inince yeniden kurulma, sahibe yedek e-posta) gerçek
// Postgres ile. Kapasite hesabı (mimari 3.4) birim olarak da denenir.
import { opsStatusResponseSchema } from '@kombin/contract';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { LOW_PRIORITY_STOP, dailyUsage } from '../src/email/quota.ts';
import { MemoryEmailSender } from '../src/email/sender.ts';
import { opsAlertEmail } from '../src/email/templates.ts';
import { EMAIL_QUEUE_OPTIONS, emailJobs } from '../src/jobs/email.ts';
import { MemoryJobQueue, createBossQueue } from '../src/jobs/enqueue.ts';
import { runOpsMeasure } from '../src/jobs/ops-measure.ts';
import { JOBS, createBoss } from '../src/jobs/queues.ts';
import { ensureQueue } from '../src/jobs/registry.ts';
import { capacityFrom } from '../src/ops/measure.ts';
import { panelKeyMatches } from '../src/routes/ops.ts';
import { buildAuthApp, nextIp, registerAndVerify, type AuthHarness } from './auth-helpers.ts';
import {
  FakeClock,
  K8_TABLES,
  TEST_CONFIG,
  createTestPrisma,
  describeDb,
  testDatabaseUrl,
  truncate,
} from './helpers.ts';
import { silentLog } from './wardrobe-helpers.ts';

const NOW = new Date('2026-12-15T09:15:00.000Z');
const KEY = 'panel-anahtari-0123456789abcdefghijklmnop';

describe('kapasite ve panel anahtarı (birim)', () => {
  const config = { mediaQuotaBytes: 1000, minFreePercent: 10 };
  it('kota dolunca veya boş alan %10 altına inince yükleme ve kayıt durur', () => {
    expect(capacityFrom({ totalBytes: 999, shareBytes: 0 }, 89.99, config)).toEqual({
      registrationOpen: true,
      uploadsOpen: true,
    });
    expect(capacityFrom({ totalBytes: 1000, shareBytes: 0 }, 10, config).uploadsOpen).toBe(false);
    expect(capacityFrom({ totalBytes: 1, shareBytes: 0 }, 90.01, config).registrationOpen).toBe(
      false,
    );
    // Disk okunamazsa yalnız kota uygulanır.
    expect(capacityFrom({ totalBytes: 1, shareBytes: 0 }, null, config).uploadsOpen).toBe(true);
  });

  it('anahtar: yalnız tam eşleşme; tanımsız anahtar hiçbir başlıkla eşleşmez', () => {
    expect(panelKeyMatches(KEY, `Bearer ${KEY}`)).toBe(true);
    expect(panelKeyMatches(KEY, `Bearer ${KEY}x`)).toBe(false);
    expect(panelKeyMatches(KEY, KEY)).toBe(false);
    expect(panelKeyMatches(KEY, undefined)).toBe(false);
    expect(panelKeyMatches(null, 'Bearer ')).toBe(false);
    expect(panelKeyMatches(null, undefined)).toBe(false);
  });
});

describeDb('işletim (Postgres, K8)', () => {
  let prisma: PrismaClient;
  let h: AuthHarness;
  let jobs: MemoryJobQueue;

  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, K8_TABLES);
    jobs = new MemoryJobQueue();
    h = await buildAuthApp(prisma, {
      clock: new FakeClock(NOW),
      jobs,
      config: { ...TEST_CONFIG, panelKey: KEY },
    });
  });
  afterEach(async () => {
    await h.app.close();
  });

  const status = (
    headers: Record<string, string> = { authorization: `Bearer ${KEY}` },
    ip = nextIp(),
    qs = '',
  ) =>
    h.app.inject({
      method: 'GET',
      url: `/api/v1/ops/status${qs}`,
      headers: { 'x-forwarded-for': ip, ...headers },
    });

  const measure = (disk: number | null) =>
    runOpsMeasure({
      prisma,
      clock: h.clock,
      log: silentLog,
      jobs,
      mediaDir: '.',
      config: TEST_CONFIG,
      diskPercent: async () => disk,
    });

  describe('4.3 GET /ops/status', () => {
    it('doğru anahtar: 200, şema, kişisel veri yok', async () => {
      const res = await status();
      expect(res.statusCode, res.body).toBe(200);
      const body = opsStatusResponseSchema.parse(res.json());
      expect(body.mediaQuota.limitBytes).toBe(TEST_CONFIG.mediaQuotaBytes);
      expect(body.email.limit).toBe(300);
      expect(body.registrationStrictMode).toBe(false);
      expect(body.growth.mediaBytesPerDay30d).toBeNull();
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it.each([
      ['başlık yok', {}],
      ['yanlış anahtar', { authorization: 'Bearer yanlis-anahtar-0123456789abcdefghijk' }],
      ['Bearer olmadan', { authorization: KEY }],
    ])('%s: 404 NOT_FOUND', async (_name, headers) => {
      const res = await status(headers as Record<string, string>);
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('NOT_FOUND');
    });

    it('anahtar tanımsızsa doğru görünen başlıkla da 404', async () => {
      const off = await buildAuthApp(prisma, { clock: new FakeClock(NOW) });
      const res = await off.app.inject({
        method: 'GET',
        url: '/api/v1/ops/status',
        headers: { authorization: `Bearer ${KEY}`, 'x-forwarded-for': nextIp() },
      });
      expect(res.statusCode).toBe(404);
      await off.app.close();
    });

    it('IP başına dakikada 10: 11. doğru anahtarla 429, yanlış anahtarla 404', async () => {
      const ip = nextIp();
      for (let i = 0; i < 10; i++) expect((await status(undefined, ip)).statusCode).toBe(200);
      const limited = await status(undefined, ip);
      expect(limited.statusCode).toBe(429);
      expect(limited.headers['retry-after']).toBeDefined();
      expect((await status({ authorization: 'Bearer x' }, ip)).statusCode).toBe(404);
    });

    it('sayaçlar ve olaylar; sinceEventId sonrası', async () => {
      await prisma.$executeRaw`
        INSERT INTO ops_daily_counters (day, counter_key, count)
        VALUES (${NOW}::date, 'rate_limited:report_24h', 2), (${NOW}::date, 'upload_failed_sweep', 1),
               (${NOW}::date, 'cleanup_done', 4), (${NOW}::date, 'cleanup_failed_device', 1)`;
      await measure(71);
      const first = opsStatusResponseSchema.parse((await status()).json());
      expect(first.rateLimitedToday).toEqual({ report_24h: 2 });
      expect(first.uploadFailedToday).toEqual({ system: 0, sweep: 1, crash: 0, crashUser: 0 });
      expect(first.cleanupToday.done).toBe(4);
      expect(first.cleanupToday.failed.device).toBe(1);
      expect(first.events.map((e) => [e.alertKey, e.value])).toEqual([['disk_70', 71]]);

      h.clock.advance(15 * 60_000);
      await measure(81);
      const since = opsStatusResponseSchema.parse(
        (await status(undefined, nextIp(), `?sinceEventId=${first.events[0]!.id}`)).json(),
      );
      expect(since.events.map((e) => e.alertKey)).toEqual(['disk_80']);
      const bad = await status(undefined, nextIp(), '?sinceEventId=bozuk');
      expect(bad.statusCode).toBe(400);
    });

    it('sinceEventId sonrası 100den fazla olay: en eski 100 döner, ikinci istek kalanı alır (K8 küçük 5)', async () => {
      // 1 başlangıç olayı + 105 sonraki olay, saniye arayla.
      await prisma.$executeRaw`
        INSERT INTO ops_alert_events (alert_key, value, created_at)
        SELECT 'disk_70', g, ${NOW}::timestamptz + make_interval(secs => g)
          FROM generate_series(0, 105) AS g`;
      const [start] = await prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM ops_alert_events WHERE value = 0`;
      const page1 = opsStatusResponseSchema.parse(
        (await status(undefined, nextIp(), `?sinceEventId=${start!.id}`)).json(),
      );
      // Yeniden eskiye sıralı; 1..100 (atlanan yok).
      expect(page1.events.map((e) => e.value)).toEqual(
        Array.from({ length: 100 }, (_, i) => 100 - i),
      );
      const page2 = opsStatusResponseSchema.parse(
        (await status(undefined, nextIp(), `?sinceEventId=${page1.events[0]!.id}`)).json(),
      );
      expect(page2.events.map((e) => e.value)).toEqual([105, 104, 103, 102, 101]);
      // Kimliksiz: en yeni 100.
      const latest = opsStatusResponseSchema.parse((await status()).json());
      expect(latest.events[0]!.value).toBe(105);
      expect(latest.events.at(-1)!.value).toBe(6);
    });
  });

  describe('ops.measure', () => {
    it('eşik bir kez uyarır, 5 puan aşağı inince yeniden kurulur; sahibe e-posta', async () => {
      const owner = await registerAndVerify(h);
      await prisma.user.update({ where: { id: owner.userId }, data: { role: 'OWNER' } });
      jobs.jobs.length = 0;

      expect(await measure(70.5)).toEqual(['disk_70']);
      expect(await measure(72)).toEqual([]);
      expect(await measure(66)).toEqual([]); // 65'in altına inmedi: hâlâ etkin
      expect(await measure(64.9)).toEqual([]); // yeniden kuruldu
      expect(await measure(70)).toEqual(['disk_70']);
      expect(await measure(91)).toEqual(['disk_80', 'disk_90']);

      const mails = jobs.jobs.filter((j) => j.name === JOBS.emailAlert).map((j) => j.data);
      expect(mails).toEqual([
        expect.objectContaining({
          userId: owner.userId,
          kind: 'OPS_ALERT',
          alertKey: 'disk_70',
          urgent: false,
        }),
        expect.objectContaining({ alertKey: 'disk_70' }),
        expect.objectContaining({ alertKey: 'disk_80', urgent: false }),
        expect.objectContaining({ alertKey: 'disk_90', urgent: true, value: 91 }),
      ]);
      expect(await prisma.opsAlertEvent.count()).toBe(4);
      const day = await prisma.opsDailyMeasurement.findFirst();
      expect(Number(day?.diskUsedPercent)).toBe(91);
    });

    it('K-3: günlük e-posta kotası %80 doluyken disk_90 ve quota_100 uyarısı gerçekten gider, öbürleri gitmez', async () => {
      const owner = await registerAndVerify(h);
      const { email } = await prisma.user.update({
        where: { id: owner.userId },
        data: { role: 'OWNER' },
      });
      const config = { ...TEST_CONFIG, mediaQuotaBytes: 1000 };
      const used = config.emailDailyLimit * LOW_PRIORITY_STOP;
      await prisma.$executeRaw`
        INSERT INTO email_daily_usage (day, total_count) VALUES (${NOW}::date, ${used}::int)`;
      const [before] = await prisma.$queryRaw<{ total: bigint }[]>`
        SELECT total_bytes AS total FROM media_usage WHERE id = 1`;
      // Gerçek pg-boss: iş `ops.measure` transaction'ında yazılır, worker'ın işleyicisiyle yürütülür.
      const boss = createBoss(testDatabaseUrl!, 'api');
      boss.on('error', () => {});
      await boss.start();
      const name = JOBS.emailAlert;
      try {
        await ensureQueue(boss, name, { ...EMAIL_QUEUE_OPTIONS[name] });
        await prisma.$executeRaw`DELETE FROM pgboss.job WHERE name = ${name}`;
        await prisma.$executeRaw`UPDATE media_usage SET total_bytes = 1000 WHERE id = 1`;
        await runOpsMeasure({
          prisma,
          clock: h.clock,
          log: silentLog,
          jobs: createBossQueue(boss, () => {}),
          mediaDir: '.',
          config,
          diskPercent: async () => 91,
        });
        const queued = await boss.fetch<object>(name, { batchSize: 20 });
        expect(queued.map((j) => (j.data as { alertKey: string }).alertKey).sort()).toEqual([
          'disk_70',
          'disk_80',
          'disk_90',
          'email_50',
          'quota_100',
          'quota_80',
        ]);
        const sender = new MemoryEmailSender();
        const worker = emailJobs({ prisma, clock: h.clock, log: silentLog, sender, config }).find(
          (j) => j.name === name,
        )!;
        for (const job of queued) await worker.handler(job);
        expect(sender.sent).toHaveLength(2);
        expect(sender.sent).toEqual(
          expect.arrayContaining([
            opsAlertEmail(email, 'disk_90', 91),
            opsAlertEmail(email, 'quota_100', 100),
          ]),
        );
        expect((await dailyUsage(prisma, config, NOW)).total).toBe(used + 2);
      } finally {
        await prisma.$executeRaw`UPDATE media_usage SET total_bytes = ${before!.total} WHERE id = 1`;
        await prisma.$executeRaw`DELETE FROM pgboss.job WHERE name = ${name}`;
        await boss.stop({ graceful: false });
      }
    });

    it('kayıt sıkı modu ve kod tavanı dizisi durum uyarısı; disk okunamazsa ölçüm yazılmaz', async () => {
      await prisma.$executeRaw`
        INSERT INTO rate_limit_counters (rule, key_type, key_hash, window_start, count, expires_at, blocked_until)
        VALUES ('register_strict_mode', 'GLOBAL', ${Buffer.alloc(32, 7)}, ${NOW}, 0,
                ${new Date(NOW.getTime() + 3_600_000)}, ${new Date(NOW.getTime() + 3_600_000)})`;
      await prisma.$executeRaw`
        INSERT INTO email_code_cap_streaks (target_email_hmac, last_capped_on, streak_days)
        VALUES (${Buffer.alloc(32, 3)}, ${NOW}::date, 3)`;
      expect(await measure(null)).toEqual(['register_strict', 'code_cap_streak']);
      expect(await prisma.opsDailyMeasurement.count()).toBe(0);
      // Sahip yok: olay yazılır, e-posta işi yok.
      expect(jobs.jobs.filter((j) => j.name === JOBS.emailAlert)).toHaveLength(0);
      const strict = opsStatusResponseSchema.parse((await status()).json());
      expect(strict.registrationStrictMode).toBe(true);
    });
  });
});
