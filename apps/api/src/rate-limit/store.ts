// Sayaç depoları. Mimari 4.3: sınır sayaçları Postgres'te (`rate_limit_counters`; API yeniden
// başlasa da sürer). Bellek deposu yalnız sözleşmenin "API belleğinde" dediği sayaçlar (medya okuma,
// MET Norway tavanı; K5/K6) ve veritabanısız testler içindir.
//
// Her yöntem isteğe bağlı bir `db` alır: transaction içindeki çağrı sayacı AYNI bağlantıdan yazar
// (K4 inceleme K-3). Transaction açıkken havuzdan ikinci bağlantı istemek, havuz boyutunu aşan
// eşzamanlı isteklerde bütün bağlantıların birbirini beklemesine (zaman aşımı, `500`) yol açar.
import type { RateLimitKeyType } from '../generated/prisma/enums.ts';
import type { PrismaClient, Tx } from '../db.ts';

export type CounterDb = PrismaClient | Tx;

export interface CounterHit {
  rule: string;
  keyType: RateLimitKeyType;
  /** 32 baytlık HMAC özeti (şema `key_hash`). */
  keyHash: Uint8Array<ArrayBuffer>;
  windowStart: Date;
  expiresAt: Date;
}

export interface RateLimitStore {
  /** Sayacı 1 artırır ve yeni değeri döner (tek ifade, eşzamanlı isteklerde atomik). */
  increment(hit: CounterHit, db?: CounterDb): Promise<number>;
  /**
   * Sayaç `limit`'in altındaysa 1 artırır ve yeni değeri döner; değilse artırmaz, `null` döner
   * (tek koşullu ifade: eşzamanlı istekler sınırı aşamaz).
   */
  incrementIfBelow(hit: CounterHit, limit: number, db?: CounterDb): Promise<number | null>;
  /** Sayacı 1 azaltır (0'ın altına inmez); `incrementIfBelow` ile ayrılan yeri geri verir. */
  decrement(hit: CounterHit, db?: CounterDb): Promise<void>;
  /**
   * Koşullu miktar ayırma (8.1 saatlik bayt): `count + amount <= limit` ise `amount` ekler ve yeni
   * değeri döner; değilse eklemez, `null` döner (tek ifade).
   */
  addIfWithin(hit: CounterHit, amount: number, limit: number): Promise<number | null>;
  /** Miktar iadesi (`count = GREATEST(count - amount, 0)`), ayırmanın penceresine. */
  subtract(hit: CounterHit, amount: number): Promise<void>;
  /** Sayacın şimdiki değeri (artırmadan); satır yoksa 0. */
  read(hit: CounterHit, db?: CounterDb): Promise<number>;
  /** Panel sayacı `ops_daily_counters` (`rate_limited:<kural>`), UTC gün `YYYY-MM-DD`. */
  recordRejection(counterKey: string, day: string, db?: CounterDb): Promise<void>;
}

export class PgRateLimitStore implements RateLimitStore {
  constructor(private readonly prisma: PrismaClient) {}

  async increment(hit: CounterHit, db: CounterDb = this.prisma): Promise<number> {
    const rows = await db.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limit_counters (rule, key_type, key_hash, window_start, count, expires_at)
      VALUES (${hit.rule}, ${hit.keyType}::"RateLimitKeyType", ${hit.keyHash}, ${hit.windowStart}, 1, ${hit.expiresAt})
      ON CONFLICT (rule, key_type, key_hash, window_start)
      DO UPDATE SET count = rate_limit_counters.count + 1
      RETURNING count`;
    const count = rows[0]?.count;
    if (typeof count !== 'number') throw new Error('rate_limit_counters artırımı satır döndürmedi');
    return count;
  }

  async incrementIfBelow(
    hit: CounterHit,
    limit: number,
    db: CounterDb = this.prisma,
  ): Promise<number | null> {
    if (limit < 1) return null;
    // Çakışmada `WHERE` tutmazsa satır güncellenmez ve `RETURNING` boş döner.
    const rows = await db.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limit_counters (rule, key_type, key_hash, window_start, count, expires_at)
      VALUES (${hit.rule}, ${hit.keyType}::"RateLimitKeyType", ${hit.keyHash}, ${hit.windowStart}, 1, ${hit.expiresAt})
      ON CONFLICT (rule, key_type, key_hash, window_start)
      DO UPDATE SET count = rate_limit_counters.count + 1
        WHERE rate_limit_counters.count < ${limit}
      RETURNING count`;
    return rows[0]?.count ?? null;
  }

  async decrement(hit: CounterHit, db: CounterDb = this.prisma): Promise<void> {
    await db.$executeRaw`
      UPDATE rate_limit_counters SET count = GREATEST(count - 1, 0)
       WHERE rule = ${hit.rule} AND key_type = ${hit.keyType}::"RateLimitKeyType"
         AND key_hash = ${hit.keyHash} AND window_start = ${hit.windowStart}`;
  }

  async addIfWithin(hit: CounterHit, amount: number, limit: number): Promise<number | null> {
    if (amount > limit) return null;
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limit_counters (rule, key_type, key_hash, window_start, count, expires_at)
      VALUES (${hit.rule}, ${hit.keyType}::"RateLimitKeyType", ${hit.keyHash}, ${hit.windowStart}, ${amount}, ${hit.expiresAt})
      ON CONFLICT (rule, key_type, key_hash, window_start)
      DO UPDATE SET count = rate_limit_counters.count + ${amount}
        WHERE rate_limit_counters.count + ${amount} <= ${limit}
      RETURNING count`;
    return rows[0]?.count ?? null;
  }

  async subtract(hit: CounterHit, amount: number): Promise<void> {
    if (amount <= 0) return;
    await this.prisma.$executeRaw`
      UPDATE rate_limit_counters SET count = GREATEST(count - ${amount}, 0)
       WHERE rule = ${hit.rule} AND key_type = ${hit.keyType}::"RateLimitKeyType"
         AND key_hash = ${hit.keyHash} AND window_start = ${hit.windowStart}`;
  }

  async read(hit: CounterHit, db: CounterDb = this.prisma): Promise<number> {
    const rows = await db.$queryRaw<{ count: number }[]>`
      SELECT count FROM rate_limit_counters
       WHERE rule = ${hit.rule} AND key_type = ${hit.keyType}::"RateLimitKeyType"
         AND key_hash = ${hit.keyHash} AND window_start = ${hit.windowStart}`;
    return rows[0]?.count ?? 0;
  }

  async recordRejection(
    counterKey: string,
    day: string,
    db: CounterDb = this.prisma,
  ): Promise<void> {
    await db.$executeRaw`
      INSERT INTO ops_daily_counters (day, counter_key, count)
      VALUES (${day}::date, ${counterKey}, 1)
      ON CONFLICT (day, counter_key) DO UPDATE SET count = ops_daily_counters.count + 1`;
  }
}

/** Bellek deposu: süreç başına; süresi dolan satırlar artırımda süpürülür. */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly counters = new Map<string, { count: number; expiresAt: number }>();
  readonly rejections = new Map<string, number>();
  private lastSweep = 0;

  async increment(hit: CounterHit): Promise<number> {
    const now = hit.windowStart.getTime();
    if (now - this.lastSweep >= 60_000) {
      for (const [key, entry] of this.counters)
        if (entry.expiresAt <= now) this.counters.delete(key);
      this.lastSweep = now;
    }
    const key = MemoryRateLimitStore.key(hit);
    const entry = this.counters.get(key) ?? { count: 0, expiresAt: hit.expiresAt.getTime() };
    entry.count += 1;
    this.counters.set(key, entry);
    return entry.count;
  }

  async incrementIfBelow(hit: CounterHit, limit: number): Promise<number | null> {
    if ((await this.read(hit)) >= limit) return null;
    return this.increment(hit);
  }

  async decrement(hit: CounterHit): Promise<void> {
    const entry = this.counters.get(MemoryRateLimitStore.key(hit));
    if (entry) entry.count = Math.max(0, entry.count - 1);
  }

  async read(hit: CounterHit): Promise<number> {
    return this.counters.get(MemoryRateLimitStore.key(hit))?.count ?? 0;
  }

  async addIfWithin(hit: CounterHit, amount: number, limit: number): Promise<number | null> {
    const current = await this.read(hit);
    if (current + amount > limit) return null;
    const key = MemoryRateLimitStore.key(hit);
    const entry = this.counters.get(key) ?? { count: 0, expiresAt: hit.expiresAt.getTime() };
    entry.count += amount;
    this.counters.set(key, entry);
    return entry.count;
  }

  async subtract(hit: CounterHit, amount: number): Promise<void> {
    const entry = this.counters.get(MemoryRateLimitStore.key(hit));
    if (entry) entry.count = Math.max(0, entry.count - amount);
  }

  private static key(hit: CounterHit): string {
    return [
      hit.rule,
      hit.keyType,
      Buffer.from(hit.keyHash).toString('hex'),
      hit.windowStart.getTime(),
    ].join('|');
  }

  async recordRejection(counterKey: string, day: string): Promise<void> {
    const key = `${day}|${counterKey}`;
    this.rejections.set(key, (this.rejections.get(key) ?? 0) + 1);
  }
}
