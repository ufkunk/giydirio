import type { CapacityProvider } from './capacity.ts';
import type { Config } from './config.ts';
import type { BodyTimeouts } from './http/multipart.ts';
import type { PrismaClient } from './db.ts';
import type { JobQueue } from './jobs/enqueue.ts';
import type { Clock } from './lib/clock.ts';
import type { MediaStorage } from './media/storage.ts';
import type { PasswordHasher } from './lib/password.ts';
import type { BannedWordFilter } from './moderation/banned-words.ts';
import type { RateLimiter } from './rate-limit/limiter.ts';
import type { TestHooks } from './outfits/suggest.ts';
import type { WeatherService } from './weather/service.ts';
import type { LegalLibrary } from './web/legal-loader.ts';

/** Uygulamanın kullandığı yapılandırma alt kümesi (testler yalnız bunu verir). */
export type AppConfig = Pick<
  Config,
  | 'trustProxy'
  | 'minAppVersion'
  | 'publicBaseUrl'
  | 'supportEmail'
  | 'ipHmacKey'
  | 'codeHmacKey'
  | 'emailBlockHmacKey'
  | 'emailDailyLimit'
  | 'emailDayTz'
  | 'weatherUpstreamPerSec'
  | 'weatherUpstreamPerMin'
  | 'panelKey'
  | 'mediaQuotaBytes'
  | 'minFreePercent'
>;

/** Uçların ortak bağımlılıkları. */
export interface AppContext {
  config: AppConfig;
  prisma: PrismaClient;
  clock: Clock;
  limiter: RateLimiter;
  capacity: CapacityProvider;
  /** E-posta ve diğer arka plan işlerinin kuyruğu (API yalnız ekler, worker işler). */
  jobs: JobQueue;
  passwords: PasswordHasher;
  bannedWords: BannedWordFilter;
  legal: LegalLibrary;
  /** Medya klasörü (K5). */
  media: MediaStorage;
  /** Dosyalı uçların gövde okuma zaman aşımları (8.1, 8.10; testte kısaltılır). */
  bodyTimeouts: BodyTimeouts;
  /** Medya okuma sayacı (9.1, 1.500/dk): API belleğinde, genel sayaçtan ayrı (1.9). */
  mediaReads: RateLimiter;
  /** İsteğin doğrudan karşı ucu güvenilen vekil (Caddy) mi? Değilse iç ağdan gelmiştir. */
  isFromTrustedProxy(remoteAddress: string | undefined): boolean;
  /** Hava servisi önbelleği ve tavanı (10.1, K6). */
  weather: WeatherService;
  /** Yalnız entegrasyon testlerinde dolu (6.5 "Test kancası"); üretimde `undefined`. */
  testHooks?: TestHooks;
}
