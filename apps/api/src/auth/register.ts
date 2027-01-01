// 5.1 `POST /api/v1/auth/register`. İşleme sırası sözleşmedeki gibidir: biçim → saat dilimi →
// yasal sürüm → yaş → yasaklı kelime → kapasite → hız (sıkı mod dahil) → ad ayırma → şifre özeti
// (her yolda) → e-posta yol ayrımı. Yanıt her başarılı yolda `202` ve aynı biçimdir (1.11).
import { RATE_LIMITS, META_LIMITS, registerRequestSchema, uuidSchema } from '@kombin/contract';
import type { AppContext } from '../context.ts';
import type { Tx } from '../db.ts';
import { ApiError, parseOrThrow, rateLimitedError } from '../errors.ts';
import { dailyUsage, registrationShareLimit, STRICT_MODE_SHARE } from '../email/quota.ts';
import { JOBS } from '../jobs/queues.ts';
import type { AccountNoticeKind } from '../jobs/enqueue.ts';
import { LEGAL_DOCUMENT_VERSIONS } from '../legal/documents.ts';
import { HOUR_MS } from '../lib/clock.ts';
import { sha256 } from '../lib/crypto.ts';
import { bytesEqual, newId } from '../lib/tokens.ts';
import { withTx } from '../lib/tx.ts';
import { GLOBAL_KEY } from '../rate-limit/limiter.ts';
import { RULES, STATE_RULES } from '../rate-limit/rules.ts';
import {
  advisoryXactLock,
  requestCode,
  type ChallengeResult,
  type CodeRequestOutcome,
} from './codes.ts';
import { EQUAL_WORK_PAD, emailBlockHmac, networkBlockKey, targetEmailHmac } from './keys.ts';
import { activeBlockSeconds, setBlock } from './locks.ts';
import { ageAtLeast, isKnownTimeZone, todayIn } from './dates.ts';

/** Ad ayırma süresi (5.1 adım 6). */
export const USERNAME_RESERVATION_MS = 24 * HOUR_MS;
/** Sıkı mod tetik kalktıktan sonra 6 saat sürer; engeller 24 saat (mimari 4.3). */
export const STRICT_MODE_MS = 6 * HOUR_MS;
export const STRICT_BLOCK_MS = 24 * HOUR_MS;
/** Sıkı modda son 1 saatte bu kadar kayıt isteği yapan IP 24 saat engellenir. */
export const STRICT_IP_HOURLY_THRESHOLD = 3;

export interface RegisterInput {
  body: unknown;
  ip: string;
  /** `X-Install-Id` (geçerli UUID v4 değilse `null`; 1.3). */
  installId: string | null;
  /** `Idempotency-Key` başlığının ham değeri (yoksa `undefined`; bozuksa 400). */
  idempotencyKey: string | undefined;
}

/** `X-Install-Id`: yoksa veya bozuksa yok sayılır (1.3). */
export function parseInstallId(header: unknown): string | null {
  return typeof header === 'string' && uuidSchema.safeParse(header).success ? header : null;
}

function validationError(path: string): ApiError {
  return new ApiError('VALIDATION_ERROR', { fields: [{ path, issue: 'invalid' }] });
}

/** Kayıt hız sınırları ve sıkı mod (5.1 adım 5; mimari 4.3). */
async function enforceRegistrationLimits(
  ctx: AppContext,
  ip: string,
  installId: string | null,
): Promise<void> {
  const now = ctx.clock.now();
  const { limiter, prisma } = ctx;

  // Sıkı mod tetiği: son saatte 30 kayıt e-postası veya kayıt payının yarısı.
  const recentEmails = await limiter.peek(RULES.registerEmailGlobalHour, GLOBAL_KEY);
  const usage = await dailyUsage(prisma, ctx.config, now);
  const shareHalf = Math.floor(ctx.config.emailDailyLimit * STRICT_MODE_SHARE);
  if (!recentEmails.allowed || usage.registration >= shareHalf) {
    await setBlock(
      prisma,
      limiter,
      STATE_RULES.registerStrictMode,
      GLOBAL_KEY,
      now,
      STRICT_MODE_MS,
    );
  }
  const strict =
    (await activeBlockSeconds(prisma, limiter, STATE_RULES.registerStrictMode, GLOBAL_KEY, now)) !==
    null;

  // Bütün sayaçlar her istekte sayılır (reddedilen dahil, 1.9).
  const ipHour = await limiter.hit(RULES.registerIpHour, ip);
  const installHour = installId ? await limiter.hit(RULES.registerInstallHour, installId) : null;
  const blockHour = await limiter.hit(RULES.registerBlockHour, networkBlockKey(ip));
  const ipDay = await limiter.hit(RULES.registerStrictIpDay, ip);
  const installDay = installId
    ? await limiter.hit(RULES.registerStrictInstallDay, installId)
    : null;

  // Etkin ağ engelleri (sıkı modda konur, 24 saat sürer).
  const blocked = async (): Promise<number | null> => {
    const a = await activeBlockSeconds(prisma, limiter, STATE_RULES.registerStrictIp, ip, now);
    const b = await activeBlockSeconds(
      prisma,
      limiter,
      STATE_RULES.registerStrictBlock,
      networkBlockKey(ip),
      now,
    );
    return a === null && b === null ? null : Math.max(a ?? 0, b ?? 0);
  };
  let blockSeconds = await blocked();

  if (strict && blockSeconds === null) {
    if (ipHour.count >= STRICT_IP_HOURLY_THRESHOLD) {
      await setBlock(prisma, limiter, STATE_RULES.registerStrictIp, ip, now, STRICT_BLOCK_MS);
    }
    if (!blockHour.allowed || blockHour.count >= RULES.registerBlockHour.limit) {
      await setBlock(
        prisma,
        limiter,
        STATE_RULES.registerStrictBlock,
        networkBlockKey(ip),
        now,
        STRICT_BLOCK_MS,
      );
    }
    blockSeconds = await blocked();
  }

  // Önce normal sınırlar (`RATE_LIMITED`), sonra sıkı mod (`REGISTRATION_NETWORK_BLOCKED`).
  for (const [rule, result] of [
    [RULES.registerIpHour, ipHour],
    [RULES.registerInstallHour, installHour],
  ] as const) {
    if (result && !result.allowed) {
      await limiter.recordRejection(rule.name);
      throw rateLimitedError(result.retryAfterSeconds);
    }
  }
  if (blockSeconds !== null) {
    await limiter.recordRejection(STATE_RULES.registerStrictBlock.name);
    throw rateLimitedError(blockSeconds, 'REGISTRATION_NETWORK_BLOCKED');
  }
  if (strict) {
    for (const [rule, result] of [
      [RULES.registerStrictIpDay, ipDay],
      [RULES.registerStrictInstallDay, installDay],
    ] as const) {
      if (result && !result.allowed) {
        await limiter.recordRejection(rule.name);
        throw rateLimitedError(result.retryAfterSeconds, 'REGISTRATION_NETWORK_BLOCKED');
      }
    }
  }
}

type Branch =
  | { kind: 'code'; outcome: CodeRequestOutcome; email: string }
  | {
      kind: 'notice';
      outcome: CodeRequestOutcome;
      email: string;
      notice: AccountNoticeKind | null;
    };

export async function register(ctx: AppContext, input: RegisterInput): Promise<ChallengeResult> {
  // 1) Biçim. `Idempotency-Key` bozuksa 400 (1.3).
  let keyHash: Uint8Array | null = null;
  if (input.idempotencyKey !== undefined) {
    if (!uuidSchema.safeParse(input.idempotencyKey).success) {
      throw validationError('Idempotency-Key');
    }
    keyHash = sha256(input.idempotencyKey);
  }
  const body = parseOrThrow(registerRequestSchema, input.body);
  if (!isKnownTimeZone(body.timeZone)) throw new ApiError('INVALID_TIME_ZONE');
  const today = todayIn(body.timeZone, ctx.clock.now());
  if (body.birthDate > today) throw validationError('birthDate');
  if (
    body.acceptedLegal.TERMS_OF_USE !== LEGAL_DOCUMENT_VERSIONS.TERMS_OF_USE ||
    body.acceptedLegal.COMMUNITY_GUIDELINES !== LEGAL_DOCUMENT_VERSIONS.COMMUNITY_GUIDELINES
  ) {
    throw new ApiError('LEGAL_VERSION_MISMATCH');
  }

  // 2) Yaş. Doğum tarihi hiçbir yere yazılmaz.
  if (!ageAtLeast(body.birthDate, today, META_LIMITS.minAge)) throw new ApiError('AGE_RESTRICTED');

  // 3) Yasaklı kelime (alan adı söylenir, kelime söylenmez).
  if (await ctx.bannedWords.isBanned(body.username)) {
    throw new ApiError('BANNED_CONTENT', { field: 'username' });
  }
  if (await ctx.bannedWords.isBanned(body.displayName)) {
    throw new ApiError('BANNED_CONTENT', { field: 'displayName' });
  }

  // 4) Kapasite: kayıt e-posta payı tamamen dolduysa (son çare) veya kapasite koruması devredeyse.
  const capacity = await ctx.capacity.current();
  const usage = await dailyUsage(ctx.prisma, ctx.config, ctx.clock.now());
  if (!capacity.registrationOpen || usage.registration >= registrationShareLimit(ctx.config)) {
    throw new ApiError(
      'REGISTRATION_UNAVAILABLE',
      {},
      { 'retry-after': String(RATE_LIMITS.capacityRetryAfterSeconds) },
    );
  }

  // 5) Hız ve sıkı mod.
  await enforceRegistrationLimits(ctx, input.ip, input.installId);

  // 7) Şifre özeti her yolda, yol ayrılmadan önce (Ö-2).
  const passwordHash = await ctx.passwords.hash(body.password);

  const usernameKey = body.username.toLowerCase();
  const email = body.email;
  const ip = input.ip;
  const deps = { config: ctx.config, limiter: ctx.limiter };

  const branch = await withTx(ctx.prisma, async (tx): Promise<Branch> => {
    const now = ctx.clock.now();
    // 6) Ad ayırma: transaction'ın ilk kilidi; hiçbir yolda geri bırakılmaz.
    const inserted = await tx.$queryRaw<{ username_key: string }[]>`
      INSERT INTO usernames (username_key, created_at, reserved_until, reserved_by_key_hash)
      VALUES (${usernameKey}, ${now}, ${new Date(now.getTime() + USERNAME_RESERVATION_MS)}, ${keyHash})
      ON CONFLICT (username_key) DO NOTHING
      RETURNING username_key`;

    if (inserted.length === 0) {
      const [existing] = await tx.$queryRaw<
        { reserved_until: Date | null; reserved_by_key_hash: Uint8Array | null }[]
      >`SELECT reserved_until, reserved_by_key_hash FROM usernames WHERE username_key = ${usernameKey}`;
      const retry =
        existing !== undefined &&
        keyHash !== null &&
        existing.reserved_until !== null &&
        existing.reserved_until > now &&
        existing.reserved_by_key_hash !== null &&
        bytesEqual(new Uint8Array(existing.reserved_by_key_hash), keyHash);
      if (!retry) throw new ApiError('USERNAME_TAKEN');
      return retryBranch(tx, usernameKey, email);
    }

    // 8) E-posta yol ayrımı. Üç yol da aynı sorguları çalıştırır (zamanlama testi, 5.1): hesap ve iki
    // yasal kabul bir kayıt noktasında yazılır; kayıtlı/engelli yolda aynı yazı rastgele bir gölge
    // adresle yapılıp geri alınır (hiçbir iz kalmaz), yeni hesap yolunda kalıcı olur.
    // E-posta kilidi (K4 inceleme K-2): aynı yeni adrese eşzamanlı iki kayıt `users_email_key`
    // benzersizlik hatası (`500`) verirdi; kayıtlı adreste vermediği için bu bir sızıntıydı. Kilit her
    // yolda (yeni, kayıtlı, engelli, yeniden deneme) alınır; sıradaki istek önceki commit'i görür ve
    // kayıtlı yoldan `202` alır. Kilit sırası: `usernames` → e-posta kilidi → `users` → yuva kilidi.
    await lockRegistrationEmail(tx, ctx.config, email);
    const { registered, blocked } = await emailState(tx, email, now);
    const decoy = registered || blocked;
    const userId = newId();
    await tx.$executeRawUnsafe('SAVEPOINT register_account');
    await tx.$executeRaw`
      WITH new_user AS (
        INSERT INTO users (id, email, username, username_key, display_name, password_hash,
                           age_check_passed_at, created_at, updated_at)
        VALUES (${userId}::uuid, ${decoy ? `${userId}@golge.invalid` : email}, ${body.username},
                ${usernameKey}, ${body.displayName}, ${passwordHash}, ${now}, ${now}, ${now})
        RETURNING id
      )
      INSERT INTO legal_acceptances (user_id, document, version, accepted_at)
      SELECT new_user.id, d.document::"LegalDocument", d.version, ${now}::timestamptz
        FROM new_user,
             (VALUES ('TERMS_OF_USE', ${LEGAL_DOCUMENT_VERSIONS.TERMS_OF_USE}::int),
                     ('COMMUNITY_GUIDELINES', ${LEGAL_DOCUMENT_VERSIONS.COMMUNITY_GUIDELINES}::int)
             ) AS d(document, version)`;
    await tx.$executeRawUnsafe(
      decoy ? 'ROLLBACK TO SAVEPOINT register_account' : 'RELEASE SAVEPOINT register_account',
    );
    const outcome = await requestCode(tx, deps, {
      purpose: 'EMAIL_VERIFY',
      email,
      ip,
      now,
      eligibleUserId: decoy ? null : userId,
    });
    if (decoy) {
      return {
        kind: 'notice',
        outcome,
        email,
        notice: registered ? 'ALREADY_REGISTERED' : 'REGISTRATION_BLOCKED',
      };
    }
    return { kind: 'code', outcome, email };
  });

  await afterCommit(ctx, branch);
  const { challengeId, resendAvailableAt, codeTtlSeconds } = branch.outcome;
  return { challengeId, resendAvailableAt, codeTtlSeconds };

  /** Yeniden deneme (Ö-D): hiçbir hesap veya ad yazılmaz; kod kolu normal sırayla (`users` → kod). */
  async function retryBranch(tx: Tx, key: string, mail: string): Promise<Branch> {
    const now = ctx.clock.now();
    await lockRegistrationEmail(tx, ctx.config, mail);
    const [own] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM users
       WHERE username_key = ${key} AND email = ${mail} AND email_verified_at IS NULL
       FOR UPDATE`;
    if (own) {
      const outcome = await requestCode(tx, deps, {
        purpose: 'EMAIL_VERIFY',
        email: mail,
        ip,
        now,
        eligibleUserId: own.id,
      });
      return { kind: 'code', outcome, email: mail };
    }
    const outcome = await requestCode(tx, deps, {
      purpose: 'EMAIL_VERIFY',
      email: mail,
      ip,
      now,
      eligibleUserId: null,
    });
    const state = await emailState(tx, mail, now);
    const notice: AccountNoticeKind | null = state.registered
      ? 'ALREADY_REGISTERED'
      : state.blocked
        ? 'REGISTRATION_BLOCKED'
        : null;
    return { kind: 'notice', outcome, email: mail, notice };
  }

  /** E-posta kayıtlı mı, engel listesinde mi (tek sorgu, her yolda aynı). */
  async function emailState(
    tx: Tx,
    mail: string,
    now: Date,
  ): Promise<{ registered: boolean; blocked: boolean }> {
    const [row] = await tx.$queryRaw<{ registered: boolean; blocked: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM users WHERE email = ${mail}) AS registered,
             EXISTS (SELECT 1 FROM email_block_list
                      WHERE email_hmac = ${emailBlockHmac(ctx.config, mail)}
                        AND expires_at > ${now}) AS blocked`;
    return { registered: row?.registered ?? false, blocked: row?.blocked ?? false };
  }
}

/** Kayıt e-posta kilidi: adresin HMAC'ı üzerinden (kilit anahtarında düz adres yok). */
async function lockRegistrationEmail(
  tx: Tx,
  keys: Parameters<typeof targetEmailHmac>[0],
  email: string,
): Promise<void> {
  const h = Buffer.from(targetEmailHmac(keys, email)).toString('hex');
  await advisoryXactLock(tx, `kombin:register-email:${h}`);
}

/**
 * Commit'ten sonra: e-posta işleri (yanıt beklemez) ve sıkı mod tetik sayacı.
 *
 * Eşit iş (1.11, A16): sınır kaynaklı olmayan HER yol (yeni, kayıtlı, engelli, yeniden deneme; bilgi
 * e-postası bugün gitmiş olsa da) aynı iki sayaç yazısını yapar. Sayılacak bir şey yoksa yazı karara
 * girmeyen dolgu anahtarına gider; eksik commit e-postanın kayıtlı olduğunu süreden sızdırırdı.
 */
async function afterCommit(ctx: AppContext, branch: Branch): Promise<void> {
  // Sınır kararı hesap durumuna bakılmadan verilir (1.11); burada yazı yapılmaması bir şey sızdırmaz.
  if (branch.outcome.limited) return;
  const { email } = branch;
  const issued = branch.kind === 'code' ? branch.outcome.issued : null;
  const kind = branch.kind === 'notice' ? branch.notice : null;
  // Bilgi e-postası adrese 24 saatte 1.
  const notice = await ctx.limiter.hit(
    RULES.accountNoticeEmailDay,
    kind === null ? `${EQUAL_WORK_PAD}${email}` : email,
  );
  let sent = false;
  if (issued !== null) {
    ctx.jobs.enqueue(JOBS.emailCode, {
      to: email,
      ...issued,
      purpose: 'EMAIL_VERIFY',
      registration: true,
    });
    sent = true;
  } else if (kind !== null && notice.allowed) {
    ctx.jobs.enqueue(JOBS.emailAccount, { to: email, kind, registration: true });
    sent = true;
  }
  // Gerçek sayaç yalnız giden e-postayı sayar: 30'da sıkı mod açılır.
  await ctx.limiter.hit(
    RULES.registerEmailGlobalHour,
    sent ? GLOBAL_KEY : `${EQUAL_WORK_PAD}${GLOBAL_KEY}`,
  );
}
