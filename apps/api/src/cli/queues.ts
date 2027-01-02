// `queues` komutu (sözleşme 19.1, rev. 1.12.8; deploy.md 14.2 `QueuePolicyMismatch`):
//   queues list          → koddaki kuyruklar, veritabanındaki ilke ve bekleyen/süren iş sayısı
//   queues delete <ad>   → kuyruğu pg-boss `deleteQueue` ile siler; yeni sürüm açılışta yeniden kurar
//
// Silme yalnız şu koşullarda yapılır (biri tutmazsa hiçbir şey silinmez, çıkış 1):
//   1. Ad koddaki kuyruk listesindedir (`JOBS`); bilinmeyen ad kullanım hatasıdır (çıkış 2). Karar
//      (K10): yalnız **kodda tanımlı** kuyruklar silinebilir. Bu komutun tek kullanımı ilke/bölüm
//      uyuşmazlığıdır (kuyruk hâlâ kullanılıyor, yeni ilkeyle yeniden kurulacak). Artık kullanılmayan
//      bir kuyruğu silmek gerekirse adı burada `RETIRED_QUEUES`'a bilerek eklenir; yazım hatası
//      başka bir pg-boss kuyruğunu (ör. başka bir uygulamanınkini) silemez.
//   2. Kombin api/worker çalışmıyor. İki denetim (Kugisaki K10 Ö-1): (a) veritabanı bağlantısı yok
//      (`pg_stat_activity`, `application_name` `kombin-api`, `kombin-worker`, `kombin-boss-api`,
//      `kombin-boss-worker`); (b) pg-boss'un örnek kaydında (`pgboss.instance`) son sinyali yakın
//      (`stopped_on IS NULL` ve `heartbeat_on` son 3 sinyal süresi içinde) `kombin-boss-api` /
//      `kombin-boss-worker` kaydı yok. (a) tek başına yetmez: boştaki api'nin `pg` havuzu bağlantıyı
//      10 sn sonra kapatır, çalışan api görünmez olur. Öldürülen süreç kaydını kapatamaz; o kayıt en
//      geç 3 sinyal süresi (~90 sn) sonra engellemez. Çalışan api yeni iş ekleyebilir, worker iş
//      alabilir; denetimle silme arasında iş eklenmesin. Komut bu yüzden
//      `docker compose run --rm --no-deps -T kombin-api ...` ile koşulur (exec değil); kendi pg-boss
//      örneği kayıt yazmaz (`registerInstance: false`).
//   3. Kuyrukta `created`, `retry` veya `active` durumunda iş yoktur. Tamamlanmış/başarısız iş
//      geçmişi silinir (pg-boss davranışı).
// Komut veritabanı şemasını değiştirmez (pg-boss `migrate: false`), zamanlama ve bakım çalıştırmaz.
import type { PrismaClient } from '../db.ts';
import { JOBS } from '../jobs/queues.ts';

/** Kodda tanımlı kuyruklar (sözleşme 19.2). */
export const KNOWN_QUEUES: readonly string[] = Object.values(JOBS);

/**
 * Kodda artık kullanılmayan ama veritabanında kalmış olabilecek kuyruklar. Bugün boş: hiçbir kuyruk
 * kaldırılmadı. Bir kuyruk kaldırıldığında adı buraya eklenir (silinebilsin diye).
 */
export const RETIRED_QUEUES: readonly string[] = [];

/** Bağlantısı varken silmeyi engelleyen süreçler (`db.ts` ve `jobs/queues.ts` ile aynı adlar). */
export const BLOCKING_APPLICATIONS = [
  'kombin-api',
  'kombin-worker',
  'kombin-boss-api',
  'kombin-boss-worker',
] as const;

const PENDING_STATES = ['created', 'retry', 'active'] as const;

export class QueuesCommandError extends Error {
  constructor(
    message: string,
    /** 2: kullanım hatası, 1: koşul tutmadı veya işlem hatası. */
    readonly exitCode: 1 | 2 = 1,
  ) {
    super(message);
    this.name = 'QueuesCommandError';
  }
}

/** Komutun kullandığı pg-boss yüzeyi (testler sahte verebilir). */
export interface QueueAdmin {
  start(): Promise<unknown>;
  stop(options?: { graceful?: boolean }): Promise<void>;
  on?(event: 'error', listener: (err: Error) => void): unknown;
  getQueue(name: string): Promise<{ policy?: string; partition?: boolean } | null>;
  deleteQueue(name: string): Promise<void>;
}

export interface QueuesDeps {
  prisma: PrismaClient;
  /** pg-boss örneği; yalnız gerektiğinde (silme) kurulur. */
  createBoss(): QueueAdmin;
  /** Bağlı Kombin api/worker süreçleri (`application_name` → bağlantı sayısı). Testler sahte verir. */
  findBlockingConnections?(): Promise<Map<string, number>>;
  /** Canlı pg-boss örnekleri (`application_name` → kayıt sayısı). Testler sahte verir. */
  findLiveInstances?(): Promise<Map<string, number>>;
}

/** pg-boss örnek kaydı engelleyen adlar (yalnız pg-boss bağlantıları kayıt yazar). */
export const BLOCKING_INSTANCES = ['kombin-boss-api', 'kombin-boss-worker'] as const;

/** pg-boss'un "örnek sustu" eşiği (`plans.INSTANCE_QUIET_BEATS`, 12.x): sinyal süresinin 3 katı. */
const INSTANCE_QUIET_BEATS = 3;

async function defaultLiveInstances(prisma: PrismaClient): Promise<Map<string, number>> {
  const [table] = await prisma.$queryRaw<{ ok: boolean }[]>`
    SELECT to_regclass('pgboss.instance') IS NOT NULL AS ok`;
  if (table?.ok !== true) return new Map();
  const rows = await prisma.$queryRaw<{ app: string; n: number }[]>`
    SELECT application_name AS app, count(*)::int AS n
      FROM pgboss.instance
     WHERE stopped_on IS NULL
       AND heartbeat_on >= now() - make_interval(secs => heartbeat_seconds * ${INSTANCE_QUIET_BEATS})
       AND application_name = ANY(${[...BLOCKING_INSTANCES]}::text[])
     GROUP BY application_name
     ORDER BY application_name`;
  return new Map(rows.map((r) => [r.app, r.n]));
}

const USAGE = 'Kullanım: queues list | queues delete <kuyruk adı>';

export type QueuesArgs = { action: 'list' } | { action: 'delete'; name: string };

/** Argümanları ayrıştırır; bilinmeyen kuyruk adı kullanım hatasıdır (veritabanına bağlanmadan). */
export function parseQueuesArgs(args: readonly string[]): QueuesArgs {
  const [action, ...rest] = args;
  if (action === 'list' && rest.length === 0) return { action: 'list' };
  if (action === 'delete' && rest.length === 1) {
    const name = rest[0]!;
    if (!KNOWN_QUEUES.includes(name) && !RETIRED_QUEUES.includes(name)) {
      throw new QueuesCommandError(
        `Bilinmeyen kuyruk: ${printable(name)} (silinebilenler: ${[...KNOWN_QUEUES, ...RETIRED_QUEUES].join(', ')})`,
        2,
      );
    }
    return { action: 'delete', name };
  }
  throw new QueuesCommandError(USAGE, 2);
}

/** Terminale yazılan kullanıcı girdisi: denetim karakterleri ve aşırı uzunluk atılır. */
function printable(value: string): string {
  const clean = value.replace(/[^\x20-\x7e]/g, '?');
  return clean.length > 64 ? `${clean.slice(0, 64)}…` : clean;
}

async function defaultBlockingConnections(prisma: PrismaClient): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ app: string; n: number }[]>`
    SELECT application_name AS app, count(*)::int AS n
      FROM pg_stat_activity
     WHERE datname = current_database()
       AND pid <> pg_backend_pid()
       AND application_name = ANY(${[...BLOCKING_APPLICATIONS]}::text[])
     GROUP BY application_name
     ORDER BY application_name`;
  return new Map(rows.map((r) => [r.app, r.n]));
}

/** `pgboss.job` (bölümlü üst tablo; bütün kuyruk tablolarını kapsar) üzerinden bekleyen/süren işler. */
async function pendingJobs(prisma: PrismaClient, name: string): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ state: string; n: number }[]>`
    SELECT state::text AS state, count(*)::int AS n
      FROM pgboss.job
     WHERE name = ${name} AND state::text = ANY(${[...PENDING_STATES]}::text[])
     GROUP BY 1
     ORDER BY 1`;
  return new Map(rows.map((r) => [r.state, r.n]));
}

async function pgbossInstalled(prisma: PrismaClient): Promise<boolean> {
  const [row] = await prisma.$queryRaw<{ ok: boolean }[]>`
    SELECT to_regclass('pgboss.job') IS NOT NULL AND to_regclass('pgboss.queue') IS NOT NULL AS ok`;
  return row?.ok === true;
}

function describeCounts(counts: Map<string, number>): string {
  return [...counts].map(([k, n]) => `${k} ${n}`).join(', ');
}

async function list(deps: QueuesDeps): Promise<string[]> {
  if (!(await pgbossInstalled(deps.prisma))) {
    return ['pg-boss şeması yok (api/worker henüz hiç başlamadı)'];
  }
  const rows = await deps.prisma.$queryRaw<
    { name: string; policy: string | null; partition: boolean | null }[]
  >`SELECT name, policy, partition FROM pgboss.queue ORDER BY name`;
  const inDb = new Map(rows.map((r) => [r.name, r]));
  const lines: string[] = [];
  for (const name of [...KNOWN_QUEUES].sort()) {
    const row = inDb.get(name);
    if (!row) {
      lines.push(`  ${name}: veritabanında yok (açılışta kurulur)`);
      continue;
    }
    const pending = await pendingJobs(deps.prisma, name);
    lines.push(
      `  ${name}: policy ${row.policy ?? 'standard'}, partition ${String(row.partition ?? false)}, ` +
        `bekleyen/süren ${pending.size === 0 ? 'yok' : describeCounts(pending)}`,
    );
  }
  const unknown = rows.map((r) => r.name).filter((n) => !KNOWN_QUEUES.includes(n));
  if (unknown.length > 0) {
    lines.push(`  Kodda olmayan kuyruklar: ${unknown.map(printable).join(', ')}`);
  }
  return [`Kuyruklar (${KNOWN_QUEUES.length} kodda tanımlı):`, ...lines];
}

async function remove(deps: QueuesDeps, name: string): Promise<string[]> {
  const blocking = await (
    deps.findBlockingConnections ?? (() => defaultBlockingConnections(deps.prisma))
  )();
  if (blocking.size > 0) {
    throw new QueuesCommandError(
      `Kombin api/worker çalışıyor (${describeCounts(blocking)} bağlantı); önce ikisi de ` +
        'durdurulur (deploy.md 14.2), komut `run --rm --no-deps -T` ile koşulur. Hiçbir şey silinmedi',
    );
  }
  const live = await (deps.findLiveInstances ?? (() => defaultLiveInstances(deps.prisma)))();
  if (live.size > 0) {
    throw new QueuesCommandError(
      `Kombin api/worker çalışıyor olabilir (pg-boss örnek kaydı canlı: ${describeCounts(live)}); ` +
        'önce ikisi de durdurulur (deploy.md 14.2). Süreç öldürüldüyse kayıt en geç ~90 sn sonra ' +
        'düşer, sonra yeniden denenir. Hiçbir şey silinmedi',
    );
  }
  if (!(await pgbossInstalled(deps.prisma))) {
    return [`Kuyruk yok: ${name} (pg-boss şeması yok; silinecek bir şey yok)`];
  }
  const pending = await pendingJobs(deps.prisma, name);
  if (pending.size > 0) {
    throw new QueuesCommandError(
      `Kuyrukta bekleyen/süren iş var (${describeCounts(pending)}); bitmeleri beklenir. ` +
        'Hiçbir şey silinmedi',
    );
  }
  const boss = deps.createBoss();
  // pg-boss arka plan hataları `error` olayıyla gelir; dinleyici yoksa süreç çöker (K10 K-1).
  boss.on?.('error', () => {});
  try {
    await boss.start();
  } catch (err) {
    await boss.stop({ graceful: false }).catch(() => undefined);
    throw new QueuesCommandError(
      `pg-boss başlatılamadı (${printable((err as Error).name)}: ` +
        `${printable((err as Error).message)}); şema sürümü bu imajla uyumlu mu? Hiçbir şey silinmedi`,
    );
  }
  try {
    const queue = await boss.getQueue(name);
    if (!queue) return [`Kuyruk yok: ${name} (silinecek bir şey yok)`];
    try {
      await boss.deleteQueue(name);
    } catch (err) {
      // pg-boss mesajı yalnız kuyruk adlarını içerir (ör. dead letter başvurusu, kilit); iş verisi yok.
      throw new QueuesCommandError(`Kuyruk silinemedi: ${printable((err as Error).message)}`);
    }
    if (await boss.getQueue(name)) {
      throw new QueuesCommandError(`Kuyruk silinemedi: ${name} hâlâ var`);
    }
    return [
      `Silindi: ${name} (policy ${queue.policy ?? 'standard'}, partition ${String(queue.partition ?? false)})`,
      'Yeni sürüm açılışta kuyruğu koddaki ayarla yeniden kurar (deploy.md 14.2 adım 5).',
    ];
  } finally {
    await boss.stop({ graceful: false });
  }
}

/** Komutu çalıştırır; çıktı satırlarını döner. Hatalarda `QueuesCommandError` atar. */
export async function runQueues(deps: QueuesDeps, parsed: QueuesArgs): Promise<string[]> {
  return parsed.action === 'list' ? list(deps) : remove(deps, parsed.name);
}
