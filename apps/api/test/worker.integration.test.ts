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
import { EMAIL_QUEUE_OPTIONS } from '../src/jobs/email.ts';
import { createBossQueue } from '../src/jobs/enqueue.ts';
import { MEDIA_QUEUE_OPTIONS } from '../src/jobs/media-queues.ts';
import { JOBS, createBoss } from '../src/jobs/queues.ts';
import { ensureQueue, registerJobs, type JobLogger } from '../src/jobs/registry.ts';
import { HOUR_MS } from '../src/lib/clock.ts';
import { withTx } from '../src/lib/tx.ts';
import { clearDeletedMark } from '../src/wardrobe/deleted-crash.ts';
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

  it('A29: silme işareti gerçek pg-boss işinde: yalnız active işe yazılır, süre dolup yeniden denenince korunur, bir kez okunur', async () => {
    const boss = createBoss(testDatabaseUrl!, 'api');
    boss.on('error', () => {});
    await boss.start();
    try {
      // Yalıtım için paylaşım kuyruğu: bu dosyada başka test kullanmaz.
      await ensureQueue(boss, JOBS.shareProcess, { ...MEDIA_QUEUE_OPTIONS[JOBS.shareProcess] });
      await prisma.$executeRaw`DELETE FROM pgboss.job WHERE name = ${JOBS.shareProcess}`;
      const queue = createBossQueue(boss, () => {});
      const shareId = randomUUID();
      const owner = randomUUID();
      const mark = () =>
        withTx(prisma, (tx) => queue.markDeletedInTx(tx, JOBS.shareProcess, shareId, owner));
      const take = () =>
        withTx(prisma, (tx) => queue.takeDeletedOwner(tx, JOBS.shareProcess, shareId));

      await withTx(prisma, (tx) => queue.enqueueInTx(tx, JOBS.shareProcess, { shareId }));
      expect(await mark()).toBe(false); // henüz alınmadı
      const [first] = await boss.fetch(JOBS.shareProcess);
      expect(first?.data).toEqual({ shareId });
      expect(await mark()).toBe(true);
      expect(await queue.countUnsettledDeletions(prisma, owner)).toBe(1);

      // Süre dolması / hata aynı yoldan geçer: iş `data`'sıyla yeniden denemeye döner.
      await boss.fail(JOBS.shareProcess, first!.id);
      expect(await queue.countUnsettledDeletions(prisma, owner)).toBe(1);
      expect(await mark()).toBe(false);
      await prisma.$executeRaw`
        UPDATE pgboss.job SET start_after = now() - interval '1 minute'
         WHERE name = ${JOBS.shareProcess}`;
      const [second] = await boss.fetch(JOBS.shareProcess);
      expect(second?.id).toBe(first!.id);
      expect(await take()).toBe(owner);
      expect(await take()).toBeNull();
      expect(await queue.countUnsettledDeletions(prisma, owner)).toBe(0);

      // Kontrollü biten deneme: işaret iş tamamlanmadan kalkar, tamamlanan işte kimlik kalmaz.
      expect(await mark()).toBe(true);
      await clearDeletedMark({ prisma, jobs: queue, log: silent }, JOBS.shareProcess, shareId);
      expect(await queue.countUnsettledDeletions(prisma, owner)).toBe(0);
      await boss.complete(JOBS.shareProcess, second!.id);
      const [done] = await prisma.$queryRaw<{ state: string; data: unknown }[]>`
        SELECT state::text AS state, data FROM pgboss.job WHERE id = ${second!.id}::uuid`;
      expect(done).toEqual({ state: 'completed', data: { shareId } });
    } finally {
      await boss.stop({ graceful: false });
    }
  });

  it('A29 Ö-1: süresi dolan kişisel e-posta işleri 5 dk aralıklı bakımda silinir; eski kuyruk ayarı güncellenir', async () => {
    const name = JOBS.emailCode;
    // `api` rolü: bakım zamanlayıcısı yok, tur testten elle çalıştırılır.
    const boss = createBoss(testDatabaseUrl!, 'api');
    boss.on('error', () => {});
    await boss.start();
    try {
      await ensureQueue(boss, name, { ...EMAIL_QUEUE_OPTIONS[name] });
      await boss.updateQueue(name, { retentionSeconds: 3600, deleteAfterSeconds: 3600 });
      expect(await ensureQueue(boss, name, { ...EMAIL_QUEUE_OPTIONS[name] })).toBe('updated');
      expect(await boss.getQueue(name)).toMatchObject({
        retentionSeconds: 3000,
        deleteAfterSeconds: 3000,
      });

      await prisma.$executeRaw`DELETE FROM pgboss.job WHERE name = ${name}`;
      const send = async () => (await boss.send(name, { to: 'a@b.test', code: '111222' }))!;
      const done = await send();
      const recent = await send();
      const waiting = await send();
      const fresh = await send();
      const finish = (id: string, minutes: number) => prisma.$executeRaw`
        UPDATE pgboss.job
           SET state = 'completed', completed_on = now() - make_interval(mins => ${minutes}::int)
         WHERE name = ${name} AND id = ${id}::uuid`;
      await finish(done, 51);
      await finish(recent, 49);
      await prisma.$executeRaw`
        UPDATE pgboss.job SET keep_until = keep_until - interval '51 minutes'
         WHERE name = ${name} AND id = ${waiting}::uuid`;
      const left = async () => {
        const rows = await prisma.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM pgboss.job WHERE name = ${name}`;
        return rows.map((r) => r.id).sort();
      };
      const lastMaintained = (minutes: number) => prisma.$executeRaw`
        UPDATE pgboss.queue SET maintain_on = now() - make_interval(mins => ${minutes}::int)
         WHERE name = ${name}`;

      await lastMaintained(4);
      await boss.supervise(name);
      expect(await left()).toHaveLength(4);

      await lastMaintained(6);
      await boss.supervise(name);
      expect(await left()).toEqual([recent, fresh].sort());
    } finally {
      await prisma.$executeRaw`DELETE FROM pgboss.job WHERE name = ${name}`;
      await boss.stop({ graceful: false });
    }
  });

  it('cleanup.hourly süresi dolmuş sayaçları siler,istemci hata kaydını kırpar', async () => {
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
