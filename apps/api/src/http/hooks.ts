// Bütün uçlara uygulanan HTTP kuralları: sürüm kontrolü (1.3, mimari 8.7), oturumsuz uçlarda IP
// sınırı (1.9), yanıt başlıkları (1.6, 1.12) ve log satırı (1.12). Hata önceliği 1.7:
// `426` → oturumsuz uçlarda `429` (IP) → ... → `400`/`413`/`415`. Bu kancalar `onRequest`'te, gövde
// okunmadan çalışır; gövde hataları sonra gelir.
import { API_PREFIX, HEADERS, requiresAppUpdate } from '@kombin/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.ts';
import { authenticate, bearerToken, type AuthSession } from '../auth/session.ts';
import { ApiError, rateLimitedError } from '../errors.ts';
import { RULES, type RateLimitRule } from '../rate-limit/rules.ts';

/**
 * Uç yetki türü (1.2): `none` oturumsuz (jeton yok sayılır), `session` oturum ister (`401`),
 * `sessionOptional` jeton geçersizse de uca girer (yalnız çıkış, 5.5), `panel` panel anahtarı (K8).
 */
export type RouteAuth = 'none' | 'session' | 'sessionOptional' | 'panel';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Zorunlu: `/api` altındaki her uç yetki türünü açıkça bildirir (unutulursa açılış hata verir). */
    auth?: RouteAuth;
    /** Oturumsuz uçta genel IP sınırına (`unauth_ip_min`) ek kurallar. */
    ipRateLimits?: readonly RateLimitRule[];
    /** `true`: kanca IP sınırı uygulamaz, uç kendisi karar verir (sağlık ucu, 4.1). */
    skipIpRateLimit?: boolean;
    /**
     * `true`: oturumlu uç genel 600/dk yerine ayrı medya okuma sayacına (1.500/dk, API belleği)
     * sayılır (9.1, 1.9).
     */
    mediaReadLimit?: boolean;
  }
  interface FastifyRequest {
    /** Oturumlu uçlarda doğrulanmış oturum; oturumsuz uçlarda ve geçersiz jetonda `null`. */
    auth: AuthSession | null;
  }
}

/**
 * `X-App-Version` denetiminden muaf uçlar (1.3): eski uygulamada da çalışmalı (hesap silme mağaza
 * şartı). Sağlık ucu `/api/v1` dışında olduğu için zaten denetlenmez. Liste kodda tek yerdedir.
 * `auth: 'panel'` uçları (4.3) bu listeye bakılmadan muaftır.
 */
export const APP_VERSION_EXEMPT_ROUTES: ReadonlySet<string> = new Set([
  `GET ${API_PREFIX}/meta`,
  `POST ${API_PREFIX}/auth/logout`,
  `POST ${API_PREFIX}/auth/account-deletion`,
  `POST ${API_PREFIX}/me/account-deletion`,
  `POST ${API_PREFIX}/client-errors`,
]);

/**
 * "Yasal kabul bekliyor" durumunda da kullanılabilen uçlar (1.4). Liste kodda tek yerdedir; yeni uçlar
 * varsayılan olarak kurala tabidir. `GET /meta` ve `POST /client-errors` oturumsuz olduğu için zaten
 * denetlenmez.
 */
export const LEGAL_EXEMPT_ROUTES: ReadonlySet<string> = new Set([
  `GET ${API_PREFIX}/me`,
  `POST ${API_PREFIX}/me/legal-acceptances`,
  `POST ${API_PREFIX}/auth/logout`,
  `POST ${API_PREFIX}/me/account-deletion`,
  `GET ${API_PREFIX}/meta`,
  `POST ${API_PREFIX}/client-errors`,
]);

/** Oturumlu uçların istek başı kuralları (1.7 sırası: IP `429` → `401` → kullanıcı `429` → `403`). */
async function authenticateRequest(
  ctx: AppContext,
  request: FastifyRequest,
  route: string,
  mode: 'session' | 'sessionOptional',
  mediaRead: boolean,
): Promise<void> {
  const token = bearerToken(request.headers[HEADERS.authorization]);
  const session = token ? await authenticate(ctx.prisma, token, ctx.clock.now()) : null;
  if (!session) {
    // Geçersiz jetonlu istek oturumsuz sayılır ve IP sınırına girer (1.2, 1.9).
    await ctx.limiter.consume(RULES.unauthIpMin, request.ip);
    if (mode === 'session') throw new ApiError('UNAUTHORIZED');
    request.auth = null;
    return;
  }
  if (mediaRead) {
    const reads = await ctx.mediaReads.hit(RULES.mediaReadsMin, session.userId);
    if (!reads.allowed) {
      await ctx.limiter.recordRejection(RULES.mediaReadsMin.name);
      throw rateLimitedError(reads.retryAfterSeconds);
    }
  } else {
    await ctx.limiter.consume(RULES.userGeneralMin, session.userId);
  }
  if (session.legalPending && !LEGAL_EXEMPT_ROUTES.has(`${request.method} ${route}`)) {
    throw new ApiError('LEGAL_ACCEPTANCE_REQUIRED');
  }
  request.auth = session;
}

export function registerHttpHooks(app: FastifyInstance, ctx: AppContext): void {
  app.decorateRequest('auth', null);
  // Her uç yetki türünü bildirmeli: yeni uç sessizce oturumsuz kalmasın.
  app.addHook('onRoute', (route) => {
    if (route.url.startsWith('/api') && route.config?.auth === undefined) {
      throw new Error(
        `Uç yetki türü bildirmiyor (config.auth): ${String(route.method)} ${route.url}`,
      );
    }
  });

  app.addHook('onRequest', async (request) => {
    const route = request.routeOptions.url;
    if (route === undefined) return; // eşleşmeyen yol: 404

    // 1) Sürüm kontrolü. Başlık yoksa veya biçimi bozuksa denetim yapılmaz. Panel uçları (`auth:
    // 'panel'`) uygulama istemcisi değildir ve anahtar yanlışsa "uç yokmuş gibi" `404` dönmelidir;
    // `426` ucun varlığını sızdırırdı (K8 inceleme K-1).
    const config = request.routeOptions.config;
    if (
      route.startsWith(`${API_PREFIX}/`) &&
      config.auth !== 'panel' &&
      !APP_VERSION_EXEMPT_ROUTES.has(`${request.method} ${route}`)
    ) {
      const version = request.headers[HEADERS.appVersion];
      if (typeof version === 'string' && requiresAppUpdate(version, ctx.config.minAppVersion)) {
        throw new ApiError('APP_UPDATE_REQUIRED');
      }
    }

    // 2) Oturumsuz uçlarda IP sınırı; oturumlu uçlar yalnız kullanıcıyla sayılır (1.9). Panel uçları
    // kendi sayacını uçta tutar (yanlış anahtara `429` değil `404`).
    if (config.auth === 'none' && !config.skipIpRateLimit) {
      await ctx.limiter.consume(RULES.unauthIpMin, request.ip);
      for (const rule of config.ipRateLimits ?? []) {
        await ctx.limiter.consume(rule, request.ip);
      }
    }

    // 3) Oturum (401), kullanıcı genel sayacı (429) ve yasal kabul (403).
    if (config.auth === 'session' || config.auth === 'sessionOptional') {
      await authenticateRequest(ctx, request, route, config.auth, config.mediaReadLimit === true);
    }
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    // 1.6: JSON yanıtları önbelleğe alınmaz (medya uçları kendi başlığını koyar, K5).
    if (!reply.hasHeader('cache-control')) void reply.header('cache-control', 'no-store');
    void reply.header('x-content-type-options', 'nosniff');
    // 1.2: API hiçbir yanıtta çerez göndermez.
    reply.removeHeader('set-cookie');
    return payload;
  });

  // 1.12: log satırında yalnız yöntem, yol şablonu (kimliksiz), durum kodu ve süre. IP, gövde,
  // sorgu dizesi ve başlıklar yazılmaz.
  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        method: request.method,
        route: request.routeOptions.url ?? '(eşleşmeyen yol)',
        statusCode: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
      },
      'istek',
    );
  });
}
