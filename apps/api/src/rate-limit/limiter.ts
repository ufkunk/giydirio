// Genel hız sınırı mekanizması (sözleşme 1.9). Uçlar kural + ham anahtar (IP, kullanıcı kimliği, ...)
// verir; anahtar düz saklanmaz, `KOMBIN_IP_HMAC_KEY` ile HMAC özeti alınır (şema 3.2 `key_hash`).
// Aşılınca `429 RATE_LIMITED`, `Retry-After` = pencerenin sonuna kalan saniye; ret panel sayacına
// (`ops_daily_counters` `rate_limited:<kural>`) yazılır.
import { rateLimitedError } from '../errors.ts';
import { hmacSha256 } from '../lib/crypto.ts';
import { utcDay, type Clock } from '../lib/clock.ts';
import { windowBounds, type RateLimitRule } from './rules.ts';
import type { CounterDb, CounterHit, RateLimitStore } from './store.ts';

/** `GLOBAL` türündeki gerçek sayacın ham anahtarı. */
export const GLOBAL_KEY = 'global';
/** Onun özeti: 32 sıfır bayt (şema 3.2). */
const GLOBAL_KEY_HASH = new Uint8Array(32);

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  /** Pencerenin sonuna kalan saniye (en az 1). */
  retryAfterSeconds: number;
}

export interface RateLimitReservation extends RateLimitResult {
  /** Ayrılan yeri geri verir (bir kez etkili; ayrılamadıysa bir şey yapmaz). */
  release(): Promise<void>;
}

/** IPv4'ün IPv6 eşlemeli yazımı (`::ffff:1.2.3.4`) aynı anahtara düşsün. */
export function normalizeIp(ip: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  return mapped ? mapped[1]! : ip.toLowerCase();
}

export class RateLimiter {
  constructor(
    private readonly store: RateLimitStore,
    private readonly hmacKey: string,
    private readonly clock: Clock,
  ) {}

  /**
   * Anahtarın özeti. `IP` türünde adres normalleştirilir. `GLOBAL` türünde yalnız `GLOBAL_KEY` sabit
   * özete düşer; eşit iş dolgusu (`EQUAL_WORK_PAD`) HMAC alır, yoksa gerçek sayacı artırırdı (A16).
   */
  keyHash(rule: RateLimitRule, rawKey: string): Uint8Array<ArrayBuffer> {
    if (rule.keyType === 'GLOBAL' && rawKey === GLOBAL_KEY) return GLOBAL_KEY_HASH;
    return hmacSha256(this.hmacKey, rule.keyType === 'IP' ? normalizeIp(rawKey) : rawKey);
  }

  private counterHit(rule: RateLimitRule, rawKey: string, now: Date) {
    const { start, end } = windowBounds(rule.window, now);
    const hit: CounterHit = {
      rule: rule.name,
      keyType: rule.keyType,
      keyHash: this.keyHash(rule, rawKey),
      windowStart: start,
      expiresAt: end,
    };
    const retryAfterSeconds = Math.max(1, Math.ceil((end.getTime() - now.getTime()) / 1000));
    return { hit, retryAfterSeconds };
  }

  /**
   * Sayacı artırır ve sonucu döner; reddetmez. Transaction içinden çağrılırsa `db` = transaction
   * (sayaç aynı bağlantıdan yazılır; satır kilidi commit'e kadar sürer, sözleşme 1.10 kilit sırası).
   */
  async hit(rule: RateLimitRule, rawKey: string, db?: CounterDb): Promise<RateLimitResult> {
    const { hit, retryAfterSeconds } = this.counterHit(rule, rawKey, this.clock.now());
    const count = await this.store.increment(hit, db);
    return { allowed: count <= rule.limit, count, retryAfterSeconds };
  }

  /** Sayacı artırmadan okur: bu pencerede sınıra ulaşılmış mı (`count >= limit`)? */
  async peek(rule: RateLimitRule, rawKey: string, db?: CounterDb): Promise<RateLimitResult> {
    const { hit, retryAfterSeconds } = this.counterHit(rule, rawKey, this.clock.now());
    const count = await this.store.read(hit, db);
    return { allowed: count < rule.limit, count, retryAfterSeconds };
  }

  /**
   * Pahalı bir denetimden (şifre, kod) ÖNCE yer ayırır: sayaç sınırın altındaysa tek koşullu ifadeyle
   * artar (eşzamanlı tahminler sınırı aşamaz; K4 inceleme Ö-1). Denetim başarılı olursa çağıran
   * `release()` ile yeri geri verir; böylece sayaç yalnız başarısız denemeleri sayar. Sınır doluysa
   * sayaç artmaz (`allowed: false`). `release` ayırmanın penceresine yazar (pencere dönse de).
   */
  async reserve(rule: RateLimitRule, rawKey: string): Promise<RateLimitReservation> {
    const { hit, retryAfterSeconds } = this.counterHit(rule, rawKey, this.clock.now());
    const count = await this.store.incrementIfBelow(hit, rule.limit);
    if (count === null) {
      return { allowed: false, count: rule.limit, retryAfterSeconds, release: async () => {} };
    }
    let released = false;
    return {
      allowed: true,
      count,
      retryAfterSeconds,
      release: async () => {
        if (released) return;
        released = true;
        await this.store.decrement(hit);
      },
    };
  }

  /**
   * Koşullu miktar ayırma (8.1 saatlik bayt, rev. 1.2): `amount` sayaca ancak sınırı aşmıyorsa eklenir.
   * `settle(used)` ayrılanın kullanılmayan kısmını (`amount - used`) **ayırmanın penceresine** iade
   * eder (bir kez etkili). Ayrılamadıysa `allowed: false`, sayaç değişmez.
   */
  async reserveAmount(
    rule: RateLimitRule,
    rawKey: string,
    amount: number,
  ): Promise<RateLimitResult & { settle(used: number): Promise<void> }> {
    const { hit, retryAfterSeconds } = this.counterHit(rule, rawKey, this.clock.now());
    const count = await this.store.addIfWithin(hit, amount, rule.limit);
    if (count === null) {
      return { allowed: false, count: rule.limit, retryAfterSeconds, settle: async () => {} };
    }
    let settled = false;
    return {
      allowed: true,
      count,
      retryAfterSeconds,
      settle: async (used: number) => {
        if (settled) return;
        settled = true;
        const refund = amount - Math.min(Math.max(used, 0), amount);
        if (refund > 0) await this.store.subtract(hit, refund);
      },
    };
  }

  /** Reddi panel sayacına yazar (`rate_limited:<kural>`, şema 3.9). */
  async recordRejection(ruleName: string, db?: CounterDb): Promise<void> {
    await this.store.recordRejection(`rate_limited:${ruleName}`, utcDay(this.clock.now()), db);
  }

  /** Sayacı artırır; sınır aşıldıysa ret sayacını yazar ve `429 RATE_LIMITED` atar. */
  async consume(rule: RateLimitRule, rawKey: string): Promise<RateLimitResult> {
    const result = await this.hit(rule, rawKey);
    if (result.allowed) return result;
    await this.recordRejection(rule.name);
    throw rateLimitedError(result.retryAfterSeconds);
  }
}
