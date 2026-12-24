// Bölüm 5: oturumsuz hesap akışları (5.1-5.7; K8: 5.8 şifreyle silme).
import {
  HEADERS,
  accountDeletionRequestSchema,
  passwordResetConfirmRequestSchema,
  passwordResetRequestSchema,
  resendVerificationRequestSchema,
  verifyEmailRequestSchema,
  type ChallengeResponse,
  type SessionResponse,
} from '@kombin/contract';
import type { FastifyInstance } from 'fastify';
import { deleteAccountWithCredentials } from '../account/deletion.ts';
import type { ChallengeResult } from '../auth/codes.ts';
import { login } from '../auth/login.ts';
import { confirmPasswordReset, requestPasswordReset } from '../auth/password-reset.ts';
import { parseInstallId, register } from '../auth/register.ts';
import { bearerToken, deleteSessionByToken } from '../auth/session.ts';
import { resendVerification, verifyEmail } from '../auth/verify.ts';
import type { AppContext } from '../context.ts';
import { parseOrThrow, validationError } from '../errors.ts';

export function challengeBody(result: ChallengeResult): ChallengeResponse {
  return {
    challengeId: result.challengeId,
    resendAvailableAt: result.resendAvailableAt.toISOString(),
    codeTtlSeconds: result.codeTtlSeconds,
  };
}

export async function authRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post('/auth/register', { config: { auth: 'none' } }, async (request, reply) => {
    const key = request.headers[HEADERS.idempotencyKey];
    const result = await register(ctx, {
      body: request.body,
      ip: request.ip,
      installId: parseInstallId(request.headers[HEADERS.installId]),
      idempotencyKey: Array.isArray(key) ? key.join(',') : key,
    });
    return reply.code(202).send(challengeBody(result));
  });

  app.post('/auth/verify-email', { config: { auth: 'none' } }, async (request) => {
    const body = parseOrThrow(verifyEmailRequestSchema, request.body);
    const result = await verifyEmail(ctx, { ...body, ip: request.ip });
    return {
      token: result.token,
      expiresAt: result.expiresAt.toISOString(),
      me: result.me,
    } satisfies SessionResponse;
  });

  app.post('/auth/verify-email/resend', { config: { auth: 'none' } }, async (request, reply) => {
    const body = parseOrThrow(resendVerificationRequestSchema, request.body);
    const result = await resendVerification(ctx, { ...body, ip: request.ip });
    return reply.code(202).send(challengeBody(result));
  });

  app.post('/auth/login', { config: { auth: 'none' } }, async (request) => {
    const result = await login(ctx, { body: request.body, ip: request.ip });
    return {
      token: result.token,
      expiresAt: result.expiresAt.toISOString(),
      me: result.me,
    } satisfies SessionResponse;
  });

  // 5.5: jeton geçersizse de 204 (geçersiz jetonlu istek IP sınırına sayılır, kancada).
  app.post('/auth/logout', { config: { auth: 'sessionOptional' } }, async (request, reply) => {
    if (request.body !== undefined) throw validationError([]); // "Gövde yok" (1.5)
    const token = bearerToken(request.headers[HEADERS.authorization]);
    if (request.auth && token) await deleteSessionByToken(ctx.prisma, token);
    return reply.code(204).send();
  });

  app.post('/auth/password-reset/request', { config: { auth: 'none' } }, async (request, reply) => {
    const body = parseOrThrow(passwordResetRequestSchema, request.body);
    const result = await requestPasswordReset(ctx, { email: body.email, ip: request.ip });
    return reply.code(202).send(challengeBody(result));
  });

  app.post('/auth/password-reset/confirm', { config: { auth: 'none' } }, async (request, reply) => {
    // Önce biçim (yeni şifre kuralı dahil); kısa şifre kodun deneme hakkını harcamaz (5.7).
    const body = parseOrThrow(passwordResetConfirmRequestSchema, request.body);
    await confirmPasswordReset(ctx, { ...body, ip: request.ip });
    return reply.code(204).send();
  });

  // 5.8: şifreyle hesap silme (askı ekranı). Önce biçim (`confirm: true` dahil): biçim hatasında
  // şifre denetlenmez, kilit sayacına deneme yazılmaz (rev. 1.6.7.3).
  app.post('/auth/account-deletion', { config: { auth: 'none' } }, async (request, reply) => {
    const body = parseOrThrow(accountDeletionRequestSchema, request.body);
    await deleteAccountWithCredentials(ctx, {
      identifier: body.identifier,
      password: body.password,
      ip: request.ip,
    });
    return reply.code(204).send();
  });
}
