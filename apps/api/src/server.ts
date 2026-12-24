// API sürecinin giriş noktası (`node --conditions=kombin-dist dist/server.js`). Uygulama fabrikası
// `app.ts`'tedir. API pg-boss'a yalnız iş ekler (zamanlama ve bakım worker'dadır).
import { buildApp } from './app.ts';
import { loadConfigOrExit } from './config.ts';
import { createPrisma } from './db.ts';
import { errorLogFields } from './errors.ts';
import { createBossQueue } from './jobs/enqueue.ts';
import { EMAIL_QUEUE_OPTIONS } from './jobs/email.ts';
import { createBoss } from './jobs/queues.ts';
import { ensureQueue } from './jobs/registry.ts';
import { MEDIA_QUEUE_OPTIONS } from './jobs/media-queues.ts';
import { configureSharp } from './media/image.ts';
import { MediaStorage } from './media/storage.ts';
import { systemClock } from './lib/clock.ts';
import { createCapacityProvider } from './ops/measure.ts';
import { createMetNorwayClient } from './weather/met-client.ts';

const config = loadConfigOrExit('api');
// API sharp'ı yalnız görsel başlığı için kullanır (8.1 adım 8); ayar worker'la aynı (mimari 3.3).
configureSharp();
const prisma = createPrisma(config.databaseUrl, 'api');
const boss = createBoss(config.databaseUrl, 'api');

let jobErrorLogger: (job: string, err: unknown) => void = () => {};
const jobs = createBossQueue(boss, (job, err) => jobErrorLogger(job, err));

const app = await buildApp({
  config,
  prisma,
  jobs,
  // KOMBIN-NFR-06 (K8): kota ve boş alan koruması; 30 sn bellek önbelleği.
  capacity: createCapacityProvider({
    prisma,
    config,
    mediaDir: config.mediaDir,
    clock: systemClock,
  }),
  media: new MediaStorage(config.mediaDir),
  weatherUpstream: createMetNorwayClient({ userAgent: config.weatherUserAgent }),
  logger: { level: config.logLevel, base: { process: 'kombin-api' } },
});
// İş verisi (adres, kod) loglanmaz; yalnız iş adı ve hata sınıfı.
jobErrorLogger = (job, err) =>
  app.log.error({ job, err: { name: (err as Error)?.name } }, 'İş kuyruğa eklenemedi');
boss.on('error', (err: Error) => app.log.error({ err: { name: err.name } }, 'pg-boss hatası'));
app.addHook('onClose', async () => {
  await boss.stop({ graceful: true, timeout: 5000 });
  await prisma.$disconnect();
});

try {
  await boss.start();
  // Kuyruklar worker başlamadan da var olsun (ilk e-posta işi kaybolmasın); ayarlar worker'la aynı
  // ve var olan kuyrukta güncellenir.
  for (const [name, options] of Object.entries({
    ...EMAIL_QUEUE_OPTIONS,
    ...MEDIA_QUEUE_OPTIONS,
  })) {
    await ensureQueue(boss, name, { ...options });
  }
} catch (err) {
  app.log.error({ err: { name: (err as Error).name } }, 'İş kuyruğu başlatılamadı');
  process.exit(1);
}

let shuttingDown = false;
const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'Kapatılıyor');
  let exitCode = 0;
  try {
    await app.close();
  } catch (err) {
    app.log.error({ err: errorLogFields(err) }, 'Kapanış sırasında hata');
    exitCode = 1;
  }
  process.exit(exitCode);
};
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  app.log.error({ err: errorLogFields(err) }, 'Sunucu başlatılamadı');
  process.exit(1);
}
