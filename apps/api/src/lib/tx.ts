// Transaction yardımcısı (sözleşme 1.10): `40P01` (deadlock) ve `40001` (serialization) hatalarında en
// çok 2 kez yeniden denenir; yine olmazsa hata yukarı gider (`500 INTERNAL_ERROR`).
import { dbErrorSummary, type PrismaClient, type Tx } from '../db.ts';

export const TX_RETRY_SQLSTATES = new Set(['40P01', '40001']);
export const TX_MAX_RETRIES = 2;

export async function withTx<T>(prisma: PrismaClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(fn, { timeout: 15_000, maxWait: 10_000 });
    } catch (err) {
      const sqlstate = dbErrorSummary(err)?.sqlstate;
      if (attempt < TX_MAX_RETRIES && sqlstate && TX_RETRY_SQLSTATES.has(sqlstate)) continue;
      throw err;
    }
  }
}
