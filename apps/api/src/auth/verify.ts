// 5.2 e-posta doğrulama ve 5.3 kodu yeniden gönderme. Kod doğrulamanın ortak parçaları (hız sınırı
// ön denetimi, kilit bilgisi e-postası) 5.7 ve web 18.2 ile paylaşılır.
import type { Me } from '@kombin/contract';
import type { AppContext } from '../context.ts';
import type { Tx } from '../db.ts';
import { ApiError, rateLimitedError } from '../errors.ts';
import { JOBS } from '../jobs/queues.ts';
import { withTx } from '../lib/tx.ts';
import { RULES } from '../rate-limit/rules.ts';
import {
  convertCodesToDecoy,
  prepareVerifyPasswordProof,
  requestCode,
  verifyCode,
  type ChallengeResult,
  type VerifyOutcome,
} from './codes.ts';
import { EQUAL_WORK_PAD } from './keys.ts';
import { buildMe } from './me.ts';
import { createSession } from './session.ts';

/**
 * IP saatte 20 yanlış kod (1.9). Yer kod denetiminden ÖNCE tek koşullu ifadeyle ayrılır (K4 inceleme
 * Ö-1: "oku → denetle → say" eşzamanlı tahminlerde sınırı aşıyordu); sınır doluysa denetime geçilmeden
 * `429`. `run` deneme yanlış kod sayılmazsa (`wrongAttempt: false`, başarı dahil) veya hata atarsa yer
 * geri verilir; böylece sayaç yalnız yanlış kodları sayar.
 */
export async function withCodeAttempt<T extends { wrongAttempt: boolean }>(
  ctx: AppContext,
  ip: string,
  run: () => Promise<T>,
): Promise<T> {
  const slot = await ctx.limiter.reserve(RULES.codeWrongIpHour, ip);
  if (!slot.allowed) {
    await ctx.limiter.recordRejection(RULES.codeWrongIpHour.name);
    throw rateLimitedError(slot.retryAfterSeconds);
  }
  let result: T;
  try {
    result = await run();
  } catch (err) {
    await slot.release();
    throw err;
  }
  if (!result.wrongAttempt) await slot.release();
  return result;
}

/** 24 sa beklemeyi başlatan denemenin challenge'ı ve hesabının adresi (tuzakta `null`). */
export interface LockoutTarget {
  challengeId: string;
  email: string | null;
}

/** Bekleme başladıysa hesabın adresini okur; tuzakta aynı sorgu boş döner (eşit iş, 1.11). */
export async function readLockoutTarget(
  tx: Tx,
  outcome: Extract<VerifyOutcome, { ok: false }>,
  challengeId: string,
): Promise<LockoutTarget | null> {
  if (outcome.lockout === null) return null;
  const [user] = await tx.$queryRaw<{ email: string }[]>`
    SELECT email FROM users WHERE id = ${outcome.lockout.userId}::uuid`;
  return { challengeId, email: user?.email ?? null };
}

/**
 * Kod kilidiyle IP 24 sa beklemeye girdiyse hesabın sahibine bilgi e-postası (günde 1). Tuzakta e-posta
 * gitmez ama aynı sayaç yazısı dolgu anahtarına yapılır: fazladan commit adresin hesabı olduğunu
 * süreden sızdırırdı (1.11, A16).
 */
export async function notifyCodeLockout(
  ctx: AppContext,
  target: LockoutTarget | null,
): Promise<void> {
  if (target === null) return;
  const { challengeId, email } = target;
  // Transaction dışında.
  const notice = await ctx.limiter.hit(
    RULES.codeLockNoticeDay,
    email ?? `${EQUAL_WORK_PAD}${challengeId}`,
  );
  if (email === null || !notice.allowed) return;
  ctx.jobs.enqueue(JOBS.emailAccount, { to: email, kind: 'CODE_LOCKOUT', registration: false });
}

export async function verifyEmail(
  ctx: AppContext,
  input: { challengeId: string; code: string; password: string; ip: string },
): Promise<{ token: string; expiresAt: Date; me: Me }> {
  const deps = { config: ctx.config, limiter: ctx.limiter };

  const result = await withCodeAttempt(ctx, input.ip, async () => {
    // Ö-3 (rev. 1.9.2): hesabın şifresi de istenir; argon2 transaction dışında (kilit tutmadan).
    const passwordProof = await prepareVerifyPasswordProof(
      ctx.prisma,
      { ...deps, passwords: ctx.passwords },
      {
        challengeId: input.challengeId,
        password: input.password,
        ip: input.ip,
        now: ctx.clock.now(),
      },
    );
    return withTx(ctx.prisma, async (tx) => {
      const now = ctx.clock.now();
      const outcome = await verifyCode(tx, deps, {
        challengeId: input.challengeId,
        code: input.code,
        ip: input.ip,
        purpose: 'EMAIL_VERIFY',
        now,
        passwordProof,
      });
      if (!outcome.ok) {
        return {
          ok: false as const,
          error: outcome.error,
          lockout: await readLockoutTarget(tx, outcome, input.challengeId),
          wrongAttempt: outcome.wrongAttempt,
        };
      }
      // Kilit sırası: users (doğrulamanın (b) adımında alındı) → verification_codes → usernames.
      const user = await tx.user.update({
        where: { id: outcome.userId },
        data: { emailVerifiedAt: now, updatedAt: now },
        select: { id: true, role: true, usernameKey: true, emailVerifiedAt: true },
      });
      // K4 küçüğü K-1 (rev. 1.9.3): 5.7 gibi, hesabın diğer kodları (bekleyen sıfırlama kodu dahil)
      // tuzağa çevrilir; doğrulanan kod tüketilmiş kalır.
      await convertCodesToDecoy(tx, [outcome.userId], outcome.challengeId);
      await tx.$executeRaw`
      UPDATE usernames SET reserved_until = NULL, reserved_by_key_hash = NULL
       WHERE username_key = ${user.usernameKey}`;
      const session = await createSession(tx, user.id, user.role, now);
      const me = await buildMe(tx, user.id);
      return { ok: true as const, session, me, wrongAttempt: false };
    });
  });

  if (!result.ok) {
    await notifyCodeLockout(ctx, result.lockout);
    throw new ApiError(result.error);
  }
  if (!result.me) throw new ApiError('INTERNAL_ERROR');
  return { token: result.session.token, expiresAt: result.session.expiresAt, me: result.me };
}

export async function resendVerification(
  ctx: AppContext,
  input: { email: string; previousChallengeId?: string | undefined; ip: string },
): Promise<ChallengeResult> {
  const deps = { config: ctx.config, limiter: ctx.limiter };
  const outcome = await withTx(ctx.prisma, async (tx) => {
    const now = ctx.clock.now();
    // Kod kolu: hesap varsa önce `users` FOR UPDATE, sonra yuva satırı (1.10).
    const [user] = await tx.$queryRaw<{ id: string; verified: boolean }[]>`
      SELECT id, email_verified_at IS NOT NULL AS verified FROM users
       WHERE email = ${input.email} FOR UPDATE`;
    return requestCode(tx, deps, {
      purpose: 'EMAIL_VERIFY',
      email: input.email,
      ip: input.ip,
      now,
      eligibleUserId: user && !user.verified ? user.id : null,
      ...(input.previousChallengeId ? { previousChallengeId: input.previousChallengeId } : {}),
    });
  });
  if (outcome.issued !== null) {
    ctx.jobs.enqueue(JOBS.emailCode, {
      to: input.email,
      ...outcome.issued,
      purpose: 'EMAIL_VERIFY',
      registration: true,
    });
  }
  const { challengeId, resendAvailableAt, codeTtlSeconds } = outcome;
  return { challengeId, resendAvailableAt, codeTtlSeconds };
}
