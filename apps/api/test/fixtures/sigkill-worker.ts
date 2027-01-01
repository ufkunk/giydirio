// K10 (deploy.md 18 A10, sözleşme 22 N-34): gerçek `SIGKILL` testi için çocuk worker süreci.
// `test/worker-sigkill.integration.test.ts` bunu `node --import tsx` ile başlatır; Vitest dosyası değildir.
//
// Üretimdeki `item.process` işleyicisini (mediaJobs, SharpGate, RateLimiter) gerçek pg-boss ile çalıştırır;
// yalnız işleme fonksiyonu test kancasıdır:
//   - girdinin SHA-256'sı `SIGKILL_CRASH_SHA256` listesindeyse kayıt satırı yazılır ve süreç kendini
//     `SIGKILL` ile öldürür (birden çok etiket verildiyse ve paylaşımlı kilitteyse önce komşunun
//     işaret satırını bekler; satır hiç gelmezse ölmez, stderr'e yazıp çıkış kodu 3 ile çıkar);
//   - değilse kayıt satırı (işaret) yazılır, 1,5 sn beklenir ve gerçek `processItemPhoto` çalışır.
// Kayıt satırı (`SIGKILL_CALL_LOG`, eşzamanlı yazılır, ölümden önce diskte): `<spawn> <etiket> <aktif> <özel>`.
//
// Ortam: KOMBIN_TEST_DATABASE_URL, SIGKILL_MEDIA_DIR, SIGKILL_CALL_LOG, SIGKILL_CRASH_SHA256 (virgüllü),
// SIGKILL_TAGS (`<sha256>=<etiket>` virgüllü), SIGKILL_SPAWN (kaçıncı süreç), SIGKILL_IP_HMAC_KEY,
// SIGKILL_EXPIRE_SEC (pg-boss iş süresi).
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { PgBoss } from 'pg-boss';
import { createPrisma } from '../../src/db.ts';
import { createBossQueue } from '../../src/jobs/enqueue.ts';
import { mediaJobs } from '../../src/jobs/media-jobs.ts';
import { JOBS } from '../../src/jobs/queues.ts';
import { registerJobs, type JobLogger } from '../../src/jobs/registry.ts';
import { SharpGate } from '../../src/jobs/sharp-gate.ts';
import { systemClock } from '../../src/lib/clock.ts';
import { configureSharp, processItemPhoto } from '../../src/media/image.ts';
import { MediaStorage } from '../../src/media/storage.ts';
import { RateLimiter } from '../../src/rate-limit/limiter.ts';
import { PgRateLimitStore } from '../../src/rate-limit/store.ts';

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} yok`);
  return value;
}

/** pg-boss iş süresi (testten gelir, kuyruk ayarıyla aynı). Ölümden sonra süreyi test doldurur. */
const SIGKILL_EXPIRE_SEC = Number(env('SIGKILL_EXPIRE_SEC'));
/**
 * Komşu beklemesinin güvenlik sınırı (olağan akışta dolmaz). İş süresinden kısadır: süre dolsaydı iş
 * aynı süreçte yeniden alınırdı. Dolarsa sessizce yalnız ölmek yerine açık hata verilir.
 */
const NEIGHBOUR_WAIT_MS = (SIGKILL_EXPIRE_SEC - 15) * 1000;
/** Sorunsuz işin işaretten sonra beklemesi: komşu, işareti görüp öldürene kadar B kesin sürüyor olsun. */
const OK_HOLD_MS = 1500;

const url = env('KOMBIN_TEST_DATABASE_URL');
const callLog = env('SIGKILL_CALL_LOG');
const spawnIndex = env('SIGKILL_SPAWN');
const crash = new Set(env('SIGKILL_CRASH_SHA256').split(','));
const tags = new Map(
  env('SIGKILL_TAGS')
    .split(',')
    .map((pair) => pair.split('=') as [string, string]),
);

const silent: JobLogger = { info: () => {}, warn: () => {}, error: () => {} };

configureSharp();
const prisma = createPrisma(url, 'worker');
const boss = new PgBoss({
  connectionString: url,
  application_name: 'kombin-boss-sigkill-test',
  schedule: false,
  supervise: true,
  superviseIntervalSeconds: 1,
  monitorIntervalSeconds: 1,
});
boss.on('error', () => {});
await boss.start();

const gate = new SharpGate();
const storage = new MediaStorage(env('SIGKILL_MEDIA_DIR'));
await storage.init();

const neighbourStarted = (): boolean =>
  readFileSync(callLog, 'utf8')
    .split('\n')
    .some((line) => {
      const [spawn, tag] = line.split(' ');
      return spawn === spawnIndex && tag !== undefined && !crash.has(shaOfTag(tag));
    });
const shaOfTag = (tag: string): string => [...tags].find(([, t]) => t === tag)?.[0] ?? '';

const [itemProcess] = mediaJobs({
  prisma,
  clock: systemClock,
  limiter: new RateLimiter(new PgRateLimitStore(prisma), env('SIGKILL_IP_HMAC_KEY'), systemClock),
  storage,
  gate,
  jobs: createBossQueue(boss, () => {}),
  log: silent,
  // Kilit beklemesi denemeyi başlatmayı engellemesin (pay testte 0).
  deadlineMs: 60_000,
  processPhoto: async (input) => {
    const sha = createHash('sha256').update(input).digest('hex');
    const tag = tags.get(sha) ?? '?';
    appendFileSync(
      callLog,
      `${spawnIndex} ${tag} ${gate.activeCount} ${gate.isExclusive ? 1 : 0}\n`,
    );
    if (crash.has(sha)) {
      // Paylaşımlı kilitteyse komşunun işaret satırını bekler. Satır `open_attempts` artışından sonra
      // yazılır; sabit süre bekleyip ölmek B'yi bu ikisinin arasında öldürebiliyordu (A16, K-4).
      if (!gate.isExclusive && tags.size > 1) {
        const until = Date.now() + NEIGHBOUR_WAIT_MS;
        while (!neighbourStarted()) {
          if (Date.now() >= until) {
            writeSync(2, `Komşu iş ${NEIGHBOUR_WAIT_MS} ms içinde başlamadı\n`);
            process.exit(3);
          }
          await sleep(50);
        }
      }
      process.kill(process.pid, 'SIGKILL');
      await sleep(10_000); // SIGKILL anında teslim edilir; buraya gelinmez.
    }
    await sleep(OK_HOLD_MS);
    return processItemPhoto(input);
  },
}).filter((def) => def.name === JOBS.itemProcess);

await registerJobs(
  boss,
  [
    {
      ...itemProcess!,
      queue: { ...itemProcess!.queue, expireInSeconds: SIGKILL_EXPIRE_SEC, retryDelay: 0 },
    },
  ],
  silent,
);
process.stdout.write('hazir\n');
