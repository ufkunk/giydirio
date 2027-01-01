// Sonuç commit edildikten sonra ya da commit sonucu belirsizken oluşan hatada `READY` kaydın dosyaları
// silinmez (sözleşme 8.1 "Commit sonrası temizlik"; plan A29). Veritabanısız: SQL yanıtları taklittir,
// dosyalar gerçektir.
import { randomUUID } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/db.ts';
import type { AttemptJob } from '../src/jobs/enqueue.ts';
import {
  handleItemCutout,
  handleItemProcess,
  handleShareProcess,
  SystemError,
} from '../src/jobs/media-jobs.ts';
import { JOBS } from '../src/jobs/queues.ts';
import type { MediaStorage } from '../src/media/storage.ts';
import { RateLimiter } from '../src/rate-limit/limiter.ts';
import { MemoryRateLimitStore } from '../src/rate-limit/store.ts';
import { createTestMediaStorage, FakeClock, TEST_CONFIG } from './helpers.ts';
import { mediaDeps } from './wardrobe-helpers.ts';

interface Scenario {
  /** Sonuç transaction'ı: sorunsuz; commit edildi ama yanıt kayboldu; geri alındı. */
  commit: 'ok' | 'lost' | 'rolledBack';
  /** Hatadan sonraki durum okuması başarısız. */
  statusUnreadable?: boolean;
  /** Yüklenen dosya silinemiyor (`EACCES`). */
  uploadStuck?: boolean;
  /** Kaydı bu denemeden önce başka bir deneme bitirmiş (sonuç yazısı 0 satır bulur). */
  finishedElsewhere?: boolean;
}

const variants = {
  large: Buffer.from('buyuk'),
  small: Buffer.from('kucuk'),
  width: 10,
  height: 10,
};

async function run(job: AttemptJob, area: 'items' | 'cutouts' | 'shares', scenario: Scenario) {
  const base = createTestMediaStorage();
  await base.init();
  const storageKey = base.newStorageKey(area);
  const uploadKey = base.newUploadKey();
  await writeFile(base.uploadPath(uploadKey), 'asil');
  const storage = Object.create(base) as MediaStorage;
  if (scenario.uploadStuck) {
    storage.remove = (file) =>
      file === base.uploadPath(uploadKey)
        ? Promise.reject(Object.assign(new Error('izin'), { code: 'EACCES' }))
        : base.remove(file);
  }

  let done = false;
  const ownerId = randomUUID();
  const media = { storage_key: storageKey, upload_key: uploadKey };
  const answer = (sql: string): unknown[] => {
    if (/ AS done/.test(sql)) {
      if (scenario.statusUnreadable) throw new Error('baglanti');
      return [{ done }];
    }
    if (/^UPDATE/.test(sql)) return [{ open_attempts: 1, cutout_open_attempts: 1 }];
    if (/ AS processed/.test(sql)) {
      return [{ owner_id: ownerId, cleanup_status: 'PENDING', cutout_open_attempts: 0, ...media }];
    }
    if (/open_attempts/.test(sql)) return [{ open_attempts: 0, status: 'PROCESSING' }];
    return /FROM media_files/.test(sql) ? [media] : [];
  };
  const text = (strings: TemplateStringsArray) => strings.join('?').replace(/\s+/g, ' ').trim();
  const prisma = {
    $queryRaw: async (strings: TemplateStringsArray) => answer(text(strings)),
    $executeRaw: (strings: TemplateStringsArray) => {
      const sql = text(strings);
      // Sayacı geri alan yazı yalnız kayıt hâlâ işleniyorsa satır bulur.
      if (/^UPDATE (shares|wardrobe_items)/.test(sql) && done) return Promise.resolve(0);
      return Promise.resolve(1);
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      if (scenario.finishedElsewhere) done = true;
      const result = await fn(prisma);
      if (scenario.commit !== 'rolledBack') done = true;
      if (scenario.commit !== 'ok') throw new Error('baglanti koptu');
      return result;
    },
  };
  const logged: object[] = [];
  const clock = new FakeClock();
  const deps = mediaDeps(prisma as unknown as PrismaClient, clock, storage, {
    limiter: new RateLimiter(new MemoryRateLimitStore(), TEST_CONFIG.ipHmacKey, clock),
    log: { info: () => {}, warn: () => {}, error: (obj) => logged.push(obj) },
    processPhoto: () => Promise.resolve({ ...variants, suggestedColor: null }),
    processCutout: () => Promise.resolve({ ...variants, coverage: 0.5 }),
    processSharePhoto: () => Promise.resolve(variants),
  });
  const id = randomUUID();
  const error: unknown = await (
    job === JOBS.shareProcess
      ? handleShareProcess(deps, { data: { shareId: id }, retryCount: 0 })
      : (job === JOBS.itemProcess ? handleItemProcess : handleItemCutout)(deps, {
          data: { itemId: id },
          retryCount: 0,
        })
  ).then(
    () => null,
    (err: unknown) => err,
  );
  const count = async (dir: string) => (await readdir(path.join(base.root, dir))).length;
  return {
    error,
    logged,
    final: await count(area),
    staged: await count('tmp'),
    uploads: await count('uploads'),
  };
}

describe.each([
  { job: JOBS.itemProcess, area: 'items' },
  { job: JOBS.itemCutout, area: 'cutouts' },
  { job: JOBS.shareProcess, area: 'shares' },
] as const)('$job: çıktı dosyaları ve commit', ({ job, area }) => {
  it('sorunsuz: iki boyut kalır, yüklenen dosya silinir', async () => {
    const result = await run(job, area, { commit: 'ok' });
    expect(result).toEqual({ error: null, logged: [], final: 2, staged: 0, uploads: 0 });
  });

  it('commit sonrası yüklenen dosya silinemezse iş biter, çıktılar kalır, hata loglanır', async () => {
    const result = await run(job, area, { commit: 'ok', uploadStuck: true });
    expect(result).toMatchObject({ error: null, final: 2, staged: 0, uploads: 1 });
    expect(result.logged).toEqual([{ reason: 'scratch_remove_failed', code: 'EACCES' }]);
  });

  it('commit edildi ama yanıtı kayboldu: çıktılar kalır, iş biter', async () => {
    const result = await run(job, area, { commit: 'lost' });
    expect(result).toMatchObject({ error: null, final: 2, staged: 0 });
  });

  it('kayıt durumu da okunamıyorsa çıktılar silinmez', async () => {
    const result = await run(job, area, { commit: 'lost', statusUnreadable: true });
    expect(result).toMatchObject({ error: null, final: 2, staged: 0 });
  });

  it('kaydı başka deneme bitirmişse çıktılar silinmez', async () => {
    const result = await run(job, area, { commit: 'ok', finishedElsewhere: true });
    expect(result.error).toBeNull();
    expect(result.final + result.staged).toBe(2);
  });

  it('gerçekten geri alındıysa çıktılar silinir ve iş yeniden denenir', async () => {
    const result = await run(job, area, { commit: 'rolledBack' });
    expect(result.error).toBeInstanceOf(SystemError);
    expect(result).toMatchObject({ final: 0, staged: 0, uploads: 1 });
  });
});
