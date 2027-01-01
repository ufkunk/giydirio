// 12.3 adım 6, veritabanısız: `FAILED` satır yalnız yeni satır eklenirken silinir (1.10). Sorgu yanıtları
// taklittir; sınanan, ifadelerin sırasıdır. Gerçek Postgres hâli paylaşım entegrasyon testindedir.
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import type { AppContext } from '../src/context.ts';
import { MemoryJobQueue } from '../src/jobs/enqueue.ts';
import { RateLimiter } from '../src/rate-limit/limiter.ts';
import { MemoryRateLimitStore } from '../src/rate-limit/store.ts';
import { handleShareUpload } from '../src/social/share-upload.ts';
import { createTestMediaStorage, FakeClock, TEST_CONFIG } from './helpers.ts';
import { multipart, solidJpeg, uploadFileCount } from './wardrobe-helpers.ts';

const LOCK_FAILED = /SELECT id FROM shares .*status = 'FAILED'.*FOR UPDATE/;
const LOCK_ITEMS = /FROM wardrobe_items .*FOR KEY SHARE/;
const LOCK_LOG = /FROM wear_logs .*FOR KEY SHARE/;
const DELETE_FAILED = /^DELETE FROM shares/;
const INSERT = /^INSERT INTO shares/;

/** İsteği çalıştırır; transaction'ın ilgilenilen ifadelerini sırasıyla döner. */
async function run(logExists: boolean) {
  const clock = new FakeClock();
  const wearLogId = randomUUID();
  const itemId = randomUUID();
  const oldShareId = randomUUID();
  const seen: { sql: string; values: unknown[] }[] = [];
  const answer = (sql: string): unknown[] => {
    if (/ AS processing/.test(sql)) return [{ processing: 0 }];
    if (/active_share/.test(sql)) {
      return [{ id: wearLogId, created_at: clock.now(), active_share: false }];
    }
    if (/ AS in_log/.test(sql)) return [{ id: itemId, in_log: true }];
    if (LOCK_FAILED.test(sql)) return [{ id: oldShareId }];
    if (LOCK_ITEMS.test(sql)) return logExists ? [{ id: itemId, slot: 'TOP' }] : [];
    if (LOCK_LOG.test(sql)) return logExists ? [{ activity: 'WORK_SCHOOL' }] : [];
    if (INSERT.test(sql)) return [{ id: randomUUID() }];
    return [];
  };
  const record = (strings: TemplateStringsArray, values: unknown[]) => {
    const sql = strings.join('?').replace(/\s+/g, ' ').trim();
    seen.push({ sql, values });
    return sql;
  };
  const prisma = {
    $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => Promise.resolve(answer(record(s, v))),
    $executeRaw: (s: TemplateStringsArray, ...v: unknown[]) => {
      record(s, v);
      return Promise.resolve(1);
    },
    $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
  };
  const jobs = new MemoryJobQueue();
  // Kabul yolu iş gönderiminde kesilir: yanıtın okunması bu testin konusu değildir.
  jobs.failNextTxEnqueue = new Error('kuyruk');
  const media = createTestMediaStorage();
  await media.init();
  const ctx = {
    prisma,
    clock,
    jobs,
    media,
    limiter: new RateLimiter(new MemoryRateLimitStore(), TEST_CONFIG.ipHmacKey, clock),
    capacity: { current: () => Promise.resolve({ registrationOpen: true, uploadsOpen: true }) },
    bodyTimeouts: { idleMs: 5_000, totalMs: 10_000 },
  } as unknown as AppContext;
  const body = multipart(
    { wearLogId, itemIds: JSON.stringify([itemId]) },
    { field: 'photo', data: await solidJpeg() },
  );
  const headers = { 'content-type': body.contentType, 'idempotency-key': randomUUID() };
  const raw = Object.assign(Readable.from([body.payload], { objectMode: false }), { headers });
  const error: unknown = await handleShareUpload(
    ctx,
    { headers, raw } as unknown as FastifyRequest,
    {} as FastifyReply,
    randomUUID(),
  ).catch((err: unknown) => err);

  const steps = seen.flatMap(({ sql }) => {
    if (LOCK_FAILED.test(sql)) return ['lock shares'];
    if (LOCK_ITEMS.test(sql)) return ['lock wardrobe_items'];
    if (LOCK_LOG.test(sql)) return ['lock wear_logs'];
    if (DELETE_FAILED.test(sql)) return ['delete failed'];
    return INSERT.test(sql) ? ['insert'] : [];
  });
  const deleted = seen.find(({ sql }) => DELETE_FAILED.test(sql))?.values;
  return { error, steps, deleted, oldShareId, files: await uploadFileCount(media) };
}

describe('12.3 adım 6: FAILED paylaşımın silinmesi', () => {
  it('kaydın son parçası alan denetiminden sonra silinmişse 404; FAILED satır ve kilit sırası korunur', async () => {
    const { error, steps, files } = await run(false);
    expect(error).toMatchObject({ code: 'NOT_FOUND' });
    expect(steps).toEqual(['lock shares', 'lock wardrobe_items', 'lock wear_logs']);
    expect(files).toBe(0);
  });

  it('kayıt duruyorsa FAILED satır eklemeden hemen önce silinir', async () => {
    const { error, steps, deleted, oldShareId } = await run(true);
    expect(error).toMatchObject({ message: 'kuyruk' });
    expect(steps).toEqual([
      'lock shares',
      'lock wardrobe_items',
      'lock wear_logs',
      'delete failed',
      'insert',
    ]);
    expect(deleted).toEqual([[oldShareId]]);
  });
});
