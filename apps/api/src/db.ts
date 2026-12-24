import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from './generated/prisma/client.ts';
import { POOL_SIZE, pgSessionOptions } from './jobs/constants.ts';

export { Prisma, PrismaClient };

/** Interactive transaction içindeki istemci. */
export type Tx = Prisma.TransactionClient;

/** Bağlantının hangi süreçte açıldığı: havuz boyutu ve oturum ayarları buna göre seçilir. */
export type DbRole = 'api' | 'worker' | 'cli';

/** Bağlantı kurulamazsa beklemeden hata (sağlık ucu ve açılış asılı kalmasın). */
export const DB_CONNECT_TIMEOUT_MS = 5000;

/**
 * Prisma 7 istemcisini `@prisma/adapter-pg` ile kurar; bağlantı ilk sorguda açılır. Adres yalnız
 * ortam değişkeninden gelir. Bütün roller oturum saat dilimi `UTC` ile açılır (Y1n K-3); worker
 * bağlantıları ayrıca sözleşme 19.2'deki oturum ayarlarıyla (`statement_timeout` 60 sn,
 * `lock_timeout` 30 sn, `idle_in_transaction_session_timeout` 60 sn) açılır.
 */
export function createPrisma(databaseUrl: string, role: DbRole): PrismaClient {
  const adapter = new PrismaPg({
    connectionString: databaseUrl,
    max: POOL_SIZE[role],
    connectionTimeoutMillis: DB_CONNECT_TIMEOUT_MS,
    application_name: `kombin-${role}`,
    options: pgSessionOptions(role),
  });
  return new PrismaClient({ adapter });
}

/**
 * Loglanabilir veritabanı hata özeti: yalnız Prisma kodu ve SQLSTATE. PG `detail` (satırın değerleri),
 * mesaj ve Prisma `meta` dönmez (sözleşme 1.12: log satırında kişisel veri yok). Veritabanı hatası
 * değilse `null`.
 */
export function dbErrorSummary(
  err: unknown,
): { prismaCode: string; sqlstate: string | null } | null {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return null;
  const cause = (
    err.meta as { driverAdapterError?: { cause?: { originalCode?: unknown } } } | undefined
  )?.driverAdapterError?.cause;
  const sqlstate = typeof cause?.originalCode === 'string' ? cause.originalCode : null;
  return { prismaCode: err.code, sqlstate };
}

/**
 * K2 (inceleme): bilinen istek hatası dışındaki Prisma hataları (doğrulama, bilinmeyen istek, başlatma,
 * panik). Mesajları sorgu argümanlarını (değerleri) içerebilir; yalnız sınıf adı loglanır.
 */
export function prismaErrorKind(err: unknown): string | null {
  if (
    err instanceof Prisma.PrismaClientValidationError ||
    err instanceof Prisma.PrismaClientUnknownRequestError ||
    err instanceof Prisma.PrismaClientInitializationError ||
    err instanceof Prisma.PrismaClientRustPanicError
  ) {
    return err.name;
  }
  return null;
}
