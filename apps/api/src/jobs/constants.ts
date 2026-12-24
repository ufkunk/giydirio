// Worker zaman sabitleri (sözleşme 19.2 "Worker veritabanı ayarları", rev. 1.5 K-8; mimari 3.3).
// Değerler ortam değişkeni değil, kod sabitidir; değişmez koşullar test/jobs-constants.test.ts'te.

/** pg-boss iş süresi (`expireInSeconds`), fotoğraf ve kesik görüntü işleri. */
export const JOB_EXPIRE_SEC = 300;
/** Deneme son tarihi: deneme başı artırımından bu kadar sonra hiçbir şey yazılmaz. */
export const ATTEMPT_DEADLINE_SEC = 270;
/** Saatlik süpürmenin "denemesi bitmiştir" saydığı yaş: `JOB_EXPIRE_SEC` + 60 sn. */
export const SWEEP_ATTEMPT_AGE_SEC = JOB_EXPIRE_SEC + 60;

/** Worker'ın bütün veritabanı bağlantılarının oturum ayarları (Prisma havuzu ve pg-boss havuzu). */
export const STATEMENT_TIMEOUT_SEC = 60;
export const LOCK_TIMEOUT_SEC = 30;
export const IDLE_IN_TRANSACTION_TIMEOUT_SEC = 60;

/** `pg` bağlantı `options` dizesi (sunucuya bağlanırken gönderilen `-c` ayarları). */
export const WORKER_PG_SESSION_OPTIONS = [
  `-c statement_timeout=${STATEMENT_TIMEOUT_SEC * 1000}`,
  `-c lock_timeout=${LOCK_TIMEOUT_SEC * 1000}`,
  `-c idle_in_transaction_session_timeout=${IDLE_IN_TRANSACTION_TIMEOUT_SEC * 1000}`,
].join(' ');

/**
 * Bütün süreçlerin (api, worker, cli; Prisma ve pg-boss havuzları) oturum saat dilimi (Y1n K-3).
 * `current_date`, `::date` ve `date_trunc` gibi oturum saat dilimine bağlı ifadeler (ör. şema
 * `outfit_impressions` silmesi `local_date < current_date - 2`) sunucu/rol ayarından bağımsız UTC'de
 * hesaplanır. `timestamptz` karşılaştırmaları (`now() - interval ...`) zaten dilimden bağımsızdır.
 */
export const PG_SESSION_TIME_ZONE = 'UTC';
export const BASE_PG_SESSION_OPTIONS = `-c TimeZone=${PG_SESSION_TIME_ZONE}`;

/** Rolün `pg` bağlantı `options` dizesi: herkes UTC, worker ayrıca 19.2 zaman aşımları. */
export function pgSessionOptions(role: 'api' | 'worker' | 'cli'): string {
  return role === 'worker'
    ? `${BASE_PG_SESSION_OPTIONS} ${WORKER_PG_SESSION_OPTIONS}`
    : BASE_PG_SESSION_OPTIONS;
}

/** `SIGTERM`'de süren işlerin bitmesi için en çok bekleme (19.2; compose `stop_grace_period: 90s`). */
export const WORKER_SHUTDOWN_GRACE_MS = 75_000;

/** Havuz boyutları (mimari 3.2): Prisma API 10, worker 5; pg-boss 4. */
export const POOL_SIZE = { api: 10, worker: 5, cli: 2, boss: 4 } as const;
