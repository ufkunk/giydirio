// Kilitli sayaçlar ve engel satırları (`rate_limit_counters.blocked_until`; şema 3.2 "Giriş kilidi",
// "Kayıt sıkı modu"). Anahtar özetleri `RateLimiter.keyHash` ile alınır (IP normalleştirilir).
import { Prisma, type PrismaClient, type Tx } from '../db.ts';
import type { RateLimiter } from '../rate-limit/limiter.ts';
import { windowBounds, type LockRule, type StateRule } from '../rate-limit/rules.ts';

type Db = PrismaClient | Tx;

function remainingSeconds(until: Date, now: Date): number {
  return Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
}

/** Anahtar için etkin engel varsa kalan saniye, yoksa `null` (PK öneki; gün dönümünde eski satır da). */
export async function activeBlockSeconds(
  db: Db,
  limiter: RateLimiter,
  rule: { name: string; keyType: LockRule['keyType'] | StateRule['keyType'] },
  rawKey: string,
  now: Date,
): Promise<number | null> {
  const keyHash = limiter.keyHash(
    { name: rule.name, keyType: rule.keyType, window: 'day', limit: 0 },
    rawKey,
  );
  const rows = await db.$queryRaw<{ until: Date | null }[]>`
    SELECT max(blocked_until) AS until FROM rate_limit_counters
     WHERE rule = ${rule.name} AND key_type = ${rule.keyType}::"RateLimitKeyType"
       AND key_hash = ${keyHash} AND blocked_until > ${now}`;
  const until = rows[0]?.until;
  return until ? remainingSeconds(until, now) : null;
}

/**
 * Hatalı denemeyi sayar; eşiğe ulaşınca `blocked_until = now + blockMs` yazar (tanımlayıcı kilidinde
 * sayaç 0'a döner). Dönen değer: bu denemeyle kilit başladı mı.
 */
export async function recordFailure(
  db: Db,
  limiter: RateLimiter,
  rule: LockRule,
  rawKey: string,
  now: Date,
): Promise<boolean> {
  const keyHash = limiter.keyHash(
    { name: rule.name, keyType: rule.keyType, window: rule.window, limit: rule.threshold },
    rawKey,
  );
  const { start, end } = windowBounds(rule.window, now);
  const blockedUntil = new Date(now.getTime() + rule.blockMs);
  const expiresAt = new Date(Math.max(end.getTime(), blockedUntil.getTime()));
  const rows = await db.$queryRaw<{ blocked: boolean }[]>`
    INSERT INTO rate_limit_counters (rule, key_type, key_hash, window_start, count, expires_at)
    VALUES (${rule.name}, ${rule.keyType}::"RateLimitKeyType", ${keyHash}, ${start}, 1, ${end})
    ON CONFLICT (rule, key_type, key_hash, window_start) DO UPDATE
      SET count = rate_limit_counters.count + 1
    RETURNING (count >= ${rule.threshold}) AS blocked`;
  if (!rows[0]?.blocked) return false;
  await db.$executeRaw`
    UPDATE rate_limit_counters
       SET blocked_until = ${blockedUntil},
           expires_at = GREATEST(expires_at, ${expiresAt}),
           count = CASE WHEN ${rule.resetOnBlock} THEN 0 ELSE count END
     WHERE rule = ${rule.name} AND key_type = ${rule.keyType}::"RateLimitKeyType"
       AND key_hash = ${keyHash} AND window_start = ${start}`;
  return true;
}

export interface LockReservation {
  /** `false`: anahtar kilitli (etkin engel); sayaç artmadı, denetime geçilmez. */
  allowed: boolean;
  /** Kilitliyse kalan saniye. */
  retryAfterSeconds: number;
  /**
   * Deneme hatalı değildi (doğru şifre, beklenmeyen hata): ayrılan yer geri verilir; bu ayırma
   * kilidi başlattıysa kilit de kalkar. Bir kez etkilidir.
   */
  release(): Promise<void>;
  /** Deneme hatalı çıktı. Bu ayırma kilidi başlattıysa `true` (tanımlayıcı kilidinde sayaç sıfırlanır). */
  confirmFailure(): Promise<boolean>;
}

/**
 * Pahalı denetimden (argon2) ÖNCE hatalı deneme için yer ayırır (rev. 1.9.2, Kugisaki K4 Ö-1).
 * "Oku → denetle → yanlışsa yaz" sırası eşzamanlı isteklerde kilidi aşıyordu (hepsi kilitsiz okuyup
 * geçiyordu). Tek koşullu ifade: anahtar engelli değilse sayaç +1; eşiğe varan ayırma engeli HEMEN
 * yazar, böylece sonraki eşzamanlı istekler engeli görür ve denetime ulaşamaz. Eşzamanlı N istekte en
 * çok eşik kadarı şifre denetimine ulaşır. Denetim hatalı değilse `release` yeri ve (varsa) bu
 * ayırmanın yazdığı engeli geri alır.
 */
export async function reserveLockAttempt(
  db: Db,
  limiter: RateLimiter,
  rule: LockRule,
  rawKey: string,
  now: Date,
): Promise<LockReservation> {
  const keyHash = limiter.keyHash(
    { name: rule.name, keyType: rule.keyType, window: rule.window, limit: rule.threshold },
    rawKey,
  );
  const { start, end } = windowBounds(rule.window, now);
  const until = new Date(now.getTime() + rule.blockMs);
  const blockExpires = new Date(Math.max(end.getTime(), until.getTime()));
  const rows = await db.$queryRaw<{ count: number; blocking: boolean }[]>`
    INSERT INTO rate_limit_counters (rule, key_type, key_hash, window_start, count, blocked_until, expires_at)
    VALUES (${rule.name}, ${rule.keyType}::"RateLimitKeyType", ${keyHash}, ${start}, 1,
            CASE WHEN 1 >= ${rule.threshold}::int THEN ${until}::timestamptz END,
            CASE WHEN 1 >= ${rule.threshold}::int THEN ${blockExpires}::timestamptz ELSE ${end}::timestamptz END)
    ON CONFLICT (rule, key_type, key_hash, window_start) DO UPDATE
      SET count = rate_limit_counters.count + 1,
          blocked_until = CASE WHEN rate_limit_counters.count + 1 >= ${rule.threshold}::int
                               THEN ${until}::timestamptz ELSE rate_limit_counters.blocked_until END,
          expires_at = CASE WHEN rate_limit_counters.count + 1 >= ${rule.threshold}::int
                            THEN GREATEST(rate_limit_counters.expires_at, ${blockExpires}::timestamptz)
                            ELSE rate_limit_counters.expires_at END
      WHERE rate_limit_counters.blocked_until IS NULL OR rate_limit_counters.blocked_until <= ${now}
    RETURNING count, (blocked_until IS NOT NULL AND blocked_until = ${until}::timestamptz) AS blocking`;
  const row = rows[0];
  if (!row) {
    const seconds = await activeBlockSeconds(db, limiter, rule, rawKey, now);
    return {
      allowed: false,
      retryAfterSeconds: seconds ?? remainingSeconds(until, now),
      release: async () => {},
      confirmFailure: async () => false,
    };
  }
  const blocking = row.blocking && row.count >= rule.threshold;
  let settled = false;
  const where = Prisma.sql`rule = ${rule.name} AND key_type = ${rule.keyType}::"RateLimitKeyType"
       AND key_hash = ${keyHash} AND window_start = ${start}`;
  return {
    allowed: true,
    retryAfterSeconds: 0,
    release: async () => {
      if (settled) return;
      settled = true;
      await db.$executeRaw`
        UPDATE rate_limit_counters
           SET count = GREATEST(count - 1, 0),
               blocked_until = CASE WHEN ${blocking} AND blocked_until = ${until}::timestamptz
                                    THEN NULL ELSE blocked_until END
         WHERE ${where}`;
    },
    confirmFailure: async () => {
      if (settled) return false;
      settled = true;
      if (blocking && rule.resetOnBlock) {
        await db.$executeRaw`UPDATE rate_limit_counters SET count = 0 WHERE ${where}`;
      }
      return blocking;
    },
  };
}

/** Başarılı girişte tanımlayıcı + IP sayacı (bütün pencereleri) silinir. */
export async function clearCounter(
  db: Db,
  limiter: RateLimiter,
  rule: LockRule,
  rawKey: string,
): Promise<void> {
  const keyHash = limiter.keyHash(
    { name: rule.name, keyType: rule.keyType, window: rule.window, limit: rule.threshold },
    rawKey,
  );
  await db.$executeRaw`
    DELETE FROM rate_limit_counters
     WHERE rule = ${rule.name} AND key_type = ${rule.keyType}::"RateLimitKeyType" AND key_hash = ${keyHash}`;
}

/** Engel satırı: `window_start` = başlangıç anı, `blocked_until` = bitiş (şema 3.2). */
export async function setBlock(
  db: Db,
  limiter: RateLimiter,
  rule: StateRule,
  rawKey: string,
  now: Date,
  durationMs: number,
): Promise<void> {
  const keyHash = limiter.keyHash(
    { name: rule.name, keyType: rule.keyType, window: 'day', limit: 0 },
    rawKey,
  );
  const until = new Date(now.getTime() + durationMs);
  // Etkin engel satırı varsa o uzatılır (K4 inceleme küçük 2: sıkı modda her istek yeni satır
  // yazıyordu). Yoksa yeni satır; eşzamanlı iki ilk istek iki satır yazabilir, okuma `max` aldığı için
  // sonuç aynıdır ve saatlik temizlik süresi dolanı siler.
  const extended = await db.$executeRaw`
    UPDATE rate_limit_counters
       SET blocked_until = GREATEST(blocked_until, ${until}),
           expires_at = GREATEST(expires_at, ${until})
     WHERE rule = ${rule.name} AND key_type = ${rule.keyType}::"RateLimitKeyType"
       AND key_hash = ${keyHash} AND blocked_until > ${now}`;
  if (extended > 0) return;
  await db.$executeRaw`
    INSERT INTO rate_limit_counters (rule, key_type, key_hash, window_start, count, blocked_until, expires_at)
    VALUES (${rule.name}, ${rule.keyType}::"RateLimitKeyType", ${keyHash}, ${now}, 1, ${until}, ${until})
    ON CONFLICT (rule, key_type, key_hash, window_start) DO UPDATE
      SET blocked_until = GREATEST(rate_limit_counters.blocked_until, EXCLUDED.blocked_until),
          expires_at = GREATEST(rate_limit_counters.expires_at, EXCLUDED.expires_at)`;
}
