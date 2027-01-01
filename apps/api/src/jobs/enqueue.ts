// İş ekleme arayüzü. API yalnız iş ekler (pg-boss `send`), işleri worker yürütür (mimari 1.2, 7.3).
// İki yol:
//   - `enqueue`: e-posta işleri (sözleşme 1.11). Yanıt kuyruğu beklemez; uçlar commit'ten sonra
//     çağırır, hata yalnız loglanır (iş verisi loglanmaz, e-posta işleri adres ve kod taşır).
//   - `enqueueInTx`: medya işleri (8.1 adım 9, 8.10 adım 8) ve işletim uyarısı e-postası (K8). İş satırı çağıranın Prisma
//     transaction'ında yazılır (pg-boss `db` seçeneği): kayıt ile iş birlikte commit edilir ya da
//     birlikte geri alınır; hata çağırana atılır (transaction geri alınır, uç `500`).
import type { PgBoss } from 'pg-boss';
import type { PrismaClient, Tx } from '../db.ts';
import { JOBS, type JobName } from './queues.ts';

/** E-posta işlerinin verisi (sözleşme 19.2). */
export type EmailCodeJob = {
  to: string;
  code: string;
  /** Kodun bitiş anı (`verification_codes.expires_at`, ISO 8601); geçtiyse e-posta gönderilmez. */
  codeExpiresAt: string;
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
 * Transaction içinde gönderilebilen işler: medya ve sahibin işletim uyarısı (`ops/alerts.ts`; olay
 * satırıyla birlikte commit edilir; K8 inceleme K-5).
 */
export type TxJob =
  | typeof JOBS.itemProcess
  | typeof JOBS.itemCutout
  | typeof JOBS.shareProcess
  | typeof JOBS.emailAlert;

/** Deneme sayacı olan medya işleri (parça, kesik görüntü, paylaşım). */
export type AttemptJob =
  typeof JOBS.itemProcess | typeof JOBS.itemCutout | typeof JOBS.shareProcess;

export interface JobQueue {
  enqueue<N extends EnqueueableJob>(name: N, data: JobPayloads[N], options?: EnqueueOptions): void;
  /** İşi verilen transaction'da ekler; hata atarsa transaction geri alınmalıdır. */
  enqueueInTx<N extends TxJob>(
    tx: Tx,
    name: N,
    data: JobPayloads[N],
    options?: EnqueueOptions,
  ): Promise<void>;
  /**
   * Kaydı silinen işe, iş o an `active` ise silen kişinin kimliğini yazar (8.8 "Çökmüş kaydın
   * silinmesi"). `false`: etkin iş yok, yani süren bir deneme olamaz.
   */
  markDeletedInTx(tx: Tx, name: AttemptJob, recordId: string, ownerId: string): Promise<boolean>;
  /**
   * `active` işin işaretindeki kişiyi okur ve işareti kaldırır; yoksa `null`. Çökme sayılırken (iki kez
   * sayılmasın) ve deneme kontrollü bitince (hiç sayılmasın, kimlik kalmasın) kullanılır.
   */
  takeDeletedOwner(tx: Tx, name: AttemptJob, recordId: string): Promise<string | null>;
  /** Kişinin silinmiş ama denemesinin sonucu henüz belli olmayan kayıt sayısı (20 sınırına girer). */
  countUnsettledDeletions(db: PrismaClient | Tx, ownerId: string): Promise<number>;
}

const RECORD_KEY: Readonly<Record<AttemptJob, 'itemId' | 'shareId'>> = {
  [JOBS.itemProcess]: 'itemId',
  [JOBS.itemCutout]: 'itemId',
  [JOBS.shareProcess]: 'shareId',
};
const ATTEMPT_JOBS = Object.keys(RECORD_KEY) as AttemptJob[];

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
    // İşaret iş verisinde durur: pg-boss süresi dolan işi yeniden denerken `data`'yı aynen taşır.
    async markDeletedInTx(tx, name, recordId, ownerId) {
      const marked = await tx.$executeRaw`
        UPDATE pgboss.job
           SET data = data || jsonb_build_object('deletedOwnerId', ${ownerId}::text)
         WHERE name = ${name} AND state = 'active'
           AND data->>${RECORD_KEY[name]}::text = ${recordId}`;
      return marked > 0;
    },
    async takeDeletedOwner(tx, name, recordId) {
      const [job] = await tx.$queryRaw<{ id: string; owner: string }[]>`
        SELECT id, data->>'deletedOwnerId' AS owner FROM pgboss.job
         WHERE name = ${name} AND state = 'active'
           AND data->>${RECORD_KEY[name]}::text = ${recordId}
           AND data->>'deletedOwnerId' IS NOT NULL
         LIMIT 1 FOR UPDATE`;
      if (!job) return null;
      await tx.$executeRaw`
        UPDATE pgboss.job SET data = data - 'deletedOwnerId'::text
         WHERE name = ${name} AND id = ${job.id}::uuid`;
      return job.owner;
    },
    async countUnsettledDeletions(db, ownerId) {
      const [row] = await db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pgboss.job
         WHERE name = ANY(${ATTEMPT_JOBS}::text[]) AND state IN ('active', 'retry')
           AND data->>'deletedOwnerId' = ${ownerId}`;
      return row?.n ?? 0;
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

  /**
   * Test: alınmış ve sonuçlanmamış işler (pg-boss `active` / `retry`); `owner` silen kişinin işareti.
   * İşaret pg-boss'taki gibi iki durumda da korunur ama yalnız `active` iken yazılır ve okunur.
   */
  private readonly unsettled = new Map<
    string,
    { state: 'active' | 'retry'; owner: string | null }
  >();

  /** İş alındı (ilk kez veya yeniden denemede). */
  setActive(name: AttemptJob, recordId: string): void {
    const key = `${name}:${recordId}`;
    this.unsettled.set(key, { state: 'active', owner: this.unsettled.get(key)?.owner ?? null });
  }

  /** Deneme hatayla bitti, iş yeniden denenecek. */
  setRetry(name: AttemptJob, recordId: string): void {
    const job = this.unsettled.get(`${name}:${recordId}`);
    if (job) job.state = 'retry';
  }

  /** İş tamamlandı veya denemeleri tükendi. */
  settle(name: AttemptJob, recordId: string): void {
    this.unsettled.delete(`${name}:${recordId}`);
  }

  private activeJob(name: AttemptJob, recordId: string) {
    const job = this.unsettled.get(`${name}:${recordId}`);
    return job?.state === 'active' ? job : null;
  }

  markDeletedInTx(_tx: Tx, name: AttemptJob, recordId: string, ownerId: string): Promise<boolean> {
    const job = this.activeJob(name, recordId);
    if (job) job.owner = ownerId;
    return Promise.resolve(job !== null);
  }

  takeDeletedOwner(_tx: Tx, name: AttemptJob, recordId: string): Promise<string | null> {
    const job = this.activeJob(name, recordId);
    const owner = job?.owner ?? null;
    if (job) job.owner = null;
    return Promise.resolve(owner);
  }

  countUnsettledDeletions(_db: PrismaClient | Tx, ownerId: string): Promise<number> {
    const marked = [...this.unsettled.values()].filter((job) => job.owner === ownerId);
    return Promise.resolve(marked.length);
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
