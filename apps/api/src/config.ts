// Ortam değişkenlerinin doğrulanması (K3). Değişkenlerin listesi ve açıklaması: kök `env.example`.
// Eksik veya bozuk değerde süreç anlaşılır bir mesajla başlamaz; mesajda değerler YAZILMAZ, yalnız
// değişken adı ve kural yazılır.
import { isIP } from 'node:net';
import path from 'node:path';
import { APP_VERSION_PATTERN, DEFAULT_MIN_APP_VERSION } from '@kombin/contract';
import { z } from 'zod';

/** proxy-addr'in tanıdığı hazır adres grupları. */
const TRUST_PROXY_PRESETS = new Set(['loopback', 'linklocal', 'uniquelocal']);

/** Tek bir TRUST_PROXY öğesi: hazır grup, IP veya IP/önek (CIDR). */
export function isValidTrustProxyEntry(entry: string): boolean {
  if (TRUST_PROXY_PRESETS.has(entry)) return true;
  const [ip, prefix, ...rest] = entry.split('/');
  if (rest.length > 0 || !ip) return false;
  const family = isIP(ip);
  if (family === 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  const bits = Number(prefix);
  return bits >= 0 && bits <= (family === 4 ? 32 : 128);
}

/** Üretimde kabul edilen en geniş CIDR önekleri (Caddy sabit IP'li tek konteyner, mimari 3.1). */
export const TRUST_PROXY_MIN_PREFIX = { 4: 24, 6: 112 } as const;

/**
 * Üretimde güvenilen vekil dar olmalı: hazır gruplar (`loopback`, `uniquelocal` ...) ve geniş
 * aralıklar (`0.0.0.0/0`, `::/0`, `10.0.0.0/8` ...) reddedilir. Geniş değer, Caddy dışındaki
 * istemcilerin `X-Forwarded-For` ile sahte IP vermesine ya da herkesin tek sayacı paylaşmasına yol açar.
 */
export function isNarrowTrustProxyEntry(entry: string): boolean {
  if (!isValidTrustProxyEntry(entry) || TRUST_PROXY_PRESETS.has(entry)) return false;
  const [ip = '', prefix] = entry.split('/');
  const family = isIP(ip) as 4 | 6;
  if (ip === '0.0.0.0' || ip === '::') return false;
  if (prefix === undefined) return true;
  return Number(prefix) >= TRUST_PROXY_MIN_PREFIX[family];
}

/**
 * Örnek dosyadan kopyalanmış ya da elle uydurulmuş zayıf anahtarları yakalar (`<rastgele-anahtar>`
 * gibi yer tutucular dahil). Gerçek rastgele anahtar (`openssl rand -base64 48`) takılmaz.
 */
const PLACEHOLDER_PATTERN =
  /[<>]|change[-_ ]?me|replace[-_ ]?me|placeholder|example|ornek|örnek|rastgele|your[-_ ]?secret|dummy|xxxx|insecure|test[-_ ]?only|dev[-_ ]?only/i;

export function isPlaceholderSecret(value: string): boolean {
  if (PLACEHOLDER_PATTERN.test(value)) return true;
  return new Set(value).size < 10;
}

/** Panel anahtarı biçimi (RFC 6750 `token68`, 32-256 karakter; sözleşme 4.3). */
export const PANEL_KEY_PATTERN = /^[A-Za-z0-9._~+/=-]{32,256}$/;

/** Ana makine adı, geliştirmede isteğe bağlı port ile (`localhost:3000`). Şema ve yol yok. */
const DOMAIN_PATTERN =
  /^(?=.{1,253}(?::\d{1,5})?$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/i;

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** `User-Agent` içine yazılacağı için boşluk ve denetim karakteri yok. */
const WEATHER_CONTACT_URL = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/;

/** MET Norway'e uygulamayı tanıtan ad (kişisel bilgi yok; mimari 5.1). */
export const WEATHER_USER_AGENT_PRODUCT = 'Giydirio/1.0';

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Boş dize "verilmedi" sayılır (`.env`'de `ANAHTAR=` satırı). */
const emptyToUndefined = (value: unknown) => (value === '' ? undefined : value);

const optionalString = () =>
  z.preprocess(emptyToUndefined, z.string().optional()).transform((v) => v ?? null);

const intWithDefault = (fallback: number, min: number, max = Number.MAX_SAFE_INTEGER) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).max(max).default(fallback));

/** Bağlantı adresinin sorgu kısmında `name` parametresi var mı (büyük/küçük harf ayırmadan). */
function hasUrlParam(url: string, name: string): boolean {
  const query = url.split('?').slice(1).join('?').split('#')[0] ?? '';
  return [...new URLSearchParams(query).keys()].some((key) => key.trim().toLowerCase() === name);
}

const secret = (name: string) =>
  z
    .string({ error: `${name} zorunlu` })
    .min(32, `${name} en az 32 karakter olmalı (ör. openssl rand -base64 48)`);

const envSchema = z
  .object({
    /** Varsayılanı yok: unutulursa güvensiz tarafa düşülmesin. */
    NODE_ENV: z.enum(['development', 'test', 'production'], {
      error: 'NODE_ENV development, test veya production olmalı',
    }),
    HOST: z.preprocess(emptyToUndefined, z.string().min(1).default('0.0.0.0')),
    PORT: intWithDefault(3000, 1, 65535),
    LOG_LEVEL: z.preprocess(
      emptyToUndefined,
      z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    ),
    DATABASE_URL: z
      .string({ error: 'DATABASE_URL zorunlu' })
      .refine((v) => /^postgres(?:ql)?:\/\//.test(v) && !/[<>]/.test(v), {
        message:
          'DATABASE_URL bir PostgreSQL bağlantı adresi olmalı (postgresql://...; örnek dosyadaki <...> yer tutucusu değil)',
      })
      // Uygulama her bağlantıya `options=-c TimeZone=UTC` verir (jobs/constants.ts
      // `pgSessionOptions`, mimari 3.2); adresteki `options` bunu sessizce ezerdi (Y1o K-3).
      .refine((v) => !hasUrlParam(v, 'options'), {
        message:
          "DATABASE_URL 'options' sorgu parametresi içermemeli (oturum ayarlarını uygulama verir)",
      }),
    /**
     * Caddy'nin sabit IP'si (mimari 3.1 `KOMBIN_CADDY_IP`); virgülle ayrılmış liste. Üretimde
     * zorunlu ve dar (aşağıdaki superRefine); geliştirme/testte verilmezse `loopback`.
     */
    TRUST_PROXY: z
      .preprocess(emptyToUndefined, z.string().optional())
      .transform((v) =>
        v === undefined
          ? null
          : v
              .split(',')
              .map((s) => s.trim())
              .filter((s) => s.length > 0),
      )
      .refine((list) => list === null || (list.length > 0 && list.every(isValidTrustProxyEntry)), {
        message:
          'TRUST_PROXY virgülle ayrılmış IP, CIDR veya loopback/linklocal/uniquelocal olmalı',
      }),
    KOMBIN_DOMAIN: z
      .string({ error: 'KOMBIN_DOMAIN zorunlu (ör. ornekalan.com; geliştirmede localhost)' })
      .refine((v) => DOMAIN_PATTERN.test(v), {
        message: 'KOMBIN_DOMAIN yalnız alan adı olmalı (şema ve yol olmadan, ör. ornekalan.com)',
      }),
    KOMBIN_IP_HMAC_KEY: secret('KOMBIN_IP_HMAC_KEY'),
    KOMBIN_CODE_HMAC_KEY: secret('KOMBIN_CODE_HMAC_KEY'),
    KOMBIN_EMAIL_BLOCK_HMAC_KEY: secret('KOMBIN_EMAIL_BLOCK_HMAC_KEY'),
    KOMBIN_PANEL_KEY: optionalString().refine((v) => v === null || PANEL_KEY_PATTERN.test(v), {
      message:
        'KOMBIN_PANEL_KEY 32-256 karakter olmalı ve yalnız A-Z a-z 0-9 . _ ~ + / = - içermeli (boş = panel kapalı)',
    }),
    /** Boş bırakılabilir; boşken sağlık ucu 503 döner (mimari 4.6). */
    KOMBIN_SUPPORT_EMAIL: optionalString().refine((v) => v === null || EMAIL_PATTERN.test(v), {
      message: 'KOMBIN_SUPPORT_EMAIL geçerli bir e-posta adresi olmalı (veya boş)',
    }),
    /**
     * E-posta gönderimi (mimari 4.5, rev. 2.12): `brevo` (Brevo işlem e-postası HTTP API'si; anahtar
     * zorunlu), `console` (yalnız geliştirme: e-postayı worker'ın standart çıktısına yazar, kod dahil)
     * veya `disabled` (gönderilmez; iş başarısız sayılır). Üretimde varsayılan yoktur ve `console`
     * kabul edilmez.
     */
    KOMBIN_EMAIL_TRANSPORT: z.preprocess(
      emptyToUndefined,
      z
        .enum(['brevo', 'console', 'disabled'], {
          error: 'KOMBIN_EMAIL_TRANSPORT brevo, console veya disabled olmalı',
        })
        .optional(),
    ),
    /** Brevo API anahtarı (gizli; yalnız sunucudaki .env). */
    KOMBIN_BREVO_API_KEY: optionalString(),
    /** Gönderen adres; boşsa `bildirim@<KOMBIN_DOMAIN>` (mimari 4.5). */
    KOMBIN_EMAIL_FROM: optionalString().refine((v) => v === null || EMAIL_PATTERN.test(v), {
      message: 'KOMBIN_EMAIL_FROM geçerli bir e-posta adresi olmalı (veya boş)',
    }),
    KOMBIN_EMAIL_DAILY_LIMIT: intWithDefault(300, 1),
    KOMBIN_EMAIL_DAY_TZ: z
      .preprocess(emptyToUndefined, z.string().default('UTC'))
      .refine(isTimeZone, { message: 'KOMBIN_EMAIL_DAY_TZ bir IANA saat dilimi olmalı (ör. UTC)' }),
    KOMBIN_MEDIA_QUOTA_BYTES: intWithDefault(23_622_320_128, 1),
    /**
     * Medya klasörü (mimari 3.4, 6.2; K5): `uploads/`, `tmp/`, `items/`, `cutouts/` altında rastgele
     * adlı dosyalar. Mutlak yol; compose volume'ü `/data/media` (varsayılan).
     */
    KOMBIN_MEDIA_DIR: z
      .preprocess(emptyToUndefined, z.string().default('/data/media'))
      .refine((v) => path.isAbsolute(v), {
        message: 'KOMBIN_MEDIA_DIR mutlak bir klasör yolu olmalı (ör. /data/media)',
      }),
    KOMBIN_MIN_FREE_PERCENT: intWithDefault(10, 0, 100),
    KOMBIN_WEATHER_UPSTREAM_PER_SEC: intWithDefault(10, 1),
    KOMBIN_WEATHER_UPSTREAM_PER_MIN: intWithDefault(300, 1),
    /**
     * MET Norway `User-Agent`'ındaki iletişim (mimari 5.1; K6): uygulamanın genel adresi (`https://...`)
     * veya genel destek e-postası. Kişisel adres yazılmaz. Boşsa `https://<KOMBIN_DOMAIN>`.
     */
    KOMBIN_WEATHER_CONTACT: optionalString().refine(
      (v) =>
        v === null || (v.length <= 200 && (WEATHER_CONTACT_URL.test(v) || EMAIL_PATTERN.test(v))),
      {
        message:
          'KOMBIN_WEATHER_CONTACT https:// ile başlayan bir adres veya genel destek e-postası olmalı (veya boş)',
      },
    ),
    /** Sözleşme 1.3; K-4: açılışta semver olarak doğrulanır. */
    KOMBIN_MIN_APP_VERSION: z
      .preprocess(emptyToUndefined, z.string().default(DEFAULT_MIN_APP_VERSION))
      .refine((v) => APP_VERSION_PATTERN.test(v), {
        message:
          'KOMBIN_MIN_APP_VERSION MAJOR.MINOR.PATCH biçiminde olmalı (ör. 1.0.0; 0.0.0 = kapalı)',
      }),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.KOMBIN_EMAIL_TRANSPORT === 'brevo' && cfg.KOMBIN_BREVO_API_KEY === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['KOMBIN_BREVO_API_KEY'],
        message: 'KOMBIN_EMAIL_TRANSPORT=brevo iken KOMBIN_BREVO_API_KEY zorunlu',
      });
    }
    if (cfg.NODE_ENV !== 'production') return;
    if (cfg.KOMBIN_EMAIL_TRANSPORT === undefined || cfg.KOMBIN_EMAIL_TRANSPORT === 'console') {
      ctx.addIssue({
        code: 'custom',
        path: ['KOMBIN_EMAIL_TRANSPORT'],
        message:
          'KOMBIN_EMAIL_TRANSPORT üretimde açıkça verilmeli: brevo (ya da e-posta hazır değilse disabled); console kabul edilmez',
      });
    }
    if (cfg.KOMBIN_BREVO_API_KEY !== null && isPlaceholderSecret(cfg.KOMBIN_BREVO_API_KEY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['KOMBIN_BREVO_API_KEY'],
        message: 'KOMBIN_BREVO_API_KEY örnek/yer tutucu bir değer olamaz',
      });
    }
    if (cfg.TRUST_PROXY === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['TRUST_PROXY'],
        message:
          'TRUST_PROXY üretimde zorunlu: Caddy konteynerinin sabit IP adresi (KOMBIN_CADDY_IP)',
      });
    } else if (!cfg.TRUST_PROXY.every(isNarrowTrustProxyEntry)) {
      ctx.addIssue({
        code: 'custom',
        path: ['TRUST_PROXY'],
        message: `TRUST_PROXY üretimde yalnız Caddy'nin IP'si (ya da en geniş IPv4 /${TRUST_PROXY_MIN_PREFIX[4]}, IPv6 /${TRUST_PROXY_MIN_PREFIX[6]}) olabilir; loopback/linklocal/uniquelocal ve geniş aralıklar kabul edilmez`,
      });
    }
    const secrets = [
      'KOMBIN_IP_HMAC_KEY',
      'KOMBIN_CODE_HMAC_KEY',
      'KOMBIN_EMAIL_BLOCK_HMAC_KEY',
    ] as const;
    for (const name of secrets) {
      if (isPlaceholderSecret(cfg[name])) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: `${name} örnek/yer tutucu bir değer olamaz; rastgele bir anahtar üretin`,
        });
      }
    }
    if (
      cfg.KOMBIN_WEATHER_CONTACT !== null &&
      PLACEHOLDER_PATTERN.test(cfg.KOMBIN_WEATHER_CONTACT)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['KOMBIN_WEATHER_CONTACT'],
        message: 'KOMBIN_WEATHER_CONTACT örnek/yer tutucu bir değer olamaz (boş bırakılabilir)',
      });
    }
    if (cfg.KOMBIN_PANEL_KEY !== null && isPlaceholderSecret(cfg.KOMBIN_PANEL_KEY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['KOMBIN_PANEL_KEY'],
        message: 'KOMBIN_PANEL_KEY örnek/yer tutucu bir değer olamaz',
      });
    }
    if (new Set(secrets.map((name) => cfg[name])).size !== secrets.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['KOMBIN_IP_HMAC_KEY'],
        message: 'KOMBIN_*_HMAC_KEY anahtarları birbirinden farklı olmalı',
      });
    }
  });

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  databaseUrl: string;
  trustProxy: string[];
  domain: string;
  /** `https://<KOMBIN_DOMAIN>`: `GET /meta` adresleri (4.2). */
  publicBaseUrl: string;
  ipHmacKey: string;
  codeHmacKey: string;
  emailBlockHmacKey: string;
  /** `null`: panel ucu kayıtlı değil (4.3, K8). */
  panelKey: string | null;
  /** `null`: ayar eksik, sağlık ucu 503 (4.1). */
  supportEmail: string | null;
  emailTransport: 'brevo' | 'console' | 'disabled';
  /** Yalnız `emailTransport = brevo` iken dolu. */
  brevoApiKey: string | null;
  emailFrom: string;
  emailDailyLimit: number;
  emailDayTz: string;
  mediaQuotaBytes: number;
  /** Medya klasörünün mutlak yolu (K5). */
  mediaDir: string;
  minFreePercent: number;
  weatherUpstreamPerSec: number;
  weatherUpstreamPerMin: number;
  /** MET Norway isteklerinin `User-Agent`'ı: `Giydirio/1.0 <iletişim>` (K6). */
  weatherUserAgent: string;
  minAppVersion: string;
}

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Geçersiz ortam değişkenleri:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

/** Ortam değişkenlerini doğrular; hatada değişken adlarını ve kuralı söyleyen `ConfigError` atar. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = issue.path.map(String).join('.') || '(genel)';
      // zod'un kendi mesajı değeri içermez; yine de yalnız ad + kural yazılır.
      return `${name}: ${issue.message}`;
    });
    throw new ConfigError(problems);
  }
  const e = result.data;
  return {
    nodeEnv: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    databaseUrl: e.DATABASE_URL,
    trustProxy: e.TRUST_PROXY ?? ['loopback'],
    domain: e.KOMBIN_DOMAIN.toLowerCase(),
    publicBaseUrl: `https://${e.KOMBIN_DOMAIN.toLowerCase()}`,
    ipHmacKey: e.KOMBIN_IP_HMAC_KEY,
    codeHmacKey: e.KOMBIN_CODE_HMAC_KEY,
    emailBlockHmacKey: e.KOMBIN_EMAIL_BLOCK_HMAC_KEY,
    panelKey: e.KOMBIN_PANEL_KEY,
    supportEmail: e.KOMBIN_SUPPORT_EMAIL,
    emailTransport: e.KOMBIN_EMAIL_TRANSPORT ?? 'console',
    brevoApiKey: e.KOMBIN_BREVO_API_KEY,
    emailFrom:
      e.KOMBIN_EMAIL_FROM ?? `bildirim@${e.KOMBIN_DOMAIN.toLowerCase().replace(/:\d+$/, '')}`,
    emailDailyLimit: e.KOMBIN_EMAIL_DAILY_LIMIT,
    emailDayTz: e.KOMBIN_EMAIL_DAY_TZ,
    mediaQuotaBytes: e.KOMBIN_MEDIA_QUOTA_BYTES,
    mediaDir: e.KOMBIN_MEDIA_DIR,
    minFreePercent: e.KOMBIN_MIN_FREE_PERCENT,
    weatherUpstreamPerSec: e.KOMBIN_WEATHER_UPSTREAM_PER_SEC,
    weatherUpstreamPerMin: e.KOMBIN_WEATHER_UPSTREAM_PER_MIN,
    weatherUserAgent: `${WEATHER_USER_AGENT_PRODUCT} ${
      e.KOMBIN_WEATHER_CONTACT ?? `https://${e.KOMBIN_DOMAIN.toLowerCase()}`
    }`,
    minAppVersion: e.KOMBIN_MIN_APP_VERSION,
  };
}

/** Giriş noktaları için: hatalı yapılandırmada mesajı yazıp çıkış kodu 1 ile süreci bitirir. */
export function loadConfigOrExit(processName: string): Config {
  try {
    return loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[kombin-${processName}] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}
