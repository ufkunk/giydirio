// Günlük e-posta kotası (mimari 4.5; şema 3.2 `email_daily_usage`). Gün `KOMBIN_EMAIL_DAY_TZ`
// saat dilimindedir. Ayırma koşullu `UPDATE` ile yapılır: aynı anda çalışan işler kotayı aşamaz.
import { todayIn } from '../auth/dates.ts';
import type { PrismaClient, Tx } from '../db.ts';

type Db = PrismaClient | Tx;

/** Kayıt kaynaklı e-postaların payı: kotanın %50'si (mimari 4.5). */
export const REGISTRATION_SHARE = 0.5;
/** Öncelik 2 ve 3 bu oranda o gün durur. */
export const LOW_PRIORITY_STOP = 0.8;
/** Sıkı mod tetiği: kayıt payının yarısı (mimari 4.3). */
export const STRICT_MODE_SHARE = REGISTRATION_SHARE / 2;

/** `YYYY-MM-DD`, verilen saat dilimindeki takvim günü. */
export function dayIn(timeZone: string, now: Date): string {
  return todayIn(timeZone, now);
}

export interface QuotaConfig {
  emailDailyLimit: number;
  emailDayTz: string;
}

export function registrationShareLimit(config: QuotaConfig): number {
  return Math.floor(config.emailDailyLimit * REGISTRATION_SHARE);
}

export async function dailyUsage(
  db: Db,
  config: QuotaConfig,
  now: Date,
): Promise<{ total: number; registration: number }> {
  const [row] = await db.$queryRaw<{ total_count: number; registration_count: number }[]>`
    SELECT total_count, registration_count FROM email_daily_usage
     WHERE day = ${dayIn(config.emailDayTz, now)}::date`;
  return { total: row?.total_count ?? 0, registration: row?.registration_count ?? 0 };
}

export type EmailPriorityClass = 'code' | 'account' | 'alert';

/**
 * Bir e-posta için kotadan yer ayırır. Kod e-postaları kotanın tamamını, öncelik 2/3 %80'ini
 * kullanabilir; kayıt kaynaklı olanlar ayrıca kayıt payına sığmalıdır. Yer yoksa `false`.
 */
export async function reserveEmail(
  db: Db,
  config: QuotaConfig,
  now: Date,
  kind: { priority: EmailPriorityClass; registration: boolean },
): Promise<boolean> {
  const day = dayIn(config.emailDayTz, now);
  const cap =
    kind.priority === 'code'
      ? config.emailDailyLimit
      : Math.floor(config.emailDailyLimit * LOW_PRIORITY_STOP);
  // Kayıt dışı e-postada pay koşulu devre dışıdır (`reg = 0`); parametre yine `integer` aralığında kalmalı.
  const regCap = kind.registration ? registrationShareLimit(config) : config.emailDailyLimit;
  const reg = kind.registration ? 1 : 0;
  await db.$executeRaw`
    INSERT INTO email_daily_usage (day, total_count, registration_count, updated_at)
    VALUES (${day}::date, 0, 0, ${now}) ON CONFLICT (day) DO NOTHING`;
  const updated = await db.$executeRaw`
    UPDATE email_daily_usage
       SET total_count = total_count + 1,
           registration_count = registration_count + ${reg},
           updated_at = ${now}
     WHERE day = ${day}::date AND total_count < ${cap}
       AND (${reg} = 0 OR registration_count < ${regCap})`;
  return updated > 0;
}

/** Sağlayıcı günlük sınır nedeniyle reddetti: o günün sayacı sınıra çekilir (mimari 4.5, A-9). */
export async function markDailyLimitReached(db: Db, config: QuotaConfig, now: Date): Promise<void> {
  await db.$executeRaw`
    UPDATE email_daily_usage SET total_count = GREATEST(total_count, ${config.emailDailyLimit}),
           updated_at = ${now}
     WHERE day = ${dayIn(config.emailDayTz, now)}::date`;
}
