// Y1n K-3: bütün rollerin veritabanı oturumu sunucu/rol ayarından bağımsız UTC saat dilimiyle açılır
// (Prisma ve pg-boss havuzları). `current_date` gibi dilime bağlı ifadeler bu yüzden UTC günüdür.
import { expect, it } from 'vitest';
import { createPrisma, type DbRole } from '../src/db.ts';
import { createBoss } from '../src/jobs/queues.ts';
import { describeDb, testDatabaseUrl } from './helpers.ts';

const ROLES: DbRole[] = ['api', 'worker', 'cli'];

describeDb('veritabanı oturum saat dilimi (Postgres)', () => {
  for (const role of ROLES) {
    it(`Prisma ${role} bağlantısı TimeZone=UTC ile açılır; current_date UTC günüdür`, async () => {
      const prisma = createPrisma(testDatabaseUrl!, role);
      try {
        const [row] = await prisma.$queryRaw<{ tz: string; same_day: boolean }[]>`
          SELECT current_setting('TimeZone') AS tz,
                 current_date = (now() AT TIME ZONE 'UTC')::date AS same_day`;
        expect(row).toEqual({ tz: 'UTC', same_day: true });
      } finally {
        await prisma.$disconnect();
      }
    });
  }

  it('pg-boss havuzu (api ve worker) TimeZone=UTC ile açılır', async () => {
    for (const role of ['api', 'worker'] as const) {
      const boss = createBoss(testDatabaseUrl!, role);
      boss.on('error', () => {});
      await boss.start();
      try {
        const { rows } = await boss.getDb().executeSql('SHOW TimeZone');
        expect(rows[0]).toEqual({ TimeZone: 'UTC' });
      } finally {
        await boss.stop({ graceful: false });
      }
    }
  });
});
