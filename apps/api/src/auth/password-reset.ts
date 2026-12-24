// 5.6 sıfırlama isteği (nötr `202`) ve 5.7 onay; web 18.2 aynı servisleri kullanır.
import type { AppContext } from '../context.ts';
import { ApiError } from '../errors.ts';
import { JOBS } from '../jobs/queues.ts';
import { withTx } from '../lib/tx.ts';
import { RULES } from '../rate-limit/rules.ts';
import { convertCodesToDecoy, requestCode, verifyCode, type ChallengeResult } from './codes.ts';
import { pairKey } from './keys.ts';
import { notifyCodeLockout, withCodeAttempt } from './verify.ts';

/**
 * 5.6: hesap varsa (doğrulanmamış ve askıdaki dahil) kod üretilir; yoksa tuzak. Hedef e-posta + IP
 * saatte 3 ve IP saatte 10 sınırları nötrdür (sınır kaynaklı tuzak).
 */
export async function requestPasswordReset(
  ctx: AppContext,
  input: { email: string; ip: string },
): Promise<ChallengeResult> {
  const deps = { config: ctx.config, limiter: ctx.limiter };
  const outcome = await withTx(ctx.prisma, async (tx) => {
    const now = ctx.clock.now();
    const [user] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM users WHERE email = ${input.email} FOR UPDATE`;
    return requestCode(tx, deps, {
      purpose: 'PASSWORD_RESET',
      email: input.email,
      ip: input.ip,
      now,
      eligibleUserId: user?.id ?? null,
      extraRules: [
        { rule: RULES.resetEmailIpHour, key: pairKey(input.email, input.ip) },
        { rule: RULES.resetIpHour, key: input.ip },
      ],
    });
  });
  if (outcome.code !== null) {
    ctx.jobs.enqueue(JOBS.emailCode, {
      to: input.email,
      code: outcome.code,
      purpose: 'PASSWORD_RESET',
      registration: false,
    });
  }
  const { challengeId, resendAvailableAt, codeTtlSeconds } = outcome;
  return { challengeId, resendAvailableAt, codeTtlSeconds };
}

/**
 * 5.7: biçim çağıranda doğrulanmıştır (kısa şifre kodun deneme hakkını harcamaz). Başarıda şifre
 * değişir, bütün oturumlar silinir, öbür kodlar tuzağa çevrilir; doğrulanmamış hesap devralınır
 * (e-posta doğrulanır, ad kalıcı olur, kaydı yapanın yasal kabulleri silinir).
 */
export async function confirmPasswordReset(
  ctx: AppContext,
  input: { challengeId: string; code: string; newPassword: string; ip: string },
): Promise<void> {
  const deps = { config: ctx.config, limiter: ctx.limiter };

  const result = await withCodeAttempt(ctx, input.ip, async () =>
    withTx(ctx.prisma, async (tx) => {
      const now = ctx.clock.now();
      const outcome = await verifyCode(tx, deps, {
        challengeId: input.challengeId,
        code: input.code,
        purpose: 'PASSWORD_RESET',
        ip: input.ip,
        now,
      });
      if (!outcome.ok) {
        const lockoutEmail = outcome.lockoutUserId
          ? ((
              await tx.user.findUnique({
                where: { id: outcome.lockoutUserId },
                select: { email: true },
              })
            )?.email ?? null)
          : null;
        return {
          ok: false as const,
          error: outcome.error,
          lockoutEmail,
          wrongAttempt: outcome.wrongAttempt,
        };
      }
      // `users` satırı doğrulamanın (b) adımında kilitlendi.
      const before = await tx.user.findUniqueOrThrow({
        where: { id: outcome.userId },
        select: { emailVerifiedAt: true, usernameKey: true },
      });
      const takeover = before.emailVerifiedAt === null;
      // Ö-2 (rev. 1.9.2): yeni şifrenin argon2 özeti yalnız kod doğrulandıktan SONRA hesaplanır. Önce
      // her istekte (bilinmeyen, süresi dolmuş, tüketilmiş challenge dahil) hesaplanıyordu: IP başına
      // dakikada 60 argon2 (CPU yükü yolu). Bedel: başarıda `users` kilidi argon2 süresince (~50 ms)
      // tutulur; bu yalnız kodu bilen e-posta sahibinin tek isteğidir.
      const passwordHash = await ctx.passwords.hash(input.newPassword);
      await tx.user.update({
        where: { id: outcome.userId },
        data: {
          passwordHash,
          updatedAt: now,
          ...(takeover ? { emailVerifiedAt: now } : {}),
        },
      });
      await convertCodesToDecoy(tx, [outcome.userId], outcome.challengeId);
      if (takeover) {
        await tx.$executeRaw`
        UPDATE usernames SET reserved_until = NULL, reserved_by_key_hash = NULL
         WHERE username_key = ${before.usernameKey}`;
        await tx.legalAcceptance.deleteMany({ where: { userId: outcome.userId } });
      }
      await tx.session.deleteMany({ where: { userId: outcome.userId } });
      return { ok: true as const, wrongAttempt: false };
    }),
  );

  if (!result.ok) {
    await notifyCodeLockout(ctx, result.lockoutEmail);
    throw new ApiError(result.error);
  }
}
