// A29 Ö-1: `createBoss`'un bakım aralığı gerçek pg-boss kodunda etkili mi (veritabanısız). pg-boss'un
// kendisi çalışır; yalnız veritabanı bağlantısı sahtedir ve gönderilen SQL'i kaydeder.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as PgBossModule from 'pg-boss';

const seen = vi.hoisted(() => ({
  options: [] as Record<string, unknown>[],
  sql: [] as string[],
}));

vi.mock('pg-boss', async (importOriginal) => {
  const real = await importOriginal<typeof PgBossModule>();
  const db = {
    executeSql: async (text: string) => {
      seen.sql.push(text);
      // Kuyruk listesi: tek kuyruk. Diğer sorgular boş döner (bakım sırası alınmadı sayılır).
      const isQueueList = /^\s*SELECT/i.test(text) && text.includes('as "deleteAfterSeconds"');
      return { rows: isQueueList ? [{ name: 'email.code', table: 'job_common' }] : [] };
    },
  };
  return {
    ...real,
    PgBoss: class extends real.PgBoss {
      constructor(options: PgBossModule.ConstructorOptions) {
        seen.options.push({ ...options });
        super({ ...options, db });
      }
    },
  };
});

const { createBoss } = await import('../src/jobs/queues.ts');

describe('pg-boss bakım aralığı (A29 Ö-1)', () => {
  beforeEach(() => {
    seen.options.length = 0;
    seen.sql.length = 0;
  });

  it('bakım sorgusu 300 sn aralıkla çalışır (pg-boss varsayılanı 86.400 sn değil)', async () => {
    const boss = createBoss('postgres://yok/yok', 'worker');
    await boss.supervise('email.code');
    const claims = seen.sql.filter((text) => /SET maintain_on = \S*job_now\(\)/.test(text));
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatch(/>= 300\s/);
  });

  it('bakım yalnız worker rolünde kendiliğinden çalışır', () => {
    for (const role of ['worker', 'api', 'cli'] as const) createBoss('postgres://yok/yok', role);
    expect(seen.options.map((o) => o['supervise'])).toEqual([true, false, false]);
    expect(seen.options[0]).toMatchObject({
      superviseIntervalSeconds: 60,
      maintenanceIntervalSeconds: 300,
    });
  });
});
