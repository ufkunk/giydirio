// 17.1 `POST /api/v1/client-errors` (oturumsuz; mimari 8.4). Gövde en çok 8 KB (`413`), IP başına
// saatte 20 (`429`), sürüm kontrolünden muaf. `Authorization` ve `X-Install-Id` OKUNMAZ; kayıtta
// kullanıcı, kurulum ve IP yoktur. Her kabul edilen istekte `204` (kayıt yazılmasa da).
import { BODY_LIMITS, clientErrorRequestSchema } from '@kombin/contract';
import type { FastifyInstance } from 'fastify';
import { maskClientError, recordClientError } from '../client-errors/store.ts';
import type { AppContext } from '../context.ts';
import { parseOrThrow } from '../errors.ts';
import { RULES } from '../rate-limit/rules.ts';

export async function clientErrorRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post(
    '/client-errors',
    {
      bodyLimit: BODY_LIMITS.clientErrorBytes,
      config: { auth: 'none', ipRateLimits: [RULES.clientErrorsIpHour] },
    },
    async (request, reply) => {
      const body = parseOrThrow(clientErrorRequestSchema, request.body);
      await recordClientError(ctx.prisma, maskClientError(body), ctx.clock.now());
      return reply.code(204).send();
    },
  );
}
