// Doğrulama ve sıfırlama kodları, tuzak (sahte) challenge'lar (sözleşme 1.10, 1.11, 5.0; şema 3.2;
// mimari 4.2). Gerçek ve tuzak satır doğrulamada AYNI yoldan geçer; akış `is_decoy`'u hiç okumaz.
// Bütün zaman karşılaştırmaları uygulama saatiyle yapılır (testler saati ilerletebilsin).
import { CODES, RATE_LIMITS } from '@kombin/contract';
import type { Tx } from '../db.ts';
import { utcDay, HOUR_MS, SECOND_MS } from '../lib/clock.ts';
import type { PasswordHasher } from '../lib/password.ts';
import { bytesEqual, newId, newVerificationCode, randomDigest } from '../lib/tokens.ts';
import type { RateLimiter } from '../rate-limit/limiter.ts';
import { RULES, type RateLimitRule } from '../rate-limit/rules.ts';
import type { AppConfig } from '../context.ts';
import { codeHmac, pairKey, requesterIpHmac, targetEmailHmac } from './keys.ts';

export type CodePurpose = 'EMAIL_VERIFY' | 'PASSWORD_RESET';

export const CODE_TTL_SECONDS: Readonly<Record<CodePurpose, number>> = {
  EMAIL_VERIFY: CODES.emailVerifyTtlSeconds,
  PASSWORD_RESET: CODES.passwordResetTtlSeconds,
};

const RESEND_MS = CODES.resendSeconds * SECOND_MS;
const IP_LOCKOUT_MS = RATE_LIMITS.codeIpLockoutHours * HOUR_MS;

export interface CodeDeps {
  config: Pick<AppConfig, 'ipHmacKey' | 'codeHmacKey' | 'emailBlockHmacKey'>;
  limiter: RateLimiter;
}

/** 5.1, 5.3, 5.6 `202` gövdesi (1.11: her yolda aynı biçim). */
export interface ChallengeResult {
  challengeId: string;
  resendAvailableAt: Date;
  codeTtlSeconds: number;
}

/** Üretilen düz kod ve satırın `expires_at`'i (ISO 8601); olduğu gibi e-posta işinin verisine girer. */
export interface IssuedCode {
  code: string;
  codeExpiresAt: string;
}

export interface CodeRequestOutcome extends ChallengeResult {
  /** Gerçek kod üretildiyse kod (yalnız e-posta işine gider); aksi halde `null`. */
  issued: IssuedCode | null;
  /** İstek sınır kaynaklı kurala takıldı (1.11); bilgi e-postaları da gönderilmez. */
  limited: boolean;
}

export interface CodeRequestInput {
  purpose: CodePurpose;
  email: string;
  ip: string;
  now: Date;
  /**
   * Kod üretilebilecek hesap; çağıran `users` satırını ÖNCEDEN `FOR UPDATE` ile kilitlemiştir
   * (kilit sırası `users` → `verification_codes`). `null` → durum kaynaklı tuzak.
   */
  eligibleUserId: string | null;
  /** 5.3: 60 sn dolmadıysa aynen döner (doğrulanmadan). */
  previousChallengeId?: string;
  /** Uca özgü ek sınırlar (5.6); aşılırsa sınır kaynaklı. */
  extraRules?: readonly { rule: RateLimitRule; key: string }[];
}

interface SlotRow {
  challenge_id: string;
  created_at: Date;
  consumed_at: Date | null;
  locked_at: Date | null;
  expires_at: Date;
}

function isActive(row: SlotRow, now: Date): boolean {
  return row.consumed_at === null && row.locked_at === null && row.expires_at > now;
}

/**
 * Kod isteği (1.11 sırası): 60 sn → öbür sınırlar (her istekte, hesap durumuna bakılmadan sayılır) →
 * durum (hesap uygun mu, 3 etkin kod). Sınır kaynaklıda yuvadaki etkin satır korunur.
 */
export async function requestCode(
  tx: Tx,
  deps: CodeDeps,
  input: CodeRequestInput,
): Promise<CodeRequestOutcome> {
  const { purpose, email, ip, now } = input;
  const ttl = CODE_TTL_SECONDS[purpose];
  const emailH = targetEmailHmac(deps.config, email);
  const ipH = requesterIpHmac(deps.config, ip);

  // Yuva kilidi (K4 inceleme K-1): hesap yokken `users` kilidi alınmadığı için aynı e-posta + IP'nin
  // iki eşzamanlı isteği boş yuvayı birlikte görür ve ikinci INSERT benzersizlik hatası verirdi (yalnız
  // hesapsız yolda `500` = kayıt sızıntısı). Her yolda aynı advisory kilit alınır; kilit sırası
  // `users` (varsa) → yuva kilidi → `verification_codes` → `rate_limit_counters` (1.10).
  await lockCodeSlot(tx, emailH, purpose, ipH);
  const [slot = null] = await tx.$queryRaw<SlotRow[]>`
    SELECT challenge_id, created_at, consumed_at, locked_at, expires_at
      FROM verification_codes
     WHERE target_email_hmac = ${emailH} AND purpose = ${purpose}::"CodePurpose"
       AND requester_ip_hmac = ${ipH}
     FOR UPDATE`;

  const writeRow = async (userId: string | null): Promise<CodeRequestOutcome> => {
    if (slot) {
      await tx.$executeRaw`DELETE FROM verification_codes WHERE challenge_id = ${slot.challenge_id}::uuid`;
    }
    const challengeId = newId();
    const code = userId ? newVerificationCode() : null;
    const expiresAt = new Date(now.getTime() + ttl * SECOND_MS);
    const digest = code ? codeHmac(deps.config, challengeId, code) : randomDigest();
    await tx.$executeRaw`
      INSERT INTO verification_codes
        (challenge_id, user_id, is_decoy, purpose, target_email_hmac, code_hmac, requester_ip_hmac,
         attempt_count, expires_at, created_at)
      VALUES (${challengeId}::uuid, ${userId}::uuid, ${userId === null}, ${purpose}::"CodePurpose",
              ${emailH}, ${digest}, ${ipH}, 0, ${expiresAt}, ${now})`;
    return {
      challengeId,
      resendAvailableAt: new Date(now.getTime() + RESEND_MS),
      codeTtlSeconds: ttl,
      issued: code ? { code, codeExpiresAt: expiresAt.toISOString() } : null,
      limited: false,
    };
  };

  /** Sınır kaynaklı tuzak (1.11 Ö-A): yuvada etkin satır varsa hiçbir şey yazılmaz. */
  const limitSourced = async (): Promise<CodeRequestOutcome> => {
    if (slot && isActive(slot, now)) {
      return {
        challengeId: slot.challenge_id,
        resendAvailableAt: new Date(slot.created_at.getTime() + RESEND_MS),
        codeTtlSeconds: ttl,
        issued: null,
        limited: true,
      };
    }
    return { ...(await writeRow(null)), limited: true };
  };

  // 1) 60 sn (sayaç yok; yuvanın created_at'i). Sayaçlara dokunulmaz.
  if (slot && now.getTime() - slot.created_at.getTime() < RESEND_MS) {
    if (input.previousChallengeId) {
      return {
        challengeId: input.previousChallengeId,
        resendAvailableAt: new Date(slot.created_at.getTime() + RESEND_MS),
        codeTtlSeconds: ttl,
        issued: null,
        limited: true,
      };
    }
    return limitSourced();
  }

  // 2) Öbür sınırlar: hepsi her istekte sayılır (biri tutsa da), sonra karar.
  let limited = false;
  const hits: { rule: RateLimitRule; key: string }[] = [
    { rule: RULES.codeEmailIpHour, key: pairKey(email, ip) },
    { rule: RULES.codeEmailIpDay, key: pairKey(email, ip) },
    { rule: RULES.codeEmailDay, key: email },
    ...(input.extraRules ?? []),
  ];
  // Sayaçlar transaction'ın bağlantısından yazılır (K-3; havuzdan ikinci bağlantı istenmez).
  for (const { rule, key } of hits) {
    const result = await deps.limiter.hit(rule, key, tx);
    if (!result.allowed) limited = true;
    if (rule === RULES.codeEmailDay && result.count === rule.limit) {
      await recordCapStreak(tx, emailH, now);
    }
  }
  const [blocks] = await tx.$queryRaw<{ ip_locked: boolean; email_blocked: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM code_ip_lockouts
                    WHERE target_email_hmac = ${emailH} AND requester_ip_hmac = ${ipH}
                      AND blocked_until > ${now}) AS ip_locked,
           EXISTS (SELECT 1 FROM code_email_blocks
                    WHERE target_email_hmac = ${emailH} AND blocked_until > ${now}) AS email_blocked`;
  if (blocks?.ip_locked || blocks?.email_blocked) limited = true;
  if (limited) return limitSourced();

  // 3) Durum: uygun hesap ve (kendi yuvası hariç) 3'ten az etkin gerçek kod → gerçek kod. Sayım her
  // yolda yapılır (hesap olmasa da): yollar aynı sorguları çalıştırsın, süre farkı küçülsün (5.1).
  const [row] = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM verification_codes
     WHERE target_email_hmac = ${emailH} AND purpose = ${purpose}::"CodePurpose"
       AND is_decoy = false AND requester_ip_hmac <> ${ipH}
       AND consumed_at IS NULL AND locked_at IS NULL AND expires_at > ${now}`;
  if (input.eligibleUserId && (row?.n ?? 0) < RATE_LIMITS.activeCodesPerTarget) {
    return writeRow(input.eligibleUserId);
  }
  return writeRow(null);
}

/**
 * Transaction ömürlü advisory kilit. Anahtar metin önekli bir özetten türetilir (`hashtextextended`);
 * başka bir kilit türüyle çakışma olasılığı ihmal edilebilir ve çakışma yalnız iki isteği sıraya koyar.
 */
export async function advisoryXactLock(tx: Tx, key: string): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text AS locked`;
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

/** Kod yuvası kilidi: (hedef e-posta özeti, amaç, IP özeti) = `verification_codes` benzersiz anahtarı. */
export async function lockCodeSlot(
  tx: Tx,
  emailH: Uint8Array,
  purpose: CodePurpose,
  ipH: Uint8Array,
): Promise<void> {
  await advisoryXactLock(tx, `kombin:code-slot:${hex(emailH)}:${purpose}:${hex(ipH)}`);
}

/** "3 gün üst üste günlük kod tavanı" dizisi (şema 3.2 `email_code_cap_streaks`; panel uyarısı K8). */
async function recordCapStreak(tx: Tx, emailH: Uint8Array, now: Date): Promise<void> {
  const today = utcDay(now);
  await tx.$executeRaw`
    INSERT INTO email_code_cap_streaks (target_email_hmac, last_capped_on, streak_days)
    VALUES (${emailH}, ${today}::date, 1)
    ON CONFLICT (target_email_hmac) DO UPDATE SET
      streak_days = CASE
        WHEN email_code_cap_streaks.last_capped_on = ${today}::date THEN email_code_cap_streaks.streak_days
        WHEN email_code_cap_streaks.last_capped_on = ${today}::date - 1
          THEN LEAST(email_code_cap_streaks.streak_days + 1, 30000)
        ELSE 1 END,
      last_capped_on = ${today}::date`;
}

/** 5.2 şifre kanıtı: transaction DIŞINDA hesaplanır (argon2 sürerken satır kilidi tutulmaz). */
export interface PasswordProof {
  /** Kanıtın ait olduğu hesap (challenge'ın kilitsiz okunan `user_id`'si). */
  userId: string | null;
  /** Doğrulamada kullanılan özet; kilit altında değişmemiş olmalı. */
  passwordHash: string | null;
  ok: boolean;
}

/**
 * 5.2 şifre kanıtını hazırlar (rev. 1.9.2, Ö-3). Kod kararı verilebilecek challenge'da (var, tüketilmemiş,
 * kilitlenmemiş, süresi dolmamış, IP 24 sa beklemede değil) argon2 HER YOLDA çalışır: gerçek satırda
 * hesabın özetine, tuzakta (`user_id` `NULL`) sahte özete karşı; süre e-posta varlığına göre değişmez.
 * Öteki durumların yanıtı koddan bağımsızdır (`INVALID_CODE`/`CODE_EXPIRED`/`CODE_LOCKED`); orada argon2
 * çalıştırılmaz, böylece bu yollar sınırsız CPU yükü yolu olmaz (Ö-2 ile aynı ilke).
 */
export async function prepareVerifyPasswordProof(
  db: Pick<Tx, '$queryRaw'>,
  deps: CodeDeps & { passwords: PasswordHasher },
  input: { challengeId: string; password: string; ip: string; now: Date },
): Promise<PasswordProof> {
  const ipH = requesterIpHmac(deps.config, input.ip);
  const [row] = await db.$queryRaw<
    { user_id: string | null; password_hash: string | null; decidable: boolean }[]
  >`
    SELECT vc.user_id, u.password_hash,
           (vc.consumed_at IS NULL AND vc.locked_at IS NULL AND vc.expires_at > ${input.now}
            AND NOT EXISTS (SELECT 1 FROM code_ip_lockouts l
                             WHERE l.target_email_hmac = vc.target_email_hmac
                               AND l.requester_ip_hmac = ${ipH} AND l.blocked_until > ${input.now})
           ) AS decidable
      FROM verification_codes vc LEFT JOIN users u ON u.id = vc.user_id
     WHERE vc.challenge_id = ${input.challengeId}::uuid`;
  if (!row || !row.decidable) return { userId: null, passwordHash: null, ok: false };
  const ok = await deps.passwords.verify(row.password_hash, input.password);
  return { userId: row.user_id, passwordHash: row.password_hash, ok };
}

export type VerifyFailure = 'INVALID_CODE' | 'CODE_EXPIRED' | 'CODE_LOCKED';

export type VerifyOutcome =
  | { ok: true; userId: string; challengeId: string }
  | {
      ok: false;
      error: VerifyFailure;
      /**
       * Bu denemeyle IP 24 sa beklemeye girdi. `userId` satırın hesabıdır (bilgi e-postası), tuzakta
       * `null`; çağıran iki durumda da aynı işi yapar (`readLockoutTarget`, `notifyCodeLockout`).
       */
      lockout: { userId: string | null } | null;
      /**
       * Deneme "yanlış kod" sayılır mı (`code_wrong_ip_hour`; 1.9). Sayaç çağıranda denetimden ÖNCE
       * ayrılır (`RateLimiter.reserve`); `false` ise çağıran yeri geri verir.
       */
      wrongAttempt: boolean;
    };

/**
 * Kod doğrulama (1.10 "Kod doğrulamanın sorgu sırası", 1.11 karar sırası). Yanlış denemenin yazıları
 * transaction'da kalır; çağıran hatayı commit'ten SONRA atar. IP saatlik yanlış kod sayacı burada
 * yazılmaz: çağıran `reserveCodeAttempt` ile önceden ayırır (K4 inceleme Ö-1).
 */
export async function verifyCode(
  tx: Tx,
  deps: CodeDeps,
  input: {
    challengeId: string;
    code: string;
    purpose: CodePurpose;
    ip: string;
    now: Date;
    /**
     * 5.2 şifre kanıtı (rev. 1.9.2, Ö-3; `prepareVerifyPasswordProof`). Verilirse doğru kod ancak
     * şifre de tutuyorsa başarıdır; tutmuyorsa yanıt yanlış kodla birebir aynıdır (deneme +1).
     */
    passwordProof?: PasswordProof;
  },
): Promise<VerifyOutcome> {
  const { challengeId, code, purpose, ip, now, passwordProof } = input;
  const ipH = requesterIpHmac(deps.config, ip);

  // (a) kilitsiz okuma, (b) users kilidi (tuzakta boş sonuç, aynı sorgu), (c) satır kilidi.
  const [pre] = await tx.$queryRaw<{ user_id: string | null }[]>`
    SELECT user_id FROM verification_codes WHERE challenge_id = ${challengeId}::uuid`;
  const lockUserId = pre?.user_id ?? null;
  const [locked] = await tx.$queryRaw<{ password_hash: string }[]>`
    SELECT password_hash FROM users WHERE id = ${lockUserId}::uuid FOR UPDATE`;
  const [row] = await tx.$queryRaw<
    {
      user_id: string | null;
      purpose: CodePurpose;
      target_email_hmac: Uint8Array;
      code_hmac: Uint8Array;
      attempt_count: number;
      expires_at: Date;
      consumed_at: Date | null;
      locked_at: Date | null;
    }[]
  >`
    SELECT user_id, purpose, target_email_hmac, code_hmac, attempt_count, expires_at, consumed_at, locked_at
      FROM verification_codes WHERE challenge_id = ${challengeId}::uuid FOR UPDATE`;

  const fail = (error: VerifyFailure): VerifyOutcome => ({
    ok: false,
    error,
    lockout: null,
    wrongAttempt: false,
  });
  // Bilinmeyen challenge IP'nin saatlik yanlış kod sayacına girer (rev. 1.9.2, Kugisaki K4 Ö-2/K-2;
  // deneme sayacı yoktur, satır yok). Tüketilmiş challenge'ı yalnız kodu doğru girmiş kişi bilir: sayılmaz.
  if (!row) return { ok: false, error: 'INVALID_CODE', lockout: null, wrongAttempt: true };
  if (row.consumed_at !== null) return fail('INVALID_CODE');
  const [lock] = await tx.$queryRaw<{ blocked: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM code_ip_lockouts
                    WHERE target_email_hmac = ${row.target_email_hmac} AND requester_ip_hmac = ${ipH}
                      AND blocked_until > ${now}) AS blocked`;
  if (lock?.blocked) return fail('INVALID_CODE');
  if (row.expires_at <= now) return fail('CODE_EXPIRED');
  if (row.locked_at !== null) return fail('CODE_LOCKED');

  const expected = codeHmac(deps.config, challengeId, code);
  const matches = bytesEqual(new Uint8Array(row.code_hmac), expected);
  // Şifre kanıtı: argon2 transaction dışında hesaplandı; kilit altında aynı hesap ve aynı özet
  // (arada şifre değiştiyse kanıt geçersiz, yanlış deneme sayılır).
  const passwordOk =
    passwordProof === undefined ||
    (passwordProof.ok &&
      passwordProof.userId !== null &&
      passwordProof.userId === row.user_id &&
      locked !== undefined &&
      passwordProof.passwordHash === locked.password_hash);
  if (matches && passwordOk && row.purpose === purpose && row.user_id !== null) {
    await tx.$executeRaw`
      UPDATE verification_codes SET consumed_at = ${now} WHERE challenge_id = ${challengeId}::uuid`;
    // Doğru kod bu e-posta + IP'nin üst üste kilit sayacını sıfırlar (mimari 4.2).
    await tx.$executeRaw`
      DELETE FROM code_ip_lockouts
       WHERE target_email_hmac = ${row.target_email_hmac} AND requester_ip_hmac = ${ipH}`;
    return { ok: true, userId: row.user_id, challengeId };
  }

  // Yanlış kod veya amaç uyuşmazlığı: deneme +1, 5.'de kilit.
  const [updated] = await tx.$queryRaw<{ attempt_count: number }[]>`
    UPDATE verification_codes
       SET attempt_count = attempt_count + 1,
           locked_at = CASE WHEN attempt_count + 1 >= ${CODES.maxWrongAttempts} THEN ${now}::timestamptz END
     WHERE challenge_id = ${challengeId}::uuid
     RETURNING attempt_count`;
  if ((updated?.attempt_count ?? 0) < CODES.maxWrongAttempts) {
    return { ok: false, error: 'INVALID_CODE', lockout: null, wrongAttempt: true };
  }
  const [lockout] = await tx.$queryRaw<{ started: boolean }[]>`
    INSERT INTO code_ip_lockouts (target_email_hmac, requester_ip_hmac, consecutive_locked, blocked_until, updated_at)
    VALUES (${row.target_email_hmac}, ${ipH}, 1, NULL, ${now})
    ON CONFLICT (target_email_hmac, requester_ip_hmac) DO UPDATE SET
      consecutive_locked = CASE WHEN code_ip_lockouts.consecutive_locked + 1 >= ${RATE_LIMITS.lockedCodesBeforeIpLockout}
                                THEN 0 ELSE code_ip_lockouts.consecutive_locked + 1 END,
      blocked_until = CASE WHEN code_ip_lockouts.consecutive_locked + 1 >= ${RATE_LIMITS.lockedCodesBeforeIpLockout}
                           THEN ${new Date(now.getTime() + IP_LOCKOUT_MS)}::timestamptz
                           ELSE code_ip_lockouts.blocked_until END,
      updated_at = ${now}
    RETURNING (blocked_until IS NOT NULL AND blocked_until > ${now}) AS started`;
  return {
    ok: false,
    error: 'CODE_LOCKED',
    lockout: lockout?.started ? { userId: row.user_id } : null,
    wrongAttempt: true,
  };
}

/**
 * Tuzağa çevirme (şema 3.2 `convertCodesToDecoy`): tüketilmiş satırlar silinir, diğerleri hesap
 * bağı ve kod özeti kalkmış tuzak olur (yuva, sayaç, kilit, süre aynen kalır). `users` satırı kilitliyken.
 */
export async function convertCodesToDecoy(
  tx: Tx,
  userIds: readonly string[],
  exceptChallengeId: string | null = null,
): Promise<void> {
  if (userIds.length === 0) return;
  await tx.$executeRaw`
    DELETE FROM verification_codes
     WHERE user_id = ANY(${userIds}::uuid[]) AND consumed_at IS NOT NULL
       AND (${exceptChallengeId}::uuid IS NULL OR challenge_id <> ${exceptChallengeId}::uuid)`;
  await tx.$executeRaw`
    UPDATE verification_codes
       SET is_decoy = true,
           user_id = NULL,
           code_hmac = sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8'))
     WHERE user_id = ANY(${userIds}::uuid[])
       AND (${exceptChallengeId}::uuid IS NULL OR challenge_id <> ${exceptChallengeId}::uuid)`;
}
