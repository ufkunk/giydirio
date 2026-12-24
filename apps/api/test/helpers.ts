// Entegrasyon test yardımcıları: uygulama kurma, test veritabanı, tablo temizliği, elle ilerleyen saat.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { describe, inject } from 'vitest';
import { buildApp, type BuildAppOptions } from '../src/app.ts';
import type { AppConfig } from '../src/context.ts';
import { createPrisma, type PrismaClient } from '../src/db.ts';
import { MemoryJobQueue } from '../src/jobs/enqueue.ts';
import type { Clock } from '../src/lib/clock.ts';
import { createPasswordHasher } from '../src/lib/password.ts';
import { MediaStorage } from '../src/media/storage.ts';
import { MemoryRateLimitStore } from '../src/rate-limit/store.ts';
import { WeatherUpstreamError, type WeatherUpstream } from '../src/weather/met-client.ts';

export const testDatabaseUrl = inject('testDatabaseUrl');
const skipReason = inject('testDatabaseSkipReason');

/** Gerçek PostgreSQL gerektiren testler. Veritabanı yoksa açık mesajla atlanır. */
export const describeDb = (name: string, fn: () => void) =>
  describe.skipIf(!testDatabaseUrl)(
    testDatabaseUrl ? name : `${name} [ATLANDI: ${skipReason ?? 'test veritabanı yok'}]`,
    fn,
  );

/**
 * Test yapılandırması. `inject()` istekleri 127.0.0.1'den gelir; bu adres güvenilen vekil (Caddy)
 * sayılır, böylece `X-Forwarded-For` ile farklı istemci IP'leri denenebilir. İç ağı (Docker sağlık
 * denetimi) denemek için `inject({ remoteAddress: '10.0.0.5' })`.
 */
export const TEST_CONFIG: AppConfig = {
  trustProxy: ['127.0.0.1'],
  minAppVersion: '0.0.0',
  publicBaseUrl: 'https://kombin.test',
  supportEmail: 'destek@kombin.test',
  ipHmacKey: 'test-ip-hmac-anahtari-0123456789abcdef',
  codeHmacKey: 'test-kod-hmac-anahtari-0123456789abcdef',
  emailBlockHmacKey: 'test-engel-hmac-anahtari-0123456789abcd',
  emailDailyLimit: 300,
  emailDayTz: 'UTC',
  weatherUpstreamPerSec: 10,
  weatherUpstreamPerMin: 300,
  // 4.3 panel ucu testlerde kapalı; panel testleri `config: { panelKey }` verir.
  panelKey: null,
  mediaQuotaBytes: 22 * 1024 ** 3,
  minFreePercent: 10,
};

/**
 * Varsayılan hava istemcisi: her çağrıda hata (testler dış ağa çıkmaz; MET Norway'e istek atılmaz).
 * Hava testleri `test/weather-helpers.ts`'teki sahte istemciyi verir.
 */
export const failingWeatherUpstream: WeatherUpstream = {
  fetchForecast: () => Promise.reject(new WeatherUpstreamError('network')),
};

/** Testlerde hızlı argon2id (zamanlama testi üretim parametrelerini kendisi verir). */
export const FAST_ARGON2 = { memoryCost: 1024, timeCost: 1, parallelism: 1 } as const;

export function createTestPrisma(): PrismaClient {
  if (!testDatabaseUrl) throw new Error('Test veritabanı yok');
  return createPrisma(testDatabaseUrl, 'api');
}

/** Hiç bağlanamayan istemci: veritabanı kullanmayan testler (bağlantı ilk sorguda denenir). */
export function createUnusedPrisma(): PrismaClient {
  return createPrisma('postgresql://unused:unused@127.0.0.1:1/unused', 'api');
}

export class FakeClock implements Clock {
  constructor(private current: Date = new Date('2026-12-14T10:00:30.000Z')) {}
  now(): Date {
    return new Date(this.current.getTime());
  }
  set(date: Date): void {
    this.current = new Date(date.getTime());
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export type TestAppOptions = Partial<
  Omit<BuildAppOptions, 'config' | 'jobs' | 'weatherUpstream'>
> & {
  weatherUpstream?: WeatherUpstream;
  /** Verilmezse yeni `MemoryJobQueue`. */
  jobs?: MemoryJobQueue;
  config?: Partial<AppConfig>;
  /** Kayıttan önce teste özel uç eklemek için (ör. sürüm kontrolü denenecek `/api/v1` ucu). */
  extend?: (app: FastifyInstance) => void;
};

/**
 * Test uygulaması. `prisma` verilmezse hiç bağlanamayan istemci, `rateLimitStore` verilmezse bellek
 * deposu kullanılır (veritabanısız testler). Gerçek Postgres sayaçları için `PgRateLimitStore` verilir.
 */
export async function buildTestApp(options: TestAppOptions = {}): Promise<FastifyInstance> {
  const { config, extend, ...rest } = options;
  const app = await buildApp({
    prisma: rest.prisma ?? createUnusedPrisma(),
    media: rest.media ?? createTestMediaStorage(),
    rateLimitStore: rest.rateLimitStore ?? new MemoryRateLimitStore(),
    // Sabit saat: pencere sınırı testin ortasına denk gelip sonucu değiştirmesin.
    clock: rest.clock ?? new FakeClock(),
    jobs: rest.jobs ?? new MemoryJobQueue(),
    passwords: rest.passwords ?? fastPasswords,
    ...rest,
    weatherUpstream: rest.weatherUpstream ?? failingWeatherUpstream,
    config: { ...TEST_CONFIG, ...config },
  });
  extend?.(app);
  await app.ready();
  return app;
}

const fastPasswords = createPasswordHasher(FAST_ARGON2);

/** Geçici medya klasörü (her çağrıda yeni; işletim sisteminin geçici klasöründe). */
export function createTestMediaStorage(): MediaStorage {
  return new MediaStorage(mkdtempSync(path.join(tmpdir(), 'kombin-media-')));
}

/** API'nin K3'te yazdığı tablolar; testler arasında boşaltılır. */
export const K3_TABLES = ['client_errors', 'rate_limit_counters', 'ops_daily_counters'] as const;

/** K4 hesap tabloları (+ K3); `users` cascade ile oturum, kabul, rıza, tercih satırlarını da siler. */
export const K4_TABLES = [
  ...K3_TABLES,
  'verification_codes',
  'code_ip_lockouts',
  'code_email_blocks',
  'email_code_cap_streaks',
  'email_block_list',
  'email_daily_usage',
  'banned_words',
  'sessions',
  'legal_acceptances',
  'location_consent_events',
  'user_preferences',
  'notifications',
  'friendships',
  'users',
  'usernames',
] as const;

/** K5 gardırop ve medya tabloları (+ K4). `media_usage` TRUNCATE'te trigger çalışmaz: fark ölçülür. */
export const K5_TABLES = [
  'media_deletion_queue',
  'media_files',
  'wardrobe_items',
  ...K4_TABLES,
] as const;

/** K6 öneri, geri bildirim ve giydiklerim tabloları (+ K5). */
export const K6_TABLES = [
  'outfit_feedback_items',
  'outfit_feedback',
  'outfit_impressions',
  'wear_log_items',
  'wear_logs',
  ...K5_TABLES,
] as const;

/** K7 arkadaşlık, paylaşım, beğeni ve moderasyon kancası tabloları (+ K6). */
export const K7_TABLES = [
  'share_likes',
  'hidden_shares',
  'share_item_copies',
  'shares',
  'friend_requests',
  'friendships',
  'user_blocks',
  'moderation_cases',
  ...K6_TABLES,
] as const;

/** K8 şikayet, moderasyon ve işletim tabloları (+ K7). */
export const K8_TABLES = [
  'report_shares',
  'reports',
  'moderation_actions',
  'moderator_case_alerts',
  'moderator_alert_states',
  'ops_alert_events',
  'ops_alert_states',
  'ops_daily_measurements',
  ...K7_TABLES,
] as const;

export async function truncate(
  prisma: PrismaClient,
  tables: readonly string[] = K3_TABLES,
): Promise<void> {
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`);
}
