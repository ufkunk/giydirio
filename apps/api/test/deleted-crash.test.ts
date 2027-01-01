// Çökmüş kaydın silinmesi (sözleşme 8.8, 12.6; plan A29): karar mantığı, veritabanısız. Sayaçlar bellek
// deposunda, transaction taklit edilir; SQL ve gerçek pg-boss davranışı entegrasyon testlerindedir.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient, Tx } from '../src/db.ts';
import { MemoryJobQueue, type AttemptJob } from '../src/jobs/enqueue.ts';
import {
  handleItemCutout,
  handleItemProcess,
  handleShareProcess,
  SystemError,
} from '../src/jobs/media-jobs.ts';
import { JOBS } from '../src/jobs/queues.ts';
import { RateLimiter } from '../src/rate-limit/limiter.ts';
import { RULES } from '../src/rate-limit/rules.ts';
import { MemoryRateLimitStore } from '../src/rate-limit/store.ts';
import {
  countOnDelete,
  deletionVerdict,
  itemAttempt,
  settleDeletedCrash,
} from '../src/wardrobe/deleted-crash.ts';
import { createTestMediaStorage, FakeClock, TEST_CONFIG } from './helpers.ts';
import { mediaDeps } from './wardrobe-helpers.ts';

describe('silinen kaydın deneme sayacı', () => {
  it('0 sayılmaz, 1 belirsiz, 2 ve üstü kesin çökme', () => {
    expect([0, 1, 2, 3].map(deletionVerdict)).toEqual(['none', 'undecided', 'crashed', 'crashed']);
  });

  it('yalnız sonuçlanmamış iş: PROCESSING fotoğraf veya READY + PENDING kesik görüntü', () => {
    const row = { open_attempts: 1, cutout_open_attempts: 2 };
    expect(itemAttempt({ ...row, status: 'PROCESSING', cleanup_status: null })).toEqual({
      job: JOBS.itemProcess,
      openAttempts: 1,
    });
    expect(itemAttempt({ ...row, status: 'READY', cleanup_status: 'PENDING' })).toEqual({
      job: JOBS.itemCutout,
      openAttempts: 2,
    });
    // Tek çökme + başarı sayacı 1'de bırakır; zaten kapanmış kayıt da ikinci kez sayılmaz.
    for (const [status, cleanup_status] of [
      ['READY', 'DONE'],
      ['READY', 'FAILED'],
      ['FAILED', null],
    ] as const) {
      expect(itemAttempt({ ...row, status, cleanup_status })).toBeNull();
    }
  });
});

describe('silmede ve sonrasında sayım', () => {
  const clock = new FakeClock();
  const ownerId = randomUUID();
  const recordId = randomUUID();
  /** `ops_daily_counters` yazıları (tek ham yazı odur); toplu kapatma sorgusu boş döner. */
  let opsWrites: unknown[];
  let closures: number;
  let prisma: PrismaClient;
  let limiter: RateLimiter;
  let jobs: MemoryJobQueue;

  beforeEach(() => {
    opsWrites = [];
    closures = 0;
    prisma = {
      $executeRaw: (_sql: unknown, ...values: unknown[]) => {
        opsWrites.push(values[1]);
        return Promise.resolve(1);
      },
      $queryRaw: () => {
        closures++;
        return Promise.resolve([]);
      },
      $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
    } as unknown as PrismaClient;
    limiter = new RateLimiter(new MemoryRateLimitStore(), TEST_CONFIG.ipHmacKey, clock);
    jobs = new MemoryJobQueue();
  });

  const remove = (job: AttemptJob, openAttempts: number) =>
    countOnDelete({ clock, limiter, jobs }, prisma as unknown as Tx, {
      job,
      recordId,
      ownerId,
      openAttempts,
    });
  const settle = (job: AttemptJob) =>
    settleDeletedCrash({ prisma, clock, limiter, jobs }, job, recordId);
  const counts = async () => [
    (await limiter.peek(RULES.uploadCrashDay, ownerId)).count,
    (await limiter.peek(RULES.uploadFailedDay, ownerId)).count,
  ];

  it('hiç denenmemiş kayıt: sayaç da işaret de yok', async () => {
    jobs.setActive(JOBS.itemProcess, recordId);
    expect(await remove(JOBS.itemProcess, 0)).toBe(false);
    expect(await jobs.countUnsettledDeletions(prisma, ownerId)).toBe(0);
    await settle(JOBS.itemProcess);
    expect(await counts()).toEqual([0, 0]);
  });

  it('iş etkin değilken sayaç 1: hemen sayılır, sonraki işte ikinci kez sayılmaz', async () => {
    expect(await remove(JOBS.itemProcess, 1)).toBe(false);
    expect(await counts()).toEqual([1, 1]);
    expect(opsWrites).toEqual(['upload_failed_crash']);
    jobs.setActive(JOBS.itemProcess, recordId);
    await settle(JOBS.itemProcess);
    expect(await counts()).toEqual([1, 1]);
  });

  it('deneme sürerken silme: iş olağan biterse sayılmaz ve 20 sınırındaki yer geri gelir', async () => {
    jobs.setActive(JOBS.shareProcess, recordId);
    expect(await remove(JOBS.shareProcess, 1)).toBe(false);
    expect(await counts()).toEqual([0, 0]);
    expect(await jobs.countUnsettledDeletions(prisma, ownerId)).toBe(1);
    jobs.settle(JOBS.shareProcess, recordId);
    expect(await jobs.countUnsettledDeletions(prisma, ownerId)).toBe(0);
    await settle(JOBS.shareProcess);
    expect(await counts()).toEqual([0, 0]);
  });

  it('silindikten sonra (veya hemen önce) süreç ölür: yeniden deneme bir kez sayar', async () => {
    jobs.setActive(JOBS.itemProcess, recordId);
    await remove(JOBS.itemProcess, 1);
    await settle(JOBS.itemProcess);
    await settle(JOBS.itemProcess);
    expect(await counts()).toEqual([1, 1]);
    expect(await jobs.countUnsettledDeletions(prisma, ownerId)).toBe(0);
    expect(closures).toBe(0);
  });

  it('sayaç 2: ikinci deneme sürse de önceki çökme hemen sayılır, işaret konmaz', async () => {
    jobs.setActive(JOBS.itemProcess, recordId);
    await remove(JOBS.itemProcess, 2);
    expect(await counts()).toEqual([1, 1]);
    expect(await jobs.countUnsettledDeletions(prisma, ownerId)).toBe(0);
  });

  it('kesik görüntü upload_failed_day artırmaz; ikinci çökme freni tutar ve kapatma başlar', async () => {
    expect(await remove(JOBS.itemCutout, 1)).toBe(false);
    expect(await remove(JOBS.itemCutout, 2)).toBe(true);
    expect(await counts()).toEqual([2, 0]);
    expect(opsWrites).toEqual(['cleanup_failed_crash', 'cleanup_failed_crash']);
    jobs.setActive(JOBS.itemCutout, recordId);
    await remove(JOBS.itemCutout, 1);
    await settle(JOBS.itemCutout);
    expect(await counts()).toEqual([3, 0]);
    expect(closures).toBe(1);
  });
});

describe('MemoryJobQueue pg-boss gibi davranır', () => {
  it('yeniden denemeye dönen iş işareti korur; işaret yalnız iş active iken yazılır ve okunur', async () => {
    const jobs = new MemoryJobQueue();
    const tx = {} as Tx;
    const [id, owner] = [randomUUID(), randomUUID()];
    jobs.setActive(JOBS.itemProcess, id);
    expect(await jobs.markDeletedInTx(tx, JOBS.itemProcess, id, owner)).toBe(true);
    jobs.setRetry(JOBS.itemProcess, id);
    expect(await jobs.countUnsettledDeletions(tx, owner)).toBe(1);
    expect(await jobs.markDeletedInTx(tx, JOBS.itemProcess, id, owner)).toBe(false);
    expect(await jobs.takeDeletedOwner(tx, JOBS.itemProcess, id)).toBeNull();
    jobs.setActive(JOBS.itemProcess, id);
    expect(await jobs.takeDeletedOwner(tx, JOBS.itemProcess, id)).toBe(owner);
    expect(await jobs.countUnsettledDeletions(tx, owner)).toBe(0);
  });
});

// Üç işleyicide de deneme, yüklenen dosya bulunamadığı için sistem hatasıyla biter. Sorgu yanıtları
// sırayla verilir; yanıtlar bitince sorgular boş döner (kayıt yok).
describe.each([
  {
    job: JOBS.itemProcess,
    answers: [
      [{ owner_id: randomUUID(), open_attempts: 0, status: 'PROCESSING' }],
      [{ open_attempts: 1 }],
      [{ storage_key: 'items/x', upload_key: null }],
      [{ n: 1 }],
    ],
  },
  {
    job: JOBS.itemCutout,
    answers: [
      [
        {
          owner_id: randomUUID(),
          cutout_open_attempts: 0,
          cleanup_status: 'PENDING',
          storage_key: 'cutouts/x',
          upload_key: null,
          processed: false,
        },
      ],
      [{ cutout_open_attempts: 1 }],
    ],
  },
  {
    job: JOBS.shareProcess,
    answers: [
      [{ author_id: randomUUID(), open_attempts: 0, status: 'PROCESSING' }],
      [{ open_attempts: 1 }],
      [{ storage_key: 'shares/x', upload_key: null }],
      [{ n: 1 }],
    ],
  },
])('$job: deneme sürerken silinen kayıt, kontrollü son', ({ job, answers }) => {
  const owner = randomUUID();
  const id = randomUUID();
  let jobs: MemoryJobQueue;
  let limiter: RateLimiter;

  beforeEach(async () => {
    const clock = new FakeClock();
    jobs = new MemoryJobQueue();
    limiter = new RateLimiter(new MemoryRateLimitStore(), TEST_CONFIG.ipHmacKey, clock);
    jobs.setActive(job, id);
    await jobs.markDeletedInTx({} as Tx, job, id, owner);
  });

  /** `reverted`: sayacı geri alan yazının satır sayısı (0: kayıt silinmiş). */
  const run = (queue: unknown[][], reverted: number, retryCount = 0) => {
    const left = [...queue];
    const prisma = {
      $queryRaw: () => Promise.resolve(left.shift() ?? []),
      $executeRaw: () => Promise.resolve(reverted),
      $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
    } as unknown as PrismaClient;
    const deps = mediaDeps(prisma, new FakeClock(), createTestMediaStorage(), { jobs, limiter });
    if (job === JOBS.shareProcess) {
      return handleShareProcess(deps, { data: { shareId: id }, retryCount });
    }
    const handler = job === JOBS.itemProcess ? handleItemProcess : handleItemCutout;
    return handler(deps, { data: { itemId: id }, retryCount });
  };
  const marks = () => jobs.countUnsettledDeletions({} as Tx, owner);
  const crashes = async () => (await limiter.peek(RULES.uploadCrashDay, owner)).count;

  it('kayıt duruyorsa hata atılır (yeniden denenir) ve işarete dokunulmaz', async () => {
    await expect(run(answers, 1)).rejects.toBeInstanceOf(SystemError);
    expect(await marks()).toBe(1);
  });

  it.each([0, 2])(
    'silinmişse iş biter ve işaret kalkar (retryCount %i); complete kaybolup iş yeniden denense de sayılmaz',
    async (retryCount) => {
      await expect(run(answers, 0, retryCount)).resolves.toBeUndefined();
      expect(await marks()).toBe(0);
      await run([], 0, retryCount);
      expect(await crashes()).toBe(0);
    },
  );

  it('işaret kaldırılamazsa da iş hatasız biter', async () => {
    jobs.takeDeletedOwner = () => Promise.reject(new Error('db'));
    await expect(run(answers, 0)).resolves.toBeUndefined();
  });

  it('işaret duruyorsa (süreç ölmüştü) yeniden deneme çökmeyi sayar', async () => {
    await run([], 0, 1);
    expect(await crashes()).toBe(1);
    expect(await marks()).toBe(0);
  });
});
