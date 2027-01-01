// Kabul transaction'ındaki yükleme sınırları (sözleşme 8.1 adım 9, 12.3 adım 6): karar ve okuma sırası,
// veritabanısız. Yavaş gövdeyle uçtan uca hâli gardırop ve paylaşım entegrasyon testlerindedir.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Tx } from '../src/db.ts';
import { MemoryJobQueue } from '../src/jobs/enqueue.ts';
import { RateLimiter } from '../src/rate-limit/limiter.ts';
import { RULES } from '../src/rate-limit/rules.ts';
import { MemoryRateLimitStore } from '../src/rate-limit/store.ts';
import { uploadLimitHit } from '../src/wardrobe/upload.ts';
import { FakeClock, TEST_CONFIG } from './helpers.ts';

describe('kabul transaction içindeki sınırlar', () => {
  const userId = randomUUID();
  let limiter: RateLimiter;
  beforeEach(() => {
    limiter = new RateLimiter(new MemoryRateLimitStore(), TEST_CONFIG.ipHmacKey, new FakeClock());
  });

  const fail = async (times: number) => {
    for (let i = 0; i < times; i++) await limiter.hit(RULES.uploadFailedDay, userId);
  };
  /** `onCount`: işlenmekte olanlar sayılırken araya giren iş. */
  const check = (processing: number, onCount: () => Promise<void> = () => Promise.resolve()) => {
    const tx = {
      $queryRaw: async () => {
        await onCount();
        return [{ processing }];
      },
    } as unknown as Tx;
    return uploadLimitHit({ limiter, jobs: new MemoryJobQueue() }, tx, userId);
  };

  it('19 başarısız + 19 işlenen kabul edilir; 20 işlenen ve 20 başarısız reddedilir', async () => {
    await fail(19);
    expect(await check(19)).toBeNull();
    expect(await check(20)).toEqual({ kind: 'processing' });
    await fail(1);
    const { retryAfterSeconds } = await limiter.peek(RULES.uploadFailedDay, userId);
    expect(await check(0)).toEqual({ kind: 'failures', retryAfterSeconds });
    expect(await check(20)).toEqual({ kind: 'failures', retryAfterSeconds });
  });

  it('işlenenler sayılırken başarısız olan kayıt atlanmaz (sayaç sonra okunur)', async () => {
    await fail(19);
    expect(await check(19, () => fail(1))).toMatchObject({ kind: 'failures' });
  });
});
