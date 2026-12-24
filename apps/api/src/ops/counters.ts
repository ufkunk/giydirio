// Panel sayaçları (`ops_daily_counters`, şema 3.9; sözleşme 4.3): sunucu geneli, UTC günü, kişisel veri
// yok. Transaction içinden çağrılırsa aynı bağlantıdan yazılır (1.10 "Sayaçların iç sırası":
// `rate_limit_counters`'tan sonra, medya yazısından önce).
import { utcDay } from '../lib/clock.ts';
import type { CounterDb } from '../rate-limit/store.ts';

export const OPS_COUNTERS = {
  uploadFailedSystem: 'upload_failed_system',
  uploadFailedSweep: 'upload_failed_sweep',
  uploadFailedCrash: 'upload_failed_crash',
  uploadFailedCrashUser: 'upload_failed_crash_user',
  cleanupDone: 'cleanup_done',
  cleanupFailedDevice: 'cleanup_failed_device',
  cleanupFailedRejected: 'cleanup_failed_rejected',
  cleanupFailedQuota: 'cleanup_failed_quota',
  cleanupFailedTimeout: 'cleanup_failed_timeout',
  cleanupFailedCrash: 'cleanup_failed_crash',
  cleanupFailedCrashUser: 'cleanup_failed_crash_user',
  cleanupFailedSystem: 'cleanup_failed_system',
  /** 10.1: MET Norway tavanı dolu, istek servise gitmedi (`503 WEATHER_UNAVAILABLE`). */
  weatherUpstreamCapped: 'weather_upstream_capped',
} as const;

export type OpsCounterKey = (typeof OPS_COUNTERS)[keyof typeof OPS_COUNTERS];

export async function bumpOpsCounter(db: CounterDb, key: string, now: Date): Promise<void> {
  await db.$executeRaw`
    INSERT INTO ops_daily_counters (day, counter_key, count)
    VALUES (${utcDay(now)}::date, ${key}, 1)
    ON CONFLICT (day, counter_key) DO UPDATE SET count = ops_daily_counters.count + 1`;
}
