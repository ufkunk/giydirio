// pg-boss iş adları (sözleşme 19.2; mimari 7.3). Adlar teknik addır, değişmez.
import { PgBoss } from 'pg-boss';
import {
  BOSS_MAINTENANCE_SEC,
  BOSS_SUPERVISE_SEC,
  POOL_SIZE,
  pgSessionOptions,
} from './constants.ts';

export const JOBS = {
  itemProcess: 'item.process',
  shareProcess: 'share.process',
  itemCutout: 'item.cutout',
  emailCode: 'email.code',
  emailAccount: 'email.account',
  emailAlert: 'email.alert',
  mediaPurge: 'media.purge',
  moderationAlerts: 'moderation.alerts',
  opsMeasure: 'ops.measure',
  cleanupHourly: 'cleanup.hourly',
  cleanupDaily: 'cleanup.daily',
  mediaReconcile: 'media.reconcile',
} as const;

export type JobName = (typeof JOBS)[keyof typeof JOBS];

export type BossRole = 'api' | 'worker' | 'cli';

/**
 * pg-boss örneği. Zamanlama ve bakım yalnız worker'da; worker havuzu sözleşme 19.2'deki oturum
 * ayarlarıyla açılır (Prisma havuzuyla aynı); bütün roller oturum saat dilimi UTC ile (Y1n K-3). API yalnız iş ekler (K4'ten itibaren). Sunucu komutu
 * (`cli`, K10 `queues delete`) pg-boss şemasını kurmaz/yükseltmez (`migrate: false`).
 */
export function createBoss(connectionString: string, role: BossRole): PgBoss {
  return new PgBoss({
    connectionString,
    max: role === 'cli' ? POOL_SIZE.cli : POOL_SIZE.boss,
    application_name: `kombin-boss-${role}`,
    schedule: role === 'worker',
    supervise: role === 'worker',
    superviseIntervalSeconds: BOSS_SUPERVISE_SEC,
    maintenanceIntervalSeconds: BOSS_MAINTENANCE_SEC,
    // Komut örnek kaydı yazmaz: `queues delete` canlı api/worker kaydını arar (K10 Ö-1).
    ...(role === 'cli' ? { migrate: false, registerInstance: false } : {}),
    options: pgSessionOptions(role),
  });
}
