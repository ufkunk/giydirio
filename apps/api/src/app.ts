// Fastify uygulama fabrikası. Dinlemeye başlamaz: testler `inject()` ile, `server.ts` `listen()` ile
// kullanır.
import { API_PREFIX, BODY_LIMITS } from '@kombin/contract';
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import proxyAddr from 'proxy-addr';
import { alwaysOpenCapacity, type CapacityProvider } from './capacity.ts';
import type { AppConfig, AppContext } from './context.ts';
import type { PrismaClient } from './db.ts';
import { errorHandler, notFoundHandler } from './errors.ts';
import { registerHttpHooks } from './http/hooks.ts';
import type { BodyTimeouts } from './http/multipart.ts';
import type { JobQueue } from './jobs/enqueue.ts';
import { systemClock, type Clock } from './lib/clock.ts';
import { createPasswordHasher, type PasswordHasher } from './lib/password.ts';
import { createBannedWordFilter, type BannedWordFilter } from './moderation/banned-words.ts';
import type { MediaStorage } from './media/storage.ts';
import { RateLimiter } from './rate-limit/limiter.ts';
import { MemoryRateLimitStore, PgRateLimitStore, type RateLimitStore } from './rate-limit/store.ts';
import { authRoutes } from './routes/auth.ts';
import { clientErrorRoutes } from './routes/client-errors.ts';
import { healthRoutes } from './routes/health.ts';
import { mediaRoutes } from './routes/media.ts';
import { meRoutes } from './routes/me.ts';
import { metaRoutes } from './routes/meta.ts';
import { moderationRoutes } from './routes/moderation.ts';
import { opsRoutes } from './routes/ops.ts';
import { outfitRoutes } from './routes/outfits.ts';
import { shareRoutes } from './routes/shares.ts';
import { socialRoutes } from './routes/social.ts';
import type { TestHooks } from './outfits/suggest.ts';
import { bumpOpsCounter } from './ops/counters.ts';
import type { WeatherUpstream } from './weather/met-client.ts';
import { WEATHER_UPSTREAM_CAPPED, WeatherService } from './weather/service.ts';
import { wardrobeRoutes } from './routes/wardrobe.ts';
import { loadLegalLibrary, type LegalLibrary } from './web/legal-loader.ts';
import { BODY_TIMEOUTS } from './wardrobe/constants.ts';
import { webNotFound, webRoutes } from './web/routes.ts';

export interface BuildAppOptions {
  config: AppConfig;
  prisma: PrismaClient;
  /** pino ayarı; verilmezse log kapalı (testler). */
  logger?: FastifyServerOptions['logger'];
  clock?: Clock;
  /** Varsayılan Postgres (`rate_limit_counters`); veritabanısız testler bellek deposu verir. */
  rateLimitStore?: RateLimitStore;
  capacity?: CapacityProvider;
  /**
   * İş kuyruğu (zorunlu: unutulursa e-postalar sessizce düşmesin). `server.ts` pg-boss kuyruğunu,
   * testler `MemoryJobQueue`'yu verir (e-posta işleri ve kodlar oradan okunur).
   */
  jobs: JobQueue;
  /** Varsayılan üretim argon2id parametreleri; testler hızlı parametre verebilir. */
  passwords?: PasswordHasher;
  /** Varsayılan `banned_words` tablosu (60 sn önbellek). */
  bannedWords?: BannedWordFilter;
  /** Varsayılan `src/web/legal/` dosyaları. */
  legal?: LegalLibrary;
  /** Medya klasörü (K5; zorunlu: `server.ts` `KOMBIN_MEDIA_DIR`'den, testler geçici klasörden). */
  media: MediaStorage;
  /** Varsayılan `BODY_TIMEOUTS`; testler (8.10 (o)) kısaltır. */
  bodyTimeouts?: BodyTimeouts;
  /**
   * Hava servisi (10.1, K6; zorunlu: testler dış ağa çıkmasın). `server.ts` MET Norway istemcisini,
   * testler sahte istemciyi verir.
   */
  weatherUpstream: WeatherUpstream;
  /**
   * Yalnız entegrasyon testleri (sözleşme 6.5 "Test kancası"). `server.ts` bu seçeneği hiç geçmez;
   * ortam değişkeniyle açılamaz.
   */
  testHooks?: TestHooks;
}

/**
 * İsteğin (başlık + gövde) tamamının alınması için üst sınır (Node `server.requestTimeout`; Fastify'da
 * varsayılan 0 = sınırsız). Dosyalı uçların kendi gövde zaman aşımından (`BODY_TIMEOUTS.totalMs`)
 * uzundur: o uçlarda önce uygulamanın kesmesi (yarıda kesilen gövde, durum değişmez) beklenir; bu sınır
 * yalnız asılı kalan bağlantıya karşı dış güvencedir. Dolarsa Node `408` yazar ve bağlantıyı kapatır.
 */
export const REQUEST_TIMEOUT_MS = 200_000;

/**
 * Log ayarına güvence ekler (1.12): istek nesnesi loglanmaz (`LogController` + kendi satırımız),
 * yine de bir yerden başlık düşerse gizli başlıklar silinir.
 */
function safeLogger(logger: FastifyServerOptions['logger']): FastifyServerOptions['logger'] {
  if (logger === undefined || logger === false) return false;
  const base = logger === true ? {} : (logger as Exclude<typeof logger, boolean>);
  return {
    ...base,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers["x-install-id"]',
        'req.headers["idempotency-key"]',
        'headers.authorization',
        'headers["x-install-id"]',
        'headers["idempotency-key"]',
      ],
      remove: true,
    },
  } as FastifyServerOptions['logger'];
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = options;
  const app = Fastify({
    logger: safeLogger(options.logger),
    // Yalnız Caddy'nin sabit IP'si (mimari 3.1); `request.ip` X-Forwarded-For'dan gelir.
    trustProxy: config.trustProxy,
    // Fastify'ın kendi istek satırları kapalı (URL, IP taşır); yerine hooks.ts'teki satır yazılır.
    logController: new LogController({ disableRequestLogging: true }),
    exposeHeadRoutes: false,
    bodyLimit: BODY_LIMITS.jsonBytes,
    requestTimeout: REQUEST_TIMEOUT_MS,
  });

  const clock = options.clock ?? systemClock;
  const trust = proxyAddr.compile(config.trustProxy);
  const ctx: AppContext = {
    config,
    prisma: options.prisma,
    clock,
    limiter: new RateLimiter(
      options.rateLimitStore ?? new PgRateLimitStore(options.prisma),
      config.ipHmacKey,
      clock,
    ),
    capacity: options.capacity ?? alwaysOpenCapacity,
    jobs: options.jobs,
    passwords: options.passwords ?? createPasswordHasher(),
    bannedWords: options.bannedWords ?? createBannedWordFilter(options.prisma, clock),
    legal:
      options.legal ??
      loadLegalLibrary({
        supportEmail: config.supportEmail ?? '',
        domain: config.publicBaseUrl.replace(/^https?:\/\//, ''),
      }),
    media: options.media,
    bodyTimeouts: options.bodyTimeouts ?? BODY_TIMEOUTS,
    // 9.1: medya okuma sayacı API belleğindedir (1.9); genel 600/dk'ya sayılmaz.
    mediaReads: new RateLimiter(new MemoryRateLimitStore(), config.ipHmacKey, clock),
    isFromTrustedProxy: (address) => address !== undefined && trust(address, 0),
    weather: new WeatherService({
      upstream: options.weatherUpstream,
      clock,
      perSecond: config.weatherUpstreamPerSec,
      perMinute: config.weatherUpstreamPerMin,
      onCapped: () => bumpOpsCounter(options.prisma, WEATHER_UPSTREAM_CAPPED, clock.now()),
      // Yalnız hata türü; koordinat ve adres yok (1.12).
      onUpstreamError: (kind) => app.log.warn({ weatherError: kind }, 'Hava servisine ulaşılamadı'),
    }),
    ...(options.testHooks ? { testHooks: options.testHooks } : {}),
  };
  await ctx.media.init();
  // Bölge önbelleği 30 dakikadan eski kayıt tutmasın (trafik olmasa da; mimari 5.2).
  const weatherSweep = setInterval(() => ctx.weather.purgeExpired(), 60_000);
  weatherSweep.unref();
  app.addHook('onClose', async () => clearInterval(weatherSweep));

  // 1.5: JSON gövdeli istekte yalnız application/json; Fastify'ın varsayılan text/plain ayrıştırıcısı
  // kaldırılır (başka tür → 415). Multipart yalnız dosyalı uçlarda (routes/wardrobe.ts, K5).
  app.removeContentTypeParser('text/plain');

  // `/api` altında JSON `404`, öbür yollarda W-05 `404` sayfası (18).
  const webNotFoundHandler = webNotFound(ctx);
  app.setNotFoundHandler((request, reply) =>
    request.url === '/api' || request.url.startsWith('/api/')
      ? notFoundHandler(request, reply)
      : webNotFoundHandler(request, reply),
  );
  app.setErrorHandler(errorHandler);
  registerHttpHooks(app, ctx);

  await app.register(async (api) => healthRoutes(api, ctx), { prefix: '/api' });
  await app.register(
    async (v1) => {
      await metaRoutes(v1, ctx);
      await clientErrorRoutes(v1, ctx);
      await authRoutes(v1, ctx);
      await meRoutes(v1, ctx);
      await wardrobeRoutes(v1, ctx);
      await mediaRoutes(v1, ctx);
      await outfitRoutes(v1, ctx);
      await socialRoutes(v1, ctx);
      await shareRoutes(v1, ctx);
      await moderationRoutes(v1, ctx);
      await opsRoutes(v1, ctx);
    },
    { prefix: API_PREFIX },
  );
  await app.register(async (web) => webRoutes(web, ctx));

  return app;
}
