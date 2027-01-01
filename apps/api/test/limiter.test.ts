// Sayaç anahtarı özeti (şema 3.2 `key_hash`; sözleşme 1.11 "Eşit iş"). Veritabanı gerekmez.
import { describe, expect, it } from 'vitest';
import { EQUAL_WORK_PAD } from '../src/auth/keys.ts';
import { GLOBAL_KEY, RateLimiter } from '../src/rate-limit/limiter.ts';
import { RULES } from '../src/rate-limit/rules.ts';
import { MemoryRateLimitStore } from '../src/rate-limit/store.ts';
import { FakeClock, TEST_CONFIG } from './helpers.ts';

const PADDED_RULES = [
  [RULES.accountNoticeEmailDay, 'ayse@ornek.test'],
  [RULES.registerEmailGlobalHour, GLOBAL_KEY],
  [RULES.codeLockNoticeDay, 'ayse@ornek.test'],
  [RULES.loginFailAccount, 'ayse@ornek.test'],
  [RULES.loginAlertAccountDay, 'ayse@ornek.test'],
] as const;

describe('RateLimiter.keyHash', () => {
  const limiter = () =>
    new RateLimiter(new MemoryRateLimitStore(), TEST_CONFIG.ipHmacKey, new FakeClock());

  it('GLOBAL gerçek anahtarı 32 sıfır bayttır', () => {
    expect([...limiter().keyHash(RULES.registerEmailGlobalHour, GLOBAL_KEY)]).toEqual(
      Array<number>(32).fill(0),
    );
  });

  it.each(PADDED_RULES)('$name: dolgu anahtarı gerçek sayacı artırmaz', async (rule, key) => {
    const l = limiter();
    const pad = `${EQUAL_WORK_PAD}${key}`;
    expect(l.keyHash(rule, pad)).toHaveLength(32);
    expect(l.keyHash(rule, pad)).not.toEqual(l.keyHash(rule, key));
    for (let i = 0; i < rule.limit; i++) await l.hit(rule, pad);
    expect(await l.peek(rule, key)).toMatchObject({ count: 0, allowed: true });
    expect((await l.peek(rule, pad)).count).toBe(rule.limit);
  });
});
