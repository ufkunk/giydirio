// A30 madde 3: temizlik işlerinde yutulan hatalar loglanır (sözleşme 19.2 "Temizlik hataları").
// Veritabanısız: SQL yanıtları taklit, dosyalar gerçek; silme hatası `remove` üzerinden üretilir.
import { utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import { runCleanupDaily } from '../src/jobs/cleanup-daily.ts';
import { runCleanupHourly } from '../src/jobs/cleanup-hourly.ts';
import { MemoryJobQueue } from '../src/jobs/enqueue.ts';
import { purgeDeletedMedia } from '../src/jobs/media-purge.ts';
import { JOBS } from '../src/jobs/queues.ts';
import type { MediaStorage } from '../src/media/storage.ts';
import { RateLimiter } from '../src/rate-limit/limiter.ts';
import { MemoryRateLimitStore } from '../src/rate-limit/store.ts';
import { createTestMediaStorage, FakeClock, TEST_CONFIG } from './helpers.ts';

const fsError = (code: string, file: string) =>
  Object.assign(new Error(`${code}: ${file}`), { code, path: file });

function fakePrisma(answer: (sql: string) => unknown[] = () => []): PrismaClient {
  const prisma = {
    $queryRaw: async (strings: TemplateStringsArray) => answer(strings.join('?')),
    $executeRaw: async (strings: TemplateStringsArray) => {
      answer(strings.join('?'));
      return 0;
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  return prisma as unknown as PrismaClient;
}

function recorder() {
  const problems: object[] = [];
  const add = (obj: object) => void problems.push(obj);
  return { problems, log: { info: () => {}, warn: add, error: add } };
}

async function hourly(prisma: PrismaClient, storage: MediaStorage) {
  const clock = new FakeClock();
  const { problems, log } = recorder();
  const limiter = new RateLimiter(new MemoryRateLimitStore(), TEST_CONFIG.ipHmacKey, clock);
  const media = { limiter, storage, jobs: new MemoryJobQueue() };
  const error: unknown = await runCleanupHourly({ prisma, clock, log, media }).then(
    () => null,
    (err: unknown) => err,
  );
  return { problems, error };
}

/** `uploads/` ve `tmp/` altında 2 saatlik dosyalar. */
async function oldFiles(storage: MediaStorage): Promise<string[]> {
  await storage.init();
  const files = [
    storage.uploadPath(storage.newUploadKey()),
    storage.uploadPath(storage.newUploadKey()),
    storage.tmpPath(),
  ];
  const old = new Date(new FakeClock().now().getTime() - 2 * 3_600_000);
  for (const file of files) {
    await writeFile(file, 'x');
    await utimes(file, old, old);
  }
  return files;
}

describe('saatlik süpürme: dosya hataları', () => {
  it('silinemeyen dosya öbürlerini durdurmaz; yalnız hata kodu ve sayı loglanır, iş başarılıdır', async () => {
    const storage = createTestMediaStorage();
    const files = await oldFiles(storage);
    const attempted: string[] = [];
    const remove = storage.remove.bind(storage);
    storage.remove = async (file) => {
      attempted.push(file);
      if (path.basename(path.dirname(file)) === 'uploads') throw fsError('EACCES', file);
      return remove(file);
    };
    const { problems, error } = await hourly(fakePrisma(), storage);
    expect(error).toBeNull();
    expect(attempted.sort()).toEqual([...files].sort());
    expect(await storage.exists(files[2]!)).toBe(false);
    expect(problems).toEqual([
      { job: JOBS.cleanupHourly, reason: 'scratch_remove_failed', codes: { EACCES: 2 } },
    ]);
  });

  it('arada silinmiş dosya (ENOENT) hata sayılmaz', async () => {
    const storage = createTestMediaStorage();
    const files = await oldFiles(storage);
    const remove = storage.remove.bind(storage);
    let calls = 0;
    // İlk silme bütün dosyaları kaldırır: listelenmiş öbür dosyalar `stat`'ta ENOENT verir.
    storage.remove = async () => {
      calls++;
      for (const file of files) await remove(file);
      return true;
    };
    const { problems, error } = await hourly(fakePrisma(), storage);
    expect(calls).toBe(1);
    expect(error).toBeNull();
    expect(problems).toEqual([]);
  });
});

describe('temizlik adımının veritabanı hatası', () => {
  const failOn = (table: string) =>
    fakePrisma((sql) => {
      if (sql.includes(table)) throw new Error('gizli deger ayse@ornek.test');
      return [];
    });

  it('cleanup.hourly: adım adı ve hata türü loglanır, mesaj loglanmaz, iş başarısız biter', async () => {
    const { problems, error } = await hourly(failOn('FROM sessions'), createTestMediaStorage());
    expect((error as Error).message).toContain('sessions');
    expect(problems).toEqual([
      {
        job: JOBS.cleanupHourly,
        step: 'sessions',
        err: { name: 'Error', frames: expect.any(Array) },
      },
    ]);
    expect(JSON.stringify(problems)).not.toContain('gizli');
  });

  it('cleanup.daily: aynı kural', async () => {
    const { problems, log } = recorder();
    await expect(
      runCleanupDaily({
        prisma: failOn('FROM users u WHERE'),
        clock: new FakeClock(),
        log,
        keys: TEST_CONFIG,
      }),
    ).rejects.toThrow('orphan_sample_accounts');
    expect(problems).toEqual([
      {
        job: JOBS.cleanupDaily,
        step: 'orphan_sample_accounts',
        err: { name: 'Error', frames: expect.any(Array) },
      },
    ]);
    expect(JSON.stringify(problems)).not.toContain('gizli');
  });
});

describe('kayıt başına yutulan hata', () => {
  const ID = '00000000-0000-4000-8000-0000000000aa';
  /** Aday satırı; `k` ve `started` yalnız `stale_cutouts`'ta okunur (çöken iş yolu). */
  const ROW = { id: ID, k: 2, started: true };
  /** `list` sorgusu iki aday döner; kaydın kendi sorgusu (`fail`) hata verir. */
  const failRecords = (list: string, fail: string) =>
    fakePrisma((sql) => {
      if (sql.includes(fail)) throw new TypeError(`gizli deger ${ID}`);
      return sql.includes(list) ? [ROW, ROW] : [];
    });
  const logged = (job: string, step: string) => [
    { job, step, records: 2, err: { name: 'TypeError', frames: expect.any(Array) } },
  ];

  it.each([
    ['unverified_accounts', 'WHERE u.email_verified_at IS NULL', 'FOR UPDATE OF u'],
    ['processing_items', 'SELECT id FROM wardrobe_items', 'UPDATE wardrobe_items'],
    ['processing_shares', 'SELECT id FROM shares', 'UPDATE shares'],
    ['stale_cutouts', 'cutout_open_attempts::int AS k', 'UPDATE wardrobe_items'],
    ['cleanup_timeouts', 'wi.ready_at <', 'UPDATE wardrobe_items'],
  ])('cleanup.hourly %s: tür ve sayı tek satırda, kimlik yok', async (step, list, fail) => {
    const { problems, error } = await hourly(failRecords(list, fail), createTestMediaStorage());
    expect((error as Error).message).toContain(step);
    expect(problems).toEqual(logged(JOBS.cleanupHourly, step));
    expect(JSON.stringify(problems)).not.toMatch(/gizli|0000aa/);
  });

  it('cleanup.daily orphan_sample_accounts: aynı kural', async () => {
    const { problems, log } = recorder();
    await expect(
      runCleanupDaily({
        prisma: failRecords('ORDER BY u.id LIMIT', 'FOR UPDATE'),
        clock: new FakeClock(),
        log,
        keys: TEST_CONFIG,
      }),
    ).rejects.toThrow('orphan_sample_accounts');
    expect(problems).toEqual(logged(JOBS.cleanupDaily, 'orphan_sample_accounts'));
    expect(JSON.stringify(problems)).not.toMatch(/gizli|0000aa/);
  });
});

it('media.purge: silinemeyen dosyanın hata kodu loglanır, anahtar loglanmaz', async () => {
  const storage = createTestMediaStorage();
  storage.remove = async (file) => {
    throw fsError('EBUSY', file);
  };
  const storageKey = storage.newStorageKey('items');
  const { problems, log } = recorder();
  const prisma = fakePrisma((sql) =>
    sql.includes('SELECT id, storage_key')
      ? [{ id: 1n, storage_key: storageKey, upload_key: null }]
      : [],
  );
  expect(await purgeDeletedMedia({ prisma, storage, log })).toBe(0);
  expect(problems).toEqual([{ job: JOBS.mediaPurge, code: 'EBUSY' }]);
});
