// 5.4 `POST /api/v1/auth/login`. Sıra: IP saatte 30 hatalı engeli → biçim → tanımlayıcı + IP kilidi
// (hesaba bakılmadan) → hesap → şifre (olmayan hesapta sahte özet) → başarısızlık (yanlış şifre VEYA
// doğrulanmamış hesap; 1.11 K-2) → askı → oturum. 5.8 ve web 18.3 (K8) aynı sayaçları kullanır.
import { loginRequestSchema, type Me, type Role } from '@kombin/contract';
import type { AppContext } from '../context.ts';
import { Prisma } from '../db.ts';
import { ApiError, parseOrThrow, rateLimitedError } from '../errors.ts';
import { JOBS } from '../jobs/queues.ts';
import { withTx } from '../lib/tx.ts';
import { LOCK_RULES, RULES } from '../rate-limit/rules.ts';
import { EQUAL_WORK_PAD, pairKey } from './keys.ts';
import {
  activeBlockSeconds,
  clearCounter,
  reserveLockAttempt,
  type LockReservation,
} from './locks.ts';
import { buildMe } from './me.ts';
import { createSession } from './session.ts';

interface CredentialRow {
  id: string;
  email: string;
  role: Role;
  password_hash: string;
  verified: boolean;
  suspended: boolean;
}

/** Kilit anahtarındaki tanımlayıcı: normalleştirilmiş, küçük harf (1.11). */
export function normalizeIdentifier(identifier: string): string {
  return identifier.normalize('NFC').trim().toLowerCase();
}

export interface CredentialUser {
  id: string;
  email: string;
  role: Role;
  verified: boolean;
  suspended: boolean;
}

/** IP saatte 30 hatalı engeli (gövdeden önce; 1.7 sırası). */
export async function assertLoginIpAllowed(ctx: AppContext, ip: string): Promise<void> {
  const seconds = await activeBlockSeconds(
    ctx.prisma,
    ctx.limiter,
    LOCK_RULES.loginFailIp,
    ip,
    ctx.clock.now(),
  );
  if (seconds !== null) {
    await ctx.limiter.recordRejection(LOCK_RULES.loginFailIp.name);
    throw rateLimitedError(seconds);
  }
}

/**
 * Kimlik bilgisi denetimi (5.4, 5.8, 18.3 ortak). Başarısızlıkta sayaçları yazar ve
 * `401 INVALID_CREDENTIALS` atar; kilitliyse `429 LOGIN_LOCKED`. Başarıda doğrulanmış hesabı döner
 * (askı kararı çağıranındır).
 */
export async function checkCredentials(
  ctx: AppContext,
  input: { identifier: string; password: string; ip: string },
): Promise<CredentialUser> {
  const identifier = normalizeIdentifier(input.identifier);
  const lockKey = pairKey(identifier, input.ip);
  const now = ctx.clock.now();
  const locked = await activeBlockSeconds(
    ctx.prisma,
    ctx.limiter,
    LOCK_RULES.loginFailIdentifierIp,
    lockKey,
    now,
  );
  if (locked !== null) {
    await ctx.limiter.recordRejection(LOCK_RULES.loginFailIdentifierIp.name);
    throw rateLimitedError(locked, 'LOGIN_LOCKED');
  }

  // Ö-1 (rev. 1.9.2): iki kilit sayacına şifre denetiminden ÖNCE koşullu yer ayrılır. Eşiğe varan
  // ayırma engeli hemen yazar; eşzamanlı istekler engeli görür, argon2'ye ulaşamaz. Sıra 5.4 ile aynı:
  // önce tanımlayıcı + IP (`LOGIN_LOCKED`), sonra IP saatte 30 (`RATE_LIMITED`).
  const idSlot = await reserveLockAttempt(
    ctx.prisma,
    ctx.limiter,
    LOCK_RULES.loginFailIdentifierIp,
    lockKey,
    now,
  );
  if (!idSlot.allowed) {
    await ctx.limiter.recordRejection(LOCK_RULES.loginFailIdentifierIp.name);
    throw rateLimitedError(idSlot.retryAfterSeconds, 'LOGIN_LOCKED');
  }
  let ipSlot: LockReservation;
  try {
    ipSlot = await reserveLockAttempt(
      ctx.prisma,
      ctx.limiter,
      LOCK_RULES.loginFailIp,
      input.ip,
      now,
    );
  } catch (err) {
    await idSlot.release();
    throw err;
  }
  if (!ipSlot.allowed) {
    await idSlot.release();
    await ctx.limiter.recordRejection(LOCK_RULES.loginFailIp.name);
    throw rateLimitedError(ipSlot.retryAfterSeconds);
  }

  let user: CredentialRow | undefined;
  let passwordOk: boolean;
  try {
    [user] = await ctx.prisma.$queryRaw<CredentialRow[]>`
      SELECT id, email, role::text AS role, password_hash,
             email_verified_at IS NOT NULL AS verified, suspended_at IS NOT NULL AS suspended
        FROM users
       WHERE ${
         identifier.includes('@')
           ? Prisma.sql`email = ${identifier}`
           : Prisma.sql`username_key = ${identifier}`
       }`;
    passwordOk = await ctx.passwords.verify(user?.password_hash ?? null, input.password);
  } catch (err) {
    // Beklenmeyen hata hatalı deneme değildir: yerler geri verilir.
    await idSlot.release();
    await ipSlot.release();
    throw err;
  }

  if (!user || !passwordOk || !user.verified) {
    // Doğrulanmamış hesaba doğru şifre de hatalı sayılır (1.11 K-2): yer geri verilmez.
    await idSlot.confirmFailure();
    await ipSlot.confirmFailure();
    // Eşit iş (1.11, A16): hesap yoksa (veya bilgi e-postası gitmeyecekse) aynı sayaç yazısı dolgu
    // anahtarına yapılır; eksik commit hesabın varlığını süreden sızdırırdı. Bu satırlar gerçek hesap
    // değildir.
    const pad = `${EQUAL_WORK_PAD}${identifier}`;
    const total = await ctx.limiter.hit(RULES.loginFailAccount, user?.id ?? pad);
    // 50 hatalı/saat: kilit yok, doğrulanmış hesabın sahibine bilgi (günde 1).
    if (total.count === RULES.loginFailAccount.limit) {
      const ownerId = user?.verified ? user.id : null;
      const alert = await ctx.limiter.hit(RULES.loginAlertAccountDay, ownerId ?? pad);
      if (ownerId !== null && alert.allowed) {
        ctx.jobs.enqueue(JOBS.emailAlert, { userId: ownerId, kind: 'LOGIN_FAILURES' });
      }
    }
    throw new ApiError('INVALID_CREDENTIALS');
  }
  await idSlot.release();
  await ipSlot.release();
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    verified: user.verified,
    suspended: user.suspended,
  };
}

export async function login(
  ctx: AppContext,
  input: { body: unknown; ip: string },
): Promise<{ token: string; expiresAt: Date; me: Me }> {
  await assertLoginIpAllowed(ctx, input.ip);
  const body = parseOrThrow(loginRequestSchema, input.body);
  const user = await checkCredentials(ctx, { ...body, ip: input.ip });
  if (user.suspended) {
    throw new ApiError('ACCOUNT_SUSPENDED', { supportEmail: ctx.config.supportEmail ?? '' });
  }
  const result = await withTx(ctx.prisma, async (tx) => {
    const session = await createSession(tx, user.id, user.role, ctx.clock.now());
    const me = await buildMe(tx, user.id);
    return { session, me };
  });
  await clearCounter(
    ctx.prisma,
    ctx.limiter,
    LOCK_RULES.loginFailIdentifierIp,
    pairKey(normalizeIdentifier(body.identifier), input.ip),
  );
  if (!result.me) throw new ApiError('INVALID_CREDENTIALS');
  return { token: result.session.token, expiresAt: result.session.expiresAt, me: result.me };
}
