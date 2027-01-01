// İş kaydı iskeleti: her iş tek bir tanımla (kuyruk ayarı, zamanlama, eşzamanlılık, işleyici) kayıt
// olur. K3'te yalnız `cleanup.hourly`'nin K3'e ait parçaları var; diğer işler ilgili adımda eklenir
// (19.2: item.process/share.process/item.cutout K5, email.* K4, media.* K5, moderation.alerts,
// ops.measure, cleanup.daily, media.reconcile K8).
import type { Job, PgBoss, Queue } from 'pg-boss';
import type { JobName } from './queues.ts';

export interface JobLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/** Kayıt başına yalıtılan döngüde yakalanan hatayı alır (kimlik verilmez). */
export type OnRecordError = (err: unknown) => void;

export interface JobDefinition<T extends object = object> {
  name: JobName;
  queue: Omit<Queue, 'name'>;
  /** Cron ifadesi (UTC). Verilirse iş zamanlanır. */
  cron?: string;
  /** Bu süreçte aynı anda çalışan iş sayısı. */
  localConcurrency?: number;
  handler(job: Job<T>): Promise<void>;
}

/**
 * Kuyruğu yoksa oluşturur, varsa ayarlarını koddakine eşitler (K4 inceleme küçük 5: `createQueue`
 * var olan kuyruğun ayarını değiştirmez; saklama süresi gibi değişiklikler yayında etkisiz kalırdı).
 * Kuruluştan sonra değişmeyen ayarlar (`policy`, `partition`) ve `heartbeatSeconds` güncellemeye girmez.
 * Kugisaki K5 K-4: var olan kuyruğun `policy`/`partition`'ı koddakinden farklıysa açılış **hata verir**
 * (sessizce eski ilkeyle çalışılmaz; ör. `exclusive` olmayan `item.cutout` aynı parçaya iki iş alırdı).
 * Düzeltme yayın adımıdır: kuyruk boşken silinip yeniden kurulur (deploy.md, Megumi).
 */
export class QueuePolicyMismatch extends Error {
  constructor(
    readonly queue: string,
    readonly field: 'policy' | 'partition',
    readonly expected: string,
    readonly actual: string,
  ) {
    super(`Kuyruk ${queue}: ${field} beklenen ${expected}, veritabanında ${actual}`);
    this.name = 'QueuePolicyMismatch';
  }
}

export async function ensureQueue(
  boss: Pick<PgBoss, 'getQueue' | 'createQueue' | 'updateQueue'>,
  name: string,
  queue: Omit<Queue, 'name'>,
): Promise<'created' | 'updated'> {
  const existing = await boss.getQueue(name);
  if (!existing) {
    await boss.createQueue(name, queue);
    return 'created';
  }
  // pg-boss varsayılanları: policy 'standard', partition false.
  const expectedPolicy = queue.policy ?? 'standard';
  const actualPolicy = existing.policy ?? 'standard';
  if (expectedPolicy !== actualPolicy) {
    throw new QueuePolicyMismatch(name, 'policy', expectedPolicy, actualPolicy);
  }
  const expectedPartition = queue.partition ?? false;
  const actualPartition = existing.partition ?? false;
  if (expectedPartition !== actualPartition) {
    throw new QueuePolicyMismatch(
      name,
      'partition',
      String(expectedPartition),
      String(actualPartition),
    );
  }
  const { policy, partition, heartbeatSeconds, ...updatable } = queue;
  void policy;
  void partition;
  void heartbeatSeconds;
  if (Object.keys(updatable).length > 0) await boss.updateQueue(name, updatable);
  return 'updated';
}

/** Kuyrukları oluşturur veya ayarlarını günceller, zamanlamaları yazar ve işleyicileri bağlar. */
export async function registerJobs(
  boss: PgBoss,
  definitions: readonly JobDefinition[],
  log: JobLogger,
): Promise<void> {
  for (const def of definitions) {
    await ensureQueue(boss, def.name, def.queue);
    if (def.cron) await boss.schedule(def.name, def.cron, null, { tz: 'UTC' });
    await boss.work<object>(
      def.name,
      { batchSize: 1, localConcurrency: def.localConcurrency ?? 1 },
      async (jobs) => {
        for (const job of jobs) {
          const started = Date.now();
          try {
            await def.handler(job);
            log.info({ job: def.name, ms: Date.now() - started }, 'İş bitti');
          } catch (err) {
            // İş verisi loglanmaz (e-posta işleri adres taşır, 19.2).
            log.error({ job: def.name, err: { name: (err as Error).name } }, 'İş başarısız');
            throw err;
          }
        }
      },
    );
  }
}
