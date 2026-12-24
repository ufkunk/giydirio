// Saat soyutlaması: testler zamanı elle ilerletebilsin (sözleşme 1.11 testleri "saat test ayarıyla").
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** UTC takvim günü `YYYY-MM-DD` (şema `ops_daily_counters.day`, `rate_limit_counters` gün penceresi). */
export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}
