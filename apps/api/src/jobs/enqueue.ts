// İş ekleme arayüzü. API yalnız iş ekler (pg-boss `send`), işleri worker yürütür (mimari 1.2, 7.3).
// İki yol:
//   - `enqueue`: e-posta işleri (sözleşme 1.11). Yanıt kuyruğu beklemez; uçlar commit'ten sonra
//     çağırır, hata yalnız loglanır (iş verisi loglanmaz, e-posta işleri adres ve kod taşır).
//   - `enqueueInTx`: medya işleri (8.1 adım 9, 8.10 adım 8) ve işletim uyarısı e-postası (K8). İş satırı çağıranın Prisma
//     transaction'ında yazılır (pg-boss `db` seçeneği): kayıt ile iş birlikte commit edilir ya da
//     birlikte geri alınır; hata çağırana atılır (transaction geri alınır, uç `500`).
import type { PgBoss } from 'pg-boss';
import type { Tx } from '../db.ts';
import { JOBS, type JobName } from './queues.ts';

/** E-posta işlerinin verisi (sözleşme 19.2). */
export type EmailCodeJob = {
  to: string;
  code: string;
  purpose: 'EMAIL_VERIFY' | 'PASSWORD_RESET';
  /** Kayıt kaynaklı mı (günlük kayıt payına sayılır, mimari 4.5). */
  registration: boolean;
};

export type AccountNoticeKind = 'ALREADY_REGISTERED' | 'REGISTRATION_BLOCKED' | 'CODE_LOCKOUT';

export type EmailAccountJob = {
  to: string;
  kind: AccountNoticeKind;
  registration: boolean;
};

/** Öncelik 3: adres taşımaz, alıcının kimliği taşır; adres gönderimde okunur. */
export type EmailAlertJob =
  | { userId: string; kind: 'LOGIN_FAILURES' }
  /**
   * K8 işletim eşiği (mimari 3.5 "E-posta (yedek yol)"): alıcı sahiptir. `urgent` (disk %90, kota
   * %100) kotada öncelik 1 sınıfıyla ayrılır (19.2: %80'de durmaz). Yalnız eşik adı ve sayı taşır.
   */
  | { userId: string; kind: 'OPS_ALERT'; alertKey: string; value: number | null; urgent: boolean }
  /**
   * `moderation.alerts` (19.2): alıcının görebildiği açık kayıt sayısı (en çok 100) ve 20. saat
   * uyarısı içerip içermediği. İçerik yok.
   */
  | { userId: string; kind: 'MODERATION_CASES'; openCases: number; nearDeadline: boolean };

/** `item.process` / `item.cutout` (K5): yalnız parça kimliği. */
export type ItemJob = { itemId: string };

/** `share.process` (K7): yalnız paylaşım kimliği. */
export type ShareJob = { shareId: string };

export interface JobPayloads {
  [JOBS.emailCode]: EmailCodeJob;
  [JOBS.emailAccount]: EmailAccountJob;
  [JOBS.emailAlert]: EmailAlertJob;
  [JOBS.itemProcess]: ItemJob;
  [JOBS.itemCutout]: ItemJob;
  [JOBS.shareProcess]: ShareJob;
}

export type EnqueueableJob = keyof JobPayloads & JobName;

export interface EnqueueOptions {
  /** pg-boss `singletonKey` (8.10: `cutout:<parça kimliği>`). */
  singletonKey?: string;
}

/**
 * Transaction içinde gönderilebilen işler: medya ve `ops.measure`'ın sahip uyarısı (olay satırıyla
 * birlikte commit edilir; K8 inceleme K-5).
 */
export type TxJob =
  | typeof JOBS.itemProcess
  | typeof JOBS.itemCutout
  | typeof JOBS.shareProcess
  | typeof JOBS.emailAlert;

export interface JobQueue {
  enqueue<N extends EnqueueableJob>(name: N, data: JobPayloads[N], options?: EnqueueOptions): void;
  /** İşi verilen transaction'da ekler; hata atarsa transaction geri alınmalıdır. */
  enqueueInTx<N extends TxJob>(
    tx: Tx,
    name: N,
    data: JobPayloads[N],
    options?: EnqueueOptions,
  ): Promise<void>;
}

/** pg-boss `IDatabase`: SQL'i Prisma transaction bağlantısında çalıştırır. */
function txDatabase(tx: Tx) {
  return {
    async executeSql(text: string, values: unknown[] = []) {
      const rows = await tx.$queryRawUnsafe<unknown[]>(text, ...values);
      return { rows };
    },
  };
}

/** pg-boss ile kuyruk. Öncelik değerleri mimari 4.5 (büyük sayı önce). */
export const JOB_PRIORITY: Readonly<Record<EnqueueableJob, number>> = {
  [JOBS.emailCode]: 3,
  [JOBS.emailAccount]: 2,
  [JOBS.emailAlert]: 1,
  [JOBS.itemProcess]: 0,
  [JOBS.itemCutout]: 0,
  [JOBS.shareProcess]: 0,
};

export function createBossQueue(
  boss: PgBoss,
  onError: (job: string, err: unknown) => void,
): JobQueue {
  return {
    enqueue(name, data, options = {}) {
      boss
        .send(name, data as object, {
          priority: JOB_PRIORITY[name],
          ...(options.singletonKey ? { singletonKey: options.singletonKey } : {}),
        })
        .catch((err: unknown) => onError(name, err));
    },
    async enqueueInTx(tx, name, data, options = {}) {
      // `exclusive` kuyrukta aynı `singletonKey`'li bekleyen/etkin iş varsa satır eklenmez (null döner);
      // bu beklenen sonuçtur (8.10 "aynı parça için tek iş").
      await boss.send(name, data as object, {
        priority: JOB_PRIORITY[name],
        ...(options.singletonKey ? { singletonKey: options.singletonKey } : {}),
        db: txDatabase(tx),
      });
    },
  };
}

/** Testler için: eklenen işleri bellekte tutar (kodlar testte okunabilir). */
export class MemoryJobQueue implements JobQueue {
  readonly jobs: {
    name: EnqueueableJob;
    data: JobPayloads[EnqueueableJob];
    options: EnqueueOptions;
  }[] = [];

  enqueue<N extends EnqueueableJob>(
    name: N,
    data: JobPayloads[N],
    options: EnqueueOptions = {},
  ): void {
    this.jobs.push({ name, data, options });
  }

  /** Test kancası: verilirse `enqueueInTx` bu hatayı atar (transaction geri alınmalı). */
  failNextTxEnqueue: Error | null = null;

  enqueueInTx<N extends TxJob>(
    _tx: Tx,
    name: N,
    data: JobPayloads[N],
    options: EnqueueOptions = {},
  ): Promise<void> {
    const err = this.failNextTxEnqueue;
    if (err) {
      this.failNextTxEnqueue = null;
      return Promise.reject(err);
    }
    // pg-boss `exclusive` ile aynı: aynı anahtarlı bekleyen iş varken yenisi eklenmez.
    if (
      options.singletonKey &&
      this.jobs.some((j) => j.name === name && j.options.singletonKey === options.singletonKey)
    ) {
      return Promise.resolve();
    }
    this.jobs.push({ name, data, options });
    return Promise.resolve();
  }

  /** Belirli bir adrese giden son kod e-postası. */
  lastCode(to: string, purpose?: EmailCodeJob['purpose']): string | null {
    for (let i = this.jobs.length - 1; i >= 0; i--) {
      const job = this.jobs[i]!;
      if (job.name !== JOBS.emailCode) continue;
      const data = job.data as EmailCodeJob;
      if (data.to === to && (purpose === undefined || data.purpose === purpose)) return data.code;
    }
    return null;
  }

  of<N extends EnqueueableJob>(name: N): JobPayloads[N][] {
    return this.jobs.filter((j) => j.name === name).map((j) => j.data as JobPayloads[N]);
  }

  clear(): void {
    this.jobs.length = 0;
  }
}
