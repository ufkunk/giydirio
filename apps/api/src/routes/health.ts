// 4.1 `GET /api/health` (sürümsüz, oturumsuz). Docker sağlık denetimi ve yayın betiği kullanır.
// `200 {"status":"ok"}`: veritabanı çalışıyor, ICU Türkçe harmanlaması var (mimari 3.2, A-8) ve zorunlu
// ayarlar dolu (`KOMBIN_SUPPORT_EMAIL`, mimari 4.6). Değilse `503 {"status":"unavailable"}`; hangi
// denetimin düştüğü yalnız sunucu logundadır.
import type { HealthResponse } from '@kombin/contract';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { AppContext } from '../context.ts';
import { ApiError } from '../errors.ts';
import { RULES } from '../rate-limit/rules.ts';

/** Sağlık sorgusunun üst süresi: veritabanı yanıt vermezse istek asılı kalmasın. */
export const HEALTH_DB_TIMEOUT_MS = 3000;

export const ICU_COLLATION = 'tr-TR-x-icu';

export type HealthProblem = 'database' | 'icu_collation' | 'support_email';

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('zaman aşımı')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function healthProblems(ctx: AppContext): Promise<HealthProblem[]> {
  const problems: HealthProblem[] = [];
  if (ctx.config.supportEmail === null) problems.push('support_email');
  try {
    const rows = await withTimeout(
      ctx.prisma.$queryRaw<{ icu: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_collation WHERE collname = ${ICU_COLLATION}) AS icu`,
      HEALTH_DB_TIMEOUT_MS,
    );
    if (rows[0]?.icu !== true) problems.push('icu_collation');
  } catch {
    problems.push('database');
  }
  return problems;
}

export async function healthRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  // Yalnız durum değişince loglanır (Docker her 10 sn'de sorar).
  let lastProblems = '';
  const logChange = (log: FastifyBaseLogger, problems: HealthProblem[]) => {
    const key = problems.join(',');
    if (key === lastProblems) return;
    lastProblems = key;
    if (problems.length === 0) log.info('Sağlık denetimi geçti');
    else log.warn({ problems }, 'Sağlık denetimi başarısız');
  };

  app.get(
    '/health',
    { config: { auth: 'none', skipIpRateLimit: true } },
    async (request, reply): Promise<HealthResponse> => {
      // İç ağdan (Docker, yayın betiği) gelen istek sınırsız; Caddy üzerinden gelen istek oturumsuz
      // genel IP sınırına girer. Sayaç veritabanına yazılamıyorsa sağlık sonucu yine döner (503).
      if (ctx.isFromTrustedProxy(request.socket.remoteAddress)) {
        try {
          await ctx.limiter.consume(RULES.unauthIpMin, request.ip);
        } catch (err) {
          if (err instanceof ApiError) throw err;
        }
      }
      const problems = await healthProblems(ctx);
      logChange(request.log, problems);
      if (problems.length > 0) {
        void reply.code(503);
        return { status: 'unavailable' };
      }
      return { status: 'ok' };
    },
  );
}
