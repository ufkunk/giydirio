// K10 (deploy.md 14.2, 18 A4): `queues delete <ad>` gerçek Postgres ve pg-boss ile. Silme yalnız
// koddaki kuyrukta, api/worker bağlantısı yokken ve `created/retry/active` iş yokken yapılır.
// `banned-words import -` (18 A5) da burada, gerçek tabloya yazarak.
import pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { runCli, type CliDeps } from '../src/cli/run.ts';
import type { Config } from '../src/config.ts';
import { createPrisma, type PrismaClient } from '../src/db.ts';
import { MEDIA_QUEUE_OPTIONS } from '../src/jobs/media-queues.ts';
import { JOBS, createBoss } from '../src/jobs/queues.ts';
import { ensureQueue, QueuePolicyMismatch } from '../src/jobs/registry.ts';
import { TEST_CONFIG, describeDb, testDatabaseUrl, truncate } from './helpers.ts';

describeDb('queues delete ve banned-words import - (Postgres, K10)', () => {
  let prisma: PrismaClient;
  let boss: PgBoss;

  beforeAll(async () => {
    // Komutun kendi bağlantısı gibi `kombin-cli`: `kombin-api` adlı bağlantı silmeyi engellerdi.
    prisma = createPrisma(testDatabaseUrl!, 'cli');
    boss = createBoss(testDatabaseUrl!, 'api');
    boss.on('error', () => {});
    await boss.start();
  });
  afterAll(async () => {
    await boss.stop({ graceful: false });
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, ['banned_words']);
    // Her test kuyruğu baştan kurar.
    if (await boss.getQueue(JOBS.itemCutout)) await boss.deleteQueue(JOBS.itemCutout);
  });
  afterEach(async () => {
    // Sonraki dosyalar için kuyruk koddaki ilkeyle kalır.
    const q = await boss.getQueue(JOBS.itemCutout);
    if (q && q.policy !== 'exclusive') await boss.deleteQueue(JOBS.itemCutout);
  });

  async function cli(argv: string[], extra: Partial<CliDeps> = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const exit = await runCli(argv, {
      io: { out: (l) => out.push(l), err: (l) => err.push(l) },
      loadConfig: () =>
        ({ ...TEST_CONFIG, domain: 'kombin.test', databaseUrl: testDatabaseUrl! }) as Config,
      createPrisma: () => createPrisma(testDatabaseUrl!, 'cli'),
      // Varsayılan denetim test sürecinin başka dosyalardan kalmış `kombin-api` bağlantısına da
      // takılabilir; gerçek sorgu aşağıda ayrı testte denenir.
      findBlockingConnections: () => Promise.resolve(new Map()),
      // Bu dosyanın kendi pg-boss'u (`kombin-boss-api`) canlı örnek kaydı yazar; gerçek sorgu ayrı testte.
      findLiveInstances: () => Promise.resolve(new Map()),
      ...extra,
    });
    return { exit, out, err };
  }

  /** Eski sürümün ilkesiyle kurulmuş kuyruk (ör. `exclusive` öncesi `item.cutout`). */
  async function legacyCutoutQueue(): Promise<void> {
    await boss.createQueue(JOBS.itemCutout, {
      ...MEDIA_QUEUE_OPTIONS[JOBS.itemCutout],
      policy: 'standard',
    });
  }

  it('ilke uyuşmazlığı: boş kuyruk silinir, yeni sürüm koddaki ilkeyle yeniden kurar (0)', async () => {
    await legacyCutoutQueue();
    await expect(
      ensureQueue(boss, JOBS.itemCutout, { ...MEDIA_QUEUE_OPTIONS[JOBS.itemCutout] }),
    ).rejects.toBeInstanceOf(QueuePolicyMismatch);
    // Tamamlanmış iş geçmişi silmeyi engellemez.
    const id = await boss.send(JOBS.itemCutout, { itemId: 'x' });
    const [job] = await boss.fetch(JOBS.itemCutout);
    expect(job?.id).toBe(id);
    await boss.complete(JOBS.itemCutout, id!);

    const r = await cli(['queues', 'delete', JOBS.itemCutout]);
    expect(r.err).toEqual([]);
    expect(r.exit).toBe(0);
    expect(r.out[0]).toBe('Silindi: item.cutout (policy standard, partition false)');
    expect(await boss.getQueue(JOBS.itemCutout)).toBeNull();

    expect(
      await ensureQueue(boss, JOBS.itemCutout, { ...MEDIA_QUEUE_OPTIONS[JOBS.itemCutout] }),
    ).toBe('created');
    expect(await boss.getQueue(JOBS.itemCutout)).toMatchObject({ policy: 'exclusive' });
  });

  it('kuyrukta created/active iş varken silinmez (1), kuyruk ve iş durur', async () => {
    await legacyCutoutQueue();
    await boss.send(JOBS.itemCutout, { itemId: 'a' });
    const waiting = await cli(['queues', 'delete', JOBS.itemCutout]);
    expect(waiting.exit).toBe(1);
    expect(waiting.err[0]).toBe(
      'HATA: Kuyrukta bekleyen/süren iş var (created 1); bitmeleri beklenir. Hiçbir şey silinmedi',
    );
    expect(await boss.getQueue(JOBS.itemCutout)).not.toBeNull();

    const [job] = await boss.fetch(JOBS.itemCutout);
    expect(job).toBeDefined();
    const active = await cli(['queues', 'delete', JOBS.itemCutout]);
    expect(active.exit).toBe(1);
    expect(active.err[0]).toMatch(/\(active 1\)/);
    const [row] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pgboss.job WHERE name = ${JOBS.itemCutout}`;
    expect(row?.n).toBe(1);

    // Yeniden deneme bekleyen iş (`retry`) de engeller (kuyrukta `retryLimit` 2: ilk hata `retry`).
    await boss.fail(JOBS.itemCutout, job!.id);
    const [state] = await prisma.$queryRaw<{ state: string }[]>`
      SELECT state::text AS state FROM pgboss.job WHERE id = ${job!.id}::uuid`;
    expect(state?.state).toBe('retry');
    const retrying = await cli(['queues', 'delete', JOBS.itemCutout]);
    expect(retrying.exit).toBe(1);
    expect(retrying.err[0]).toMatch(/\(retry 1\)/);
    expect(await boss.getQueue(JOBS.itemCutout)).not.toBeNull();
  });

  it('çalışan api/worker bağlantısı varken silinmez (1); gerçek pg_stat_activity sorgusu', async () => {
    await legacyCutoutQueue();
    const worker = new pg.Client({
      connectionString: testDatabaseUrl!,
      application_name: 'kombin-worker',
    });
    await worker.connect();
    try {
      const r = await cli(['queues', 'delete', JOBS.itemCutout], {
        findBlockingConnections: undefined,
      });
      expect(r.exit).toBe(1);
      expect(r.err[0]).toMatch(/^HATA: Kombin api\/worker çalışıyor \(.*kombin-worker 1/);
      expect(r.err[0]).toMatch(/Hiçbir şey silinmedi$/);
      expect(await boss.getQueue(JOBS.itemCutout)).not.toBeNull();
    } finally {
      await worker.end();
    }
  });

  it('Ö-1: bağlantısı kapanmış ama çalışan api/worker (canlı pgboss.instance kaydı) varken silinmez (1); durunca veya sinyali eskiyince engellemez', async () => {
    await legacyCutoutQueue();
    const live = createBoss(testDatabaseUrl!, 'worker');
    live.on('error', () => {});
    await live.start();
    const instances = { findLiveInstances: undefined };
    try {
      const r = await cli(['queues', 'delete', JOBS.itemCutout], instances);
      expect(r.exit).toBe(1);
      expect(r.err[0]).toMatch(
        /^HATA: Kombin api\/worker çalışıyor olabilir \(.*kombin-boss-worker 1/,
      );
      expect(r.err[0]).toMatch(/Hiçbir şey silinmedi$/);
      expect(await boss.getQueue(JOBS.itemCutout)).not.toBeNull();

      // Öldürülmüş süreç: kayıt kapanmamış ama sinyali 3 sinyal süresinden eski → engellemez.
      await prisma.$executeRaw`
        UPDATE pgboss.instance SET heartbeat_on = now() - interval '10 minutes'
         WHERE application_name = 'kombin-boss-worker' AND stopped_on IS NULL`;
      // Bu dosyanın kendi `kombin-boss-api` örneği de canlıdır; yalnız worker kaydına bakılır.
      const stale = await cli(['queues', 'delete', JOBS.itemCutout], instances);
      expect(stale.err.join('\n')).not.toMatch(/kombin-boss-worker/);
    } finally {
      await live.stop({ graceful: false });
    }
    // Düzgün duran örnek (`stopped_on` dolu) engellemez.
    const again = createBoss(testDatabaseUrl!, 'worker');
    again.on('error', () => {});
    await again.start();
    expect((await cli(['queues', 'delete', JOBS.itemCutout], instances)).err[0]).toMatch(
      /kombin-boss-worker 1/,
    );
    await again.stop({ graceful: false });
    const stopped = await cli(['queues', 'delete', JOBS.itemCutout], instances);
    expect(stopped.err.join('\n')).not.toMatch(/kombin-boss-worker/);
    // Komutun kendi pg-boss örneği kayıt yazmaz (kendini engellemez).
    const [cliRows] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pgboss.instance WHERE application_name = 'kombin-boss-cli'`;
    expect(cliRows?.n).toBe(0);
  });

  it('K-1: pg-boss başlatılamazsa anlamlı hata (1), hiçbir şey silinmez', async () => {
    await legacyCutoutQueue();
    const r = await cli(['queues', 'delete', JOBS.itemCutout], {
      createBoss: () => ({
        on: () => undefined,
        start: () =>
          Promise.reject(Object.assign(new Error('schema version 99'), { name: 'Error' })),
        stop: () => Promise.resolve(),
        getQueue: () => Promise.reject(new Error('çağrılmamalı')),
        deleteQueue: () => Promise.reject(new Error('çağrılmamalı')),
      }),
    });
    expect(r.exit).toBe(1);
    expect(r.err[0]).toMatch(/^HATA: pg-boss başlatılamadı \(Error: schema version 99\)/);
    expect(await boss.getQueue(JOBS.itemCutout)).not.toBeNull();
  });

  it('veritabanında olmayan kuyruk 0 (silinecek bir şey yok); list kuyrukları ve ilkeyi gösterir', async () => {
    const r = await cli(['queues', 'delete', JOBS.itemCutout]);
    expect(r.exit).toBe(0);
    expect(r.out).toEqual(['Kuyruk yok: item.cutout (silinecek bir şey yok)']);

    await legacyCutoutQueue();
    await boss.send(JOBS.itemCutout, { itemId: 'b' });
    const list = await cli(['queues', 'list']);
    expect(list.exit).toBe(0);
    expect(list.out).toContain(
      '  item.cutout: policy standard, partition false, bekleyen/süren created 1',
    );
  });

  it('banned-words import -: standart girdiden okur, tabloya yazar', async () => {
    const r = await cli(['banned-words', 'import', '-'], {
      readStdin: () => Promise.resolve('# yorum\nKÖTÜ söz\nçirkin --substring\n'),
    });
    expect(r.exit).toBe(0);
    expect(r.out).toEqual(['Kaydedildi: 2 terim']);
    const rows = await prisma.bannedWord.findMany({ orderBy: { term: 'asc' } });
    expect(rows.map((w) => [w.term, w.matchMode])).toEqual([
      ['cirkin', 'SUBSTRING'],
      ['kotu soz', 'WHOLE_WORD'],
    ]);
  });
});
