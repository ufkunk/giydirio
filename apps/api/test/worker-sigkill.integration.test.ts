// K10 (deploy.md 18 A10; sözleşme 8.1 "Testler (rev. 1.3)", 22 N-34): worker'ın GERÇEK `SIGKILL` ile
// öldürülmesi. Öteki worker testleri süreç ölümünü taklit eder (`DeadlineExceeded`); burada ayrı bir Node
// süreci (`fixtures/sigkill-worker.ts`) gerçek pg-boss ile `item.process` çalıştırır ve çökerten dosyada
// kendini `SIGKILL` ile öldürür. Test süreci yeniden başlatır ve ölen sürecin işlerinin pg-boss süresini
// veritabanında doldurur (gerçek süre beklenmez). A, B'nin işaret satırını görmeden ölmez; B, A
// başlamadan bitmiş olabilir, beklentiler bunu da kabul eder.
//
// Yalnız Linux/macOS (CI). Windows'ta `SIGKILL` sinyali yoktur (süreç sonlandırılır, çıkış kodu döner);
// orada atlanır. Yerelde denemek için `KOMBIN_SIGKILL_TEST=1` (çıkış kodu ölüm sayılır).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { MEDIA_QUEUE_OPTIONS } from '../src/jobs/media-queues.ts';
import { JOBS, createBoss } from '../src/jobs/queues.ts';
import { ensureQueue } from '../src/jobs/registry.ts';
import { systemClock } from '../src/lib/clock.ts';
import type { MediaStorage } from '../src/media/storage.ts';
import { RateLimiter } from '../src/rate-limit/limiter.ts';
import { RULES } from '../src/rate-limit/rules.ts';
import { PgRateLimitStore } from '../src/rate-limit/store.ts';
import { buildAuthApp, registerAndVerify, type AuthHarness } from './auth-helpers.ts';
import {
  K8_TABLES,
  TEST_CONFIG,
  createTestMediaStorage,
  createTestPrisma,
  describeDb,
  testDatabaseUrl,
  truncate,
} from './helpers.ts';
import { counter, opsCount, solidJpeg, upload } from './wardrobe-helpers.ts';

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(apiDir, 'test', 'fixtures', 'sigkill-worker.ts');
const isWindows = process.platform === 'win32';
const runHere = !isWindows || process.env.KOMBIN_SIGKILL_TEST === '1';
/**
 * pg-boss iş süresi. Yaşayan süreçte dolmayacak kadar uzundur (yavaş CI'da iş aynı süreçte ikinci kez
 * alınmasın); ölümden sonra `expireActiveJobs` süreyi hemen doldurur.
 */
const EXPIRE_SEC = 60;
const TEST_QUEUE = {
  ...MEDIA_QUEUE_OPTIONS[JOBS.itemProcess],
  expireInSeconds: EXPIRE_SEC,
  retryDelay: 0,
};

interface CallLine {
  spawn: number;
  tag: string;
  active: number;
  exclusive: boolean;
}

describeDb('worker gerçek SIGKILL (N-34, K10)', () => {
  describe.skipIf(!runHere)(
    runHere ? 'alt süreç' : 'alt süreç [ATLANDI: Windows; KOMBIN_SIGKILL_TEST=1 ile zorlanır]',
    () => {
      let prisma: PrismaClient;
      let boss: PgBoss;
      let h: AuthHarness;
      let storage: MediaStorage;
      let me: { token: string; userId: string };
      let callLog: string;

      beforeAll(async () => {
        prisma = createTestPrisma();
        boss = createBoss(testDatabaseUrl!, 'api');
        boss.on('error', () => {});
        await boss.start();
      });
      afterAll(async () => {
        // Sonraki dosyalar kuyruğu koddaki ayarla bulsun.
        await ensureQueue(boss, JOBS.itemProcess, { ...MEDIA_QUEUE_OPTIONS[JOBS.itemProcess] });
        await boss.stop({ graceful: false });
        await prisma.$disconnect();
      });
      beforeEach(async () => {
        await truncate(prisma, K8_TABLES);
        await prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = '${JOBS.itemProcess}'`);
        await ensureQueue(boss, JOBS.itemProcess, TEST_QUEUE);
        storage = createTestMediaStorage();
        h = await buildAuthApp(prisma, { media: storage });
        me = await registerAndVerify(h);
        callLog = path.join(mkdtempSync(path.join(tmpdir(), 'kombin-sigkill-')), 'calls.log');
        writeFileSync(callLog, '');
      });
      afterEach(async () => {
        await h.app.close();
      });

      const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

      /** API ile yükler (PROCESSING + dosya), işi gerçek pg-boss kuyruğuna atar. */
      async function uploaded(image: Buffer): Promise<string> {
        const res = await upload(h.app, me.token, image);
        expect(res.statusCode, res.body).toBe(202);
        h.jobs.clear();
        const id = res.json().item.id as string;
        await boss.send(JOBS.itemProcess, { itemId: id });
        return id;
      }

      const calls = (): CallLine[] =>
        readFileSync(callLog, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const [spawnIndex, tag, active, exclusive] = line.split(' ');
            return {
              spawn: Number(spawnIndex),
              tag: tag!,
              active: Number(active),
              exclusive: exclusive === '1',
            };
          });

      async function settled(ids: string[]): Promise<boolean> {
        const n = await prisma.wardrobeItem.count({
          where: { id: { in: ids }, status: { not: 'PROCESSING' } },
        });
        return n === ids.length;
      }

      /** Ölen sürecin `active` işlerinin süresini doldurur (çalışan worker yokken çağrılır). */
      async function expireActiveJobs(): Promise<void> {
        await prisma.$executeRaw`
          UPDATE pgboss.job SET started_on = started_on - interval '1 hour'
           WHERE name = ${JOBS.itemProcess} AND state = 'active'`;
      }

      /**
       * Worker'ı başlatır; kendiliğinden ölürse (SIGKILL) yeniden başlatır. Bütün kayıtlar
       * `PROCESSING`'den çıkınca son süreci durdurur. Ölümlerin sinyallerini döner.
       */
      async function runWorkers(
        ids: string[],
        tags: Record<string, Buffer>,
        crashing: Buffer[],
      ): Promise<(string | null)[]> {
        const deaths: (string | null)[] = [];
        const deadline = Date.now() + 150_000;
        for (let spawnIndex = 0; ; spawnIndex++) {
          const child = spawn(process.execPath, ['--import', 'tsx', FIXTURE], {
            cwd: apiDir,
            stdio: ['ignore', 'ignore', 'pipe'],
            env: {
              ...process.env,
              KOMBIN_TEST_DATABASE_URL: testDatabaseUrl!,
              SIGKILL_MEDIA_DIR: storage.root,
              SIGKILL_CALL_LOG: callLog,
              SIGKILL_SPAWN: String(spawnIndex),
              SIGKILL_CRASH_SHA256: crashing.map(sha).join(','),
              SIGKILL_TAGS: Object.entries(tags)
                .map(([tag, image]) => `${sha(image)}=${tag}`)
                .join(','),
              SIGKILL_IP_HMAC_KEY: TEST_CONFIG.ipHmacKey,
              SIGKILL_EXPIRE_SEC: String(EXPIRE_SEC),
            },
          });
          let stderr = '';
          child.stderr.on('data', (d: Buffer) => {
            stderr += d.toString();
          });
          // `exit` değil `close`: stderr sonuna kadar okunmadan ölüm nedeni kararlaştırılmasın.
          const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
            child.once('close', (code, signal) => resolve({ code, signal }));
          });
          // Beklenmedik hatada (ör. sorgu hatası) çocuk geride kalıp sonraki dosyaların işlerini almasın.
          try {
            for (;;) {
              if (await settled(ids)) {
                child.kill('SIGTERM');
                await exited;
                return deaths;
              }
              const result = await Promise.race([exited, sleep(250).then(() => null)]);
              if (Date.now() > deadline) {
                child.kill('SIGKILL');
                await exited;
                throw new Error(`Süre doldu (${deaths.length} ölüm). stderr:\n${stderr}`);
              }
              if (result === null) continue;
              const killed =
                result.signal === 'SIGKILL' || (isWindows && result.code !== 0 && stderr === '');
              if (!killed) {
                throw new Error(
                  `Worker beklenmedik biçimde çıktı (kod ${result.code}, sinyal ${result.signal}):\n${stderr}`,
                );
              }
              deaths.push(result.signal);
              if (deaths.length > 4) throw new Error('Çok fazla ölüm: çökme freni çalışmadı');
              await expireActiveJobs();
              break;
            }
          } finally {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          }
        }
      }

      it('çökerten A ile sorunsuz B birlikte ölür; ikinci denemeler özel modda tek tek; A en çok 2 kez işlenir ve FAILED, B READY sayaçsız', async () => {
        const red = await solidJpeg(200, 300, { r: 210, g: 20, b: 30 });
        const blue = await solidJpeg(200, 300, { r: 30, g: 60, b: 200 });
        const a = await uploaded(red);
        const b = await uploaded(blue);

        const deaths = await runWorkers([a, b], { A: red, B: blue }, [red]);

        // İki gerçek süreç ölümü (A'nın 1. ve 2. denemesi); 3. deneme başında işlenmeden FAILED.
        expect(deaths).toHaveLength(2);
        if (!isWindows) expect(deaths).toEqual(['SIGKILL', 'SIGKILL']);
        const lines = calls();
        const aLines = lines.filter((l) => l.tag === 'A');
        const bLines = lines.filter((l) => l.tag === 'B');
        // A en çok 2 kez işlendi: ilki ilk süreçte, ikincisi özel modda tek başına.
        expect(aLines).toHaveLength(2);
        expect(aLines[0]).toMatchObject({ spawn: 0, exclusive: false });
        expect(aLines[1]).toMatchObject({ exclusive: true, active: 1 });
        expect(aLines[1]!.spawn).toBeGreaterThan(0);
        // Özel kilit hiçbir zaman başka bir sharp işiyle paylaşılmadı.
        expect(lines.filter((l) => l.exclusive).every((l) => l.active === 1)).toBe(true);

        // A, B'nin ilk süreçteki işaret satırını görmeden ölmez. B o sırada sürüyorsa komşu olarak öldü:
        // sonraki denemesi özel modda ve kayıt sayaçsız `READY`, `open_attempts` = 1 (8.1 (b), (d)).
        // B, A başlamadan bitmişse (Kugisaki K10 Ö-2) olağan biçimde işlendi (0). Ölçüt B'nin yeniden
        // işlenmesidir.
        expect(bLines[0]?.spawn).toBe(0);
        const diedTogether = bLines.length > 1;
        expect(bLines).toHaveLength(diedTogether ? 2 : 1);
        if (diedTogether) {
          // Etkin iş sayısı denetlenmez: B satırını A kilidi almadan hemen önce yazmış olabilir.
          expect(bLines[0]).toMatchObject({ spawn: 0, exclusive: false });
          expect(bLines[1]).toMatchObject({ exclusive: true, active: 1 });
          expect(bLines[1]!.spawn).toBeGreaterThan(0);
        }

        const items = await prisma.wardrobeItem.findMany({
          where: { id: { in: [a, b] } },
          select: { id: true, status: true, openAttempts: true },
        });
        const byId = new Map(items.map((i) => [i.id, i]));
        expect(byId.get(a)?.status).toBe('FAILED');
        expect(byId.get(b)).toMatchObject({ status: 'READY', openAttempts: diedTogether ? 1 : 0 });
        expect(await prisma.mediaFile.count({ where: { wardrobeItemId: a } })).toBe(0);
        // A çöken iş (2. sınıf); B'ye hiçbir sayaç yazılmadı.
        expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(1);
        expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(1);
        expect(await opsCount(prisma, 'upload_failed_crash')).toBe(1);
        expect(await opsCount(prisma, 'upload_failed_crash_user')).toBe(0);
        expect(await opsCount(prisma, 'upload_failed_system')).toBe(0);
      }, 180_000);

      it('çökme freni: bugün 2 çöken işi olan kullanıcının yeni dosyası süreci bir kez öldürür, ikinci deneme başında işlenmeden FAILED', async () => {
        const limiter = new RateLimiter(
          new PgRateLimitStore(prisma),
          TEST_CONFIG.ipHmacKey,
          systemClock,
        );
        await limiter.hit(RULES.uploadCrashDay, me.userId);
        await limiter.hit(RULES.uploadCrashDay, me.userId);
        const green = await solidJpeg(200, 300, { r: 20, g: 180, b: 40 });
        const c = await uploaded(green);

        const deaths = await runWorkers([c], { C: green }, [green]);

        expect(deaths).toHaveLength(1);
        expect(calls().filter((l) => l.tag === 'C')).toHaveLength(1);
        expect((await prisma.wardrobeItem.findUniqueOrThrow({ where: { id: c } })).status).toBe(
          'FAILED',
        );
        // Fren yolu: kullanıcı çökme eşiği (3. sınıf); crash_day ve upload_failed_crash artmaz.
        expect(await counter(prisma, RULES.uploadCrashDay.name)).toBe(2);
        expect(await opsCount(prisma, 'upload_failed_crash')).toBe(0);
        expect(await opsCount(prisma, 'upload_failed_crash_user')).toBe(1);
        expect(await counter(prisma, RULES.uploadFailedDay.name)).toBe(1);
      }, 180_000);
    },
  );
});
