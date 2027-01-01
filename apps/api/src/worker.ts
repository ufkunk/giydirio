// Worker sürecinin giriş noktası (`node --conditions=kombin-dist dist/worker.js`): pg-boss işleri
// (sözleşme 19.2). Bütün veritabanı bağlantıları 19.2'deki oturum ayarlarıyla açılır.
import { pino } from 'pino';
import { loadConfigOrExit } from './config.ts';
import { createPrisma } from './db.ts';
import { errorLogFields } from './errors.ts';
import { createEmailSender } from './email/sender.ts';
import { cleanupDailyJob } from './jobs/cleanup-daily.ts';
import { cleanupHourlyJob } from './jobs/cleanup-hourly.ts';
import { emailJobs } from './jobs/email.ts';
import { WORKER_SHUTDOWN_GRACE_MS } from './jobs/constants.ts';
import { createBossQueue } from './jobs/enqueue.ts';
import { mediaJobs } from './jobs/media-jobs.ts';
import { mediaPurgeJob } from './jobs/media-purge.ts';
import { mediaReconcileJob } from './jobs/media-reconcile.ts';
import { moderationAlertsJob } from './jobs/moderation-alerts.ts';
import { opsMeasureJob } from './jobs/ops-measure.ts';
import { createBoss } from './jobs/queues.ts';
import { registerJobs, type JobLogger } from './jobs/registry.ts';
import { SharpGate } from './jobs/sharp-gate.ts';
import { systemClock } from './lib/clock.ts';
import { configureSharp } from './media/image.ts';
import { MediaStorage } from './media/storage.ts';
import { RateLimiter } from './rate-limit/limiter.ts';
import { PgRateLimitStore } from './rate-limit/store.ts';

const config = loadConfigOrExit('worker');
const logger = pino({ level: config.logLevel, base: { process: 'kombin-worker' } });
const log: JobLogger = {
  info: (o, m) => logger.info(o, m),
  warn: (o, m) => logger.warn(o, m),
  error: (o, m) => logger.error(o, m),
};

// sharp: tek libvips iş parçacığı, önbellek kapalı (mimari 3.3); ilk sharp işinden önce.
configureSharp();

const prisma = createPrisma(config.databaseUrl, 'worker');
const boss = createBoss(config.databaseUrl, 'worker');
boss.on('error', (err: Error) => logger.error({ err: { name: err.name } }, 'pg-boss hatası'));

try {
  await boss.start();
  const sender = createEmailSender(config);
  logger.info({ transport: sender.name }, 'E-posta gönderici');
  const storage = new MediaStorage(config.mediaDir);
  await storage.init();
  // Sayaçlar (upload_failed_day, upload_crash_day) API ile aynı Postgres tablosunda.
  const limiter = new RateLimiter(new PgRateLimitStore(prisma), config.ipHmacKey, systemClock);
  const jobs = createBossQueue(boss, (job) => logger.error({ job }, 'İş kuyruğa alınamadı'));
  await registerJobs(
    boss,
    [
      cleanupHourlyJob({ prisma, clock: systemClock, log, media: { limiter, storage, jobs } }),
      ...emailJobs({ prisma, clock: systemClock, log, sender, config }),
      // sharp işleri: üç kuyruk tek okuyucu-yazıcı kilidini paylaşır (toplam 2, özel mod 1).
      ...mediaJobs({
        prisma,
        clock: systemClock,
        limiter,
        storage,
        gate: new SharpGate(),
        jobs,
        log,
      }),
      mediaPurgeJob({ prisma, storage, clock: systemClock, log }),
      cleanupDailyJob({ prisma, clock: systemClock, log, keys: config }),
      mediaReconcileJob({ prisma, storage, clock: systemClock, log, jobs }),
      moderationAlertsJob({ prisma, clock: systemClock, log, jobs }),
      opsMeasureJob({
        prisma,
        clock: systemClock,
        log,
        jobs,
        mediaDir: config.mediaDir,
        config,
      }),
    ],
    log,
  );
  logger.info('Worker başladı');
} catch (err) {
  logger.error({ err: errorLogFields(err) }, 'Worker başlatılamadı');
  process.exit(1);
}

let shuttingDown = false;
const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Kapatılıyor: yeni iş alınmıyor, süren işler bekleniyor');
  let exitCode = 0;
  try {
    await boss.stop({ graceful: true, timeout: WORKER_SHUTDOWN_GRACE_MS });
    await prisma.$disconnect();
  } catch (err) {
    logger.error({ err: errorLogFields(err) }, 'Kapanış sırasında hata');
    exitCode = 1;
  }
  process.exit(exitCode);
};
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
