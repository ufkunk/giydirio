// Worker veritabanı ayarları (sözleşme 19.2 K-8), pg-boss başlatma ve iş kaydı, `cleanup.hourly`'nin
// K3 parçaları ve `cli.js check`.
import { randomUUID } from 'node:crypto';
import { CITY_LIST_COMPLETE } from '@kombin/contract';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { runCli } from '../src/cli/run.ts';
import { loadConfig } from '../src/config.ts';
import { createPrisma, type PrismaClient } from '../src/db.ts';
import { runCleanupHourly } from '../src/jobs/cleanup-hourly.ts';
import { cleanupHourlyJob } from '../src/jobs/cleanup-hourly.ts';
import { createBossQueue } from '../src/jobs/enqueue.ts';
import { MEDIA_QUEUE_OPTIONS } from '../src/jobs/media-queues.ts';
import { JOBS, createBoss } from '../src/jobs/queues.ts';
import { ensureQueue, registerJobs, type JobLogger } from '../src/jobs/registry.ts';
import { HOUR_MS } from '../src/lib/clock.ts';
import { withTx } from '../src/lib/tx.ts';
import { loadLegalLibrary } from '../src/web/legal-loader.ts';
import { FakeClock, createTestPrisma, describeDb, testDatabaseUrl, truncate } from './helpers.ts';

const LEGAL_FIXTURE_DIR = new URL('./fixtures/legal/', import.meta.url);

const silent: JobLogger = { info: () => {}, warn: () => {}, error: () => {} };

describeDb('worker (Postgres)', () => {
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

  it('worker bağlantısı oturum ayarlarıyla açılır; API bağlantısı açılmaz', async () => {
    const worker = createPrisma(testDatabaseUrl!, 'worker');
    try {
      const [row] = await worker.$queryRaw<
        { statement_timeout: string; lock_timeout: string; idle: string }[]
      >`SELECT current_setting('statement_timeout') AS statement_timeout,
               current_setting('lock_timeout') AS lock_timeout,
               current_setting('idle_in_transaction_session_timeout') AS idle`;
      expect(row).toEqual({ statement_timeout: '1min', lock_timeout: '30s', idle: '1min' });
    } finally {
      await worker.$disconnect();
    }
    const [api] = await prisma.$queryRaw<{ statement_timeout: string }[]>`
      SELECT current_setting('statement_timeout') AS statement_timeout`;
    expect(api?.statement_timeout).toBe('0');
  });

  it('pg-boss worker ayarlarıyla başlar, cleanup.hourly kuyruğu ve zamanlaması kurulur', async () => {
    const boss = createBoss(testDatabaseUrl!, 'worker');
    boss.on('error', () => {});
    await boss.start();
    try {
      const clock = new FakeClock();
      await registerJobs(boss, [cleanupHourlyJob({ prisma, clock, log: silent })], silent);
      expect(await boss.getQueue(JOBS.cleanupHourly)).toMatchObject({
        name: JOBS.cleanupHourly,
        policy: 'short',
      });
      const schedules = await boss.getSchedules();
      expect(schedules).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: JOBS.cleanupHourly, cron: '5 * * * *' }),
        ]),
      );
    } finally {
      await boss.stop({ graceful: false });
    }
  });

  it('K5 Ö-1: medya işi Prisma transaction içinde eklenir (commit → var, geri alma → yok, aynı anahtar tek iş)', async () => {
    const boss = createBoss(testDatabaseUrl!, 'api');
    boss.on('error', () => {});
    await boss.start();
    try {
      for (const name of [JOBS.itemProcess, JOBS.itemCutout] as const) {
        await ensureQueue(boss, name, { ...MEDIA_QUEUE_OPTIONS[name] });
      }
      const queue = createBossQueue(boss, () => {});
      const committed = randomUUID();
      const rolledBack = randomUUID();
      const cutoutItem = randomUUID();
      const count = async (itemId: string) => {
        const [row] = await prisma.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM pgboss.job WHERE data->>'itemId' = $1`,
          itemId,
        );
        return row!.n;
      };

      await withTx(prisma, (tx) => queue.enqueueInTx(tx, JOBS.itemProcess, { itemId: committed }));
      expect(await count(committed)).toBe(1);

      await expect(
        withTx(prisma, async (tx) => {
          await queue.enqueueInTx(tx, JOBS.itemProcess, { itemId: rolledBack });
          // Transaction içinde görünür, geri alınınca yok olur.
          const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM pgboss.job WHERE data->>'itemId' = $1`,
            rolledBack,
          );
          expect(row!.n).toBe(1);
          throw new Error('geri al');
        }),
      ).rejects.toThrow('geri al');
      expect(await count(rolledBack)).toBe(0);

      // `exclusive` kuyruk: aynı singletonKey'li bekleyen iş varken ikincisi eklenmez (8.10, süpürme).
      for (let i = 0; i < 2; i++) {
        await withTx(prisma, (tx) =>
          queue.enqueueInTx(
            tx,
            JOBS.itemCutout,
            { itemId: cutoutItem },
            { singletonKey: `cutout:${cutoutItem}` },
          ),
        );
      }
      expect(await count(cutoutItem)).toBe(1);
    } finally {
      await boss.stop({ graceful: false });
    }
  });

  it('cleanup.hourly süresi dolmuş sayaçları siler, istemci hata kaydını kırpar', async () => {
    const clock = new FakeClock(new Date('2026-12-14T12:05:00.000Z'));
    const now = clock.now();
    const old = new Date(now.getTime() - 2 * HOUR_MS);
    await prisma.$executeRaw`
      INSERT INTO rate_limit_counters (rule, key_type, key_hash, window_start, count, expires_at) VALUES
        ('unauth_ip_min', 'IP', sha256('a'::bytea), ${old}, 3, ${new Date(old.getTime() + 60_000)}),
        ('unauth_ip_min', 'IP', sha256('b'::bytea), ${now}, 1, ${new Date(now.getTime() + 60_000)})`;
    await runCleanupHourly({ prisma, clock, log: silent });
    const left = await prisma.rateLimitCounter.findMany();
    expect(left).toHaveLength(1);
    expect(left[0]?.windowStart).toEqual(now);
  });

  it('cli check: yapılandırma, bağlantı, migration ve ICU denetimi', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const env = {
      NODE_ENV: 'test',
      DATABASE_URL: testDatabaseUrl!,
      KOMBIN_DOMAIN: 'kombin.test',
      KOMBIN_IP_HMAC_KEY: 'a'.repeat(32),
      KOMBIN_CODE_HMAC_KEY: 'b'.repeat(32),
      KOMBIN_EMAIL_BLOCK_HMAC_KEY: 'c'.repeat(32),
      KOMBIN_SUPPORT_EMAIL: 'destek@kombin.test',
    };
    const code = await runCli(['check'], {
      io: { out: (l) => out.push(l), err: (l) => err.push(l) },
      loadConfig: () => loadConfig(env),
      createPrisma: (config) => createPrisma(config.databaseUrl, 'cli'),
      // Sabit örnek klasör: gerçek metinler kesinleştikçe (ör. S-250 veri merkezi ülkesi dolduruldu)
      // test değişmesin. Biri taslak, biri doldurulmamış yer tutucu içerir.
      loadLegal: (subs) => loadLegalLibrary(subs, LEGAL_FIXTURE_DIR),
    });
    // K4: yasal metinler taslakken (ve yer tutucu doldurulmamışken) yalnız uyarı; çıkış kodu 0.
    // K6: şehir listesi GeoNames'ten üretilmediyse ayrıca uyarı.
    expect(err).toEqual([
      ...(CITY_LIST_COMPLETE ? [] : [expect.stringMatching(/^UYARI: şehir listesi tam değil/)]),
      'UYARI: yasal metin taslak: Kullanıcı sözleşmesi',
      'UYARI: yasal metinde doldurulmamış yer tutucu: Gizlilik politikası (DATA_CENTER_COUNTRY)',
    ]);
    expect(code).toBe(0);
    expect(out.join('\n')).toMatch(/ICU harmanlaması \(tr-TR-x-icu\): var/);
  });
});
