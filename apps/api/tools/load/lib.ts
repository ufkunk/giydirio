// Kombin ölçüm yük aracı (K10; deploy.md 17 "Yük" (a), 18 A6): test hesabıyla telefon gibi
// iki eşzamanlı toplu yükleme (2 × 50 fotoğraf, sözleşme 8.1) ve ardından bu parçaların kesik
// görüntüleri (8.10). Bu dosya ağ ve görsel üretimi dışındaki saf mantıktır (birim testi
// `test/load-tool.test.ts`); giriş noktası `main.ts`.
//
// Güvenlik:
// - Varsayılan olarak hiçbir sunucuya istek atılmaz: hedef `KOMBIN_LOAD_URL` ortam değişkeninden gelir
//   ve `--confirm <alan adı>` aynı alan adını açıkça yazmalıdır. `--dry-run` ağsız çalışır.
// - Hesap bilgisi yalnız ortam değişkeninden (`KOMBIN_LOAD_IDENTIFIER`, `KOMBIN_LOAD_PASSWORD`);
//   komut satırından alınmaz (süreç listesinde ve kabuk geçmişinde görünmesin).
// - Çıktıda jeton, şifre, tanımlayıcı, parça kimliği, sunucu hata mesajı yazılmaz; yalnız sayılar,
//   süreler ve hata kodları (`error.code`).
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

// ---------- Yapılandırma ----------

export interface LoadConfig {
  /** Kök adres (`https://alan`), sonda `/` yok. `dryRun`'da `null`. */
  baseUrl: string | null;
  identifier: string | null;
  password: string | null;
  batches: number;
  perBatch: number;
  uploadConcurrency: number;
  cutouts: boolean;
  dryRun: boolean;
  /** Durum yoklama aralığı (ms) ve tek aşamanın üst süresi (ms). */
  pollMs: number;
  phaseTimeoutMs: number;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export const USAGE = [
  'Kullanım (BİLGİSAYAR, kombin/apps/api):',
  '  KOMBIN_LOAD_URL=https://<kombin-alan-adi> KOMBIN_LOAD_IDENTIFIER=<ad veya e-posta> \\',
  '  KOMBIN_LOAD_PASSWORD=<şifre> npm run load:measure -- --confirm <kombin-alan-adi>',
  '  npm run load:measure -- --dry-run          (ağsız: yalnız görselleri üretir ve planı yazar)',
  'Seçenekler: --batches <1-4> (2) --per-batch <1-100> (50) --upload-concurrency <1-4> (2)',
  '            --no-cutouts  --poll-seconds <1-60> (3)  --phase-timeout-minutes <1-120> (30)',
].join('\n');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function intArg(name: string, value: string | undefined, min: number, max: number): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new UsageError(`${name} bir tam sayı ister`);
  }
  const n = Number(value);
  if (n < min || n > max) throw new UsageError(`${name} ${min}-${max} aralığında olmalı`);
  return n;
}

/** Adres denetimi: yalnız kök, kimlik bilgisi/sorgu yok, yerel değilse https. */
export function parseBaseUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UsageError('KOMBIN_LOAD_URL geçerli bir adres değil');
  }
  if (url.username || url.password) throw new UsageError('KOMBIN_LOAD_URL kimlik bilgisi içeremez');
  if (url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new UsageError('KOMBIN_LOAD_URL yalnız kök adres olmalı (yol/sorgu yok)');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
    throw new UsageError('KOMBIN_LOAD_URL https olmalı (http yalnız localhost için)');
  }
  return url;
}

export function parseLoadConfig(
  env: Readonly<Record<string, string | undefined>>,
  argv: readonly string[],
): LoadConfig {
  const config: LoadConfig = {
    baseUrl: null,
    identifier: null,
    password: null,
    batches: 2,
    perBatch: 50,
    uploadConcurrency: 2,
    cutouts: true,
    dryRun: false,
    pollMs: 3000,
    phaseTimeoutMs: 30 * 60_000,
  };
  let confirm: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = () => argv[++i];
    switch (arg) {
      case '--confirm':
        confirm = next() ?? null;
        break;
      case '--batches':
        config.batches = intArg(arg, next(), 1, 4);
        break;
      case '--per-batch':
        config.perBatch = intArg(arg, next(), 1, 100);
        break;
      case '--upload-concurrency':
        config.uploadConcurrency = intArg(arg, next(), 1, 4);
        break;
      case '--poll-seconds':
        config.pollMs = intArg(arg, next(), 1, 60) * 1000;
        break;
      case '--phase-timeout-minutes':
        config.phaseTimeoutMs = intArg(arg, next(), 1, 120) * 60_000;
        break;
      case '--no-cutouts':
        config.cutouts = false;
        break;
      case '--dry-run':
        config.dryRun = true;
        break;
      default:
        throw new UsageError(
          `Bilinmeyen argüman: ${arg.replace(/[^\x20-\x7e]/g, '?').slice(0, 40)}`,
        );
    }
  }
  if (config.batches * config.perBatch > 250) {
    throw new UsageError('Toplam fotoğraf en çok 250 (gardırop sınırı 300)');
  }
  if (config.dryRun) return config;

  const rawUrl = env.KOMBIN_LOAD_URL?.trim();
  if (!rawUrl) throw new UsageError('Hedef yok: KOMBIN_LOAD_URL verilmedi (hiçbir istek atılmadı)');
  const url = parseBaseUrl(rawUrl);
  if (confirm === null || confirm.toLowerCase() !== url.host.toLowerCase()) {
    throw new UsageError(
      `--confirm hedef alan adıyla aynı olmalı (--confirm ${url.host}); hiçbir istek atılmadı`,
    );
  }
  const identifier = env.KOMBIN_LOAD_IDENTIFIER?.trim();
  const password = env.KOMBIN_LOAD_PASSWORD;
  if (!identifier || !password) {
    throw new UsageError('KOMBIN_LOAD_IDENTIFIER ve KOMBIN_LOAD_PASSWORD ortam değişkeni zorunlu');
  }
  config.baseUrl = url.origin;
  config.identifier = identifier;
  config.password = password;
  return config;
}

// ---------- Yanıt sınıflama ----------

export type Decision =
  | { kind: 'ok' }
  | { kind: 'gone' }
  | { kind: 'wait'; ms: number }
  | { kind: 'retry'; ms: number }
  | { kind: 'fail'; code: string }
  | { kind: 'fatal'; code: string };

/** Bütün koşuyu durduran durumlar (hesap/oturum/sunucu genelinde; devam etmek anlamsız). */
const FATAL_CODES = new Set([
  'UNAUTHORIZED',
  'LEGAL_ACCEPTANCE_REQUIRED',
  'ACCOUNT_SUSPENDED',
  'APP_UPDATE_REQUIRED',
  'UPLOAD_FAILURE_LIMIT',
  'UPLOADS_PAUSED',
  'WARDROBE_FULL',
]);

export const MAX_TRANSIENT_RETRIES = 5;
export const MAX_WAIT_MS = 120_000;
/**
 * Tek isteğin 429/409 beklemeleri için üst sınır (K10 K-2): sayı ve toplam süre. Aşılırsa istek
 * `WAIT_LIMIT` ile başarısız sayılır (sonsuz bekleyen ölçüm olmasın). 20 işlenen sınırında telefon
 * 30 sn bekler; 100 parçalık kuyrukta bir istek en çok birkaç dakika bekler.
 */
export const MAX_WAITS_PER_REQUEST = 60;
export const MAX_WAIT_TOTAL_MS = 20 * 60_000;

/** `Retry-After` (saniye) → ms; yoksa/bozuksa 30 sn; üst sınır 120 sn. */
export function retryAfterMs(header: string | null): number {
  const seconds = header !== null && /^\d+$/.test(header.trim()) ? Number(header.trim()) : 30;
  return Math.min(Math.max(seconds, 1) * 1000, MAX_WAIT_MS);
}

/**
 * Bir yükleme/kesik görüntü yanıtının sonucu (sözleşme 8.1 "İstemci kuyruk davranışı", 8.10 tablo).
 * `status` `null` = ağ hatası (yanıt yok). `attempt` 0'dan sayılır (yalnız geçici hatalar için).
 */
export function classify(
  status: number | null,
  code: string | null,
  retryAfter: string | null,
  attempt: number,
  options: { notFoundIsDone?: boolean } = {},
): Decision {
  const transient = (): Decision =>
    attempt < MAX_TRANSIENT_RETRIES
      ? { kind: 'retry', ms: Math.min(2000 * 2 ** attempt, 30_000) }
      : { kind: 'fail', code: status === null ? 'NETWORK' : `HTTP_${status}` };
  if (status === null) return transient();
  if (status === 200 || status === 202) return { kind: 'ok' };
  // 8.10: kesik görüntüde `404` (parça silinmiş) telefon için başarıdır; hata sayılmaz (K10 K-4).
  if (status === 404 && options.notFoundIsDone) return { kind: 'gone' };
  if (status === 401) return { kind: 'fatal', code: 'UNAUTHORIZED' };
  if (code !== null && FATAL_CODES.has(code)) return { kind: 'fatal', code };
  if (status === 429) return { kind: 'wait', ms: retryAfterMs(retryAfter) };
  // 8.10: parça henüz işleniyor → telefon READY olunca yeniden gönderir.
  if (status === 409 && code === 'ITEM_STILL_PROCESSING') return { kind: 'wait', ms: 3000 };
  if (status === 502 || status === 503 || status === 504) return transient();
  return { kind: 'fail', code: code ?? `HTTP_${status}` };
}

// ---------- Görsel boyutları ----------

export const PHOTO_SIZE = { width: 2048, height: 1536 } as const;
export const CUTOUT_MAX_SIDE = 1080;

/** Telefonun gönderdiği fotoğraf: en uzun kenar 2048 (8.1); dikey/yatay karışık. */
export function photoSize(index: number): { width: number; height: number } {
  return index % 2 === 0
    ? { width: PHOTO_SIZE.height, height: PHOTO_SIZE.width }
    : { ...PHOTO_SIZE };
}

/**
 * Kesik görüntü boyutu (8.10 biçim tablosu): işlenmiş `large` (W × H) oranında, en uzun kenar
 * 1080 (orijinal daha küçükse onun boyutu), en kısa kenar en az 32.
 */
export function cutoutSize(W: number, H: number): { width: number; height: number } {
  const long = Math.min(CUTOUT_MAX_SIDE, Math.max(W, H));
  if (W >= H) return { width: long, height: Math.max(32, Math.round((long * H) / W)) };
  return { width: Math.max(32, Math.round((long * W) / H)), height: long };
}

// ---------- İstatistik ve özet ----------

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

export interface PhaseStats {
  /** Kabul edilen istek (200/202). */
  accepted: number;
  /** Kalıcı başarısızlık kodları → sayı. */
  failed: Map<string, number>;
  /** 429 ve 409 ITEM_STILL_PROCESSING beklemeleri. */
  waits: number;
  /** Ağ/5xx yeniden denemeleri. */
  retries: number;
  /** Kabul edilen isteklerin süreleri (ms). */
  latencies: number[];
  /** Aşamanın ilk isteğinden son kabulüne (ms). */
  wallMs: number;
  /** Kesik görüntüde `404`: parça silinmiş, telefon için başarı (8.10). */
  gone: number;
}

export function emptyStats(): PhaseStats {
  return {
    accepted: 0,
    failed: new Map(),
    waits: 0,
    retries: 0,
    latencies: [],
    wallMs: 0,
    gone: 0,
  };
}

export interface LoadReport {
  uploads: PhaseStats;
  /** Son durumlar: READY / FAILED / PROCESSING (zaman aşımı). */
  items: Record<string, number>;
  /** İlk yükleme isteğinden bütün parçalar `PROCESSING`'den çıkana kadar (ms). */
  processingMs: number | null;
  cutouts: PhaseStats | null;
  /** DONE / FAILED / PENDING (zaman aşımı) / SKIPPED (boyutsuz parça). */
  cleanups: Record<string, number>;
  cleanupMs: number | null;
  /** Yoklamada atlanan turlar (ağ, durum veya biçim hatası). */
  pollErrors: number;
  fatal: string | null;
}

const sec = (ms: number | null) => (ms === null ? '-' : `${(ms / 1000).toFixed(1)} sn`);

function phaseLines(title: string, s: PhaseStats): string[] {
  const failed = [...s.failed].map(([k, n]) => `${k} ${n}`).join(', ') || 'yok';
  return [
    `${title}: kabul ${s.accepted}, ${s.gone > 0 ? `silinmiş parça (404, başarı) ${s.gone}, ` : ''}` +
      `başarısız ${failed}, bekleme (429/409) ${s.waits}, ` +
      `yeniden deneme ${s.retries}, süre ${sec(s.wallMs)}`,
    `  istek süresi p50 ${sec(percentile(s.latencies, 50))}, p95 ${sec(percentile(s.latencies, 95))}, ` +
      `en çok ${sec(percentile(s.latencies, 100))}`,
  ];
}

const counts = (r: Record<string, number>) =>
  Object.entries(r)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k} ${n}`)
    .join(', ') || 'yok';

/** Özet: yalnız sayılar, süreler ve hata kodları (deploy.md 17'ye yazılabilir). */
export function formatReport(report: LoadReport): string[] {
  const lines = [
    ...phaseLines('Yükleme (8.1)', report.uploads),
    `Parçalar: ${counts(report.items)}; tümü işlendi: ${sec(report.processingMs)}`,
  ];
  if (report.cutouts) {
    lines.push(
      ...phaseLines('Kesik görüntü (8.10)', report.cutouts),
      `Temizleme: ${counts(report.cleanups)}; tümü bitti: ${sec(report.cleanupMs)}`,
    );
  }
  if (report.pollErrors > 0) lines.push(`Yoklamada atlanan tur: ${report.pollErrors}`);
  if (report.fatal) lines.push(`DURDU: ${report.fatal}`);
  return lines;
}

// ---------- Koşu (ağ ve görsel üretimi enjekte edilir) ----------

export interface HttpResponse {
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

export interface LoadDeps {
  /** `fetch` ile aynı imza (testler sahte verir). Ağ hatasında reddeder. */
  fetch(
    url: string,
    init: { method: string; headers: Record<string, string>; body?: unknown },
  ): Promise<HttpResponse>;
  makePhoto(index: number): Promise<Buffer>;
  makeCutout(width: number, height: number, index: number): Promise<Buffer>;
  /** multipart gövde (`FormData`); testler sahte nesne verebilir. */
  form(field: string, filename: string, type: string, data: Buffer): unknown;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
  uuid?(): string;
}

class FatalStop extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'FatalStop';
  }
}

const errorBody = z.object({ error: z.object({ code: z.string() }).loose() }).loose();
const loginBody = z.object({ token: z.string().min(1) }).loose();
const itemShape = z
  .object({
    id: z.string(),
    status: z.string(),
    cleanupStatus: z.string().nullable(),
    photo: z
      .object({ width: z.number().nullable(), height: z.number().nullable() })
      .loose()
      .nullable(),
  })
  .loose();
const itemBody = z.object({ item: itemShape }).loose();
const listBody = z.object({ items: z.array(itemShape) }).loose();
type Item = z.infer<typeof itemShape>;

async function errorCode(res: HttpResponse): Promise<string | null> {
  try {
    const parsed = errorBody.safeParse(await res.json());
    return parsed.success ? parsed.data.error.code : null;
  } catch {
    return null;
  }
}

/**
 * Sınırlı eşzamanlılıkla sırayla çalıştırır. Bir çalışan durdurucu hata atınca öbürleri yeni öğe
 * almaz; hepsi bittikten sonra ilk hata atılır (oturum kapandıktan sonra istek kalmasın).
 */
async function pool<T>(items: readonly T[], size: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  let failure: { err: unknown } | null = null;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length && failure === null) {
      const item = items[next++]!;
      try {
        await fn(item);
      } catch (err) {
        failure ??= { err };
      }
    }
  });
  await Promise.all(workers);
  if (failure !== null) throw (failure as { err: unknown }).err;
}

/** `Promise.all` gibi, ama hepsinin bitmesini bekler; sonra ilk hatayı atar. */
async function allSettledOrThrow(tasks: readonly Promise<void>[]): Promise<void> {
  const results = await Promise.allSettled(tasks);
  const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (rejected) throw rejected.reason;
}

export async function runLoad(config: LoadConfig, deps: LoadDeps): Promise<LoadReport> {
  if (!config.baseUrl || !config.identifier || !config.password) {
    throw new UsageError('Hedef ve hesap bilgisi yok (dry-run ağ kullanmaz)');
  }
  const base = config.baseUrl;
  const uuid = deps.uuid ?? randomUUID;
  const report: LoadReport = {
    uploads: emptyStats(),
    items: {},
    processingMs: null,
    cutouts: config.cutouts ? emptyStats() : null,
    cleanups: {},
    cleanupMs: null,
    pollErrors: 0,
    fatal: null,
  };

  // Giriş (5.4). Jeton yalnız bellekte.
  let loginRes: HttpResponse;
  try {
    loginRes = await deps.fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-install-id': uuid() },
      body: JSON.stringify({ identifier: config.identifier, password: config.password }),
    });
  } catch {
    report.fatal = 'giriş: bağlantı kurulamadı';
    return report;
  }
  if (loginRes.status !== 200) {
    report.fatal = `giriş ${loginRes.status} ${(await errorCode(loginRes)) ?? ''}`.trim();
    return report;
  }
  const login = loginBody.safeParse(await loginRes.json().catch(() => null));
  if (!login.success) {
    report.fatal = 'giriş: yanıt biçimi beklenmedik';
    return report;
  }
  const token = login.data.token;
  const auth = { authorization: `Bearer ${token}` };
  /** İlk durdurucu kod; sonra hiçbir telefon yeni istek atmaz. */
  let halted: string | null = null;

  /** Tek isteği sınıflamaya göre tekrarlar; kabul edilirse gövdeyi döner, edilmezse `null`. */
  async function send(
    stats: PhaseStats,
    request: () => Promise<HttpResponse>,
    options: { notFoundIsDone?: boolean } = {},
  ): Promise<unknown | null> {
    let waits = 0;
    let waitedMs = 0;
    for (let attempt = 0; ;) {
      if (halted !== null) throw new FatalStop(halted);
      const started = deps.now();
      // Ağ hatası (yanıt yok) `null`: sınıflamada geçici hata.
      const res: HttpResponse | null = await request().catch(() => null);
      const code = res && res.status >= 400 ? await errorCode(res) : null;
      const decision = classify(
        res?.status ?? null,
        code,
        res?.headers.get('retry-after') ?? null,
        attempt,
        options,
      );
      switch (decision.kind) {
        case 'ok': {
          const latency = deps.now() - started;
          try {
            const body = await res!.json();
            stats.accepted++;
            stats.latencies.push(latency);
            return body;
          } catch {
            stats.failed.set('BAD_RESPONSE', (stats.failed.get('BAD_RESPONSE') ?? 0) + 1);
            return null;
          }
        }
        case 'gone':
          stats.gone++;
          return null;
        case 'wait':
          if (waits >= MAX_WAITS_PER_REQUEST || waitedMs + decision.ms > MAX_WAIT_TOTAL_MS) {
            stats.failed.set('WAIT_LIMIT', (stats.failed.get('WAIT_LIMIT') ?? 0) + 1);
            return null;
          }
          waits++;
          waitedMs += decision.ms;
          stats.waits++;
          await deps.sleep(decision.ms);
          break;
        case 'retry':
          stats.retries++;
          attempt++;
          await deps.sleep(decision.ms);
          break;
        case 'fail':
          stats.failed.set(decision.code, (stats.failed.get(decision.code) ?? 0) + 1);
          return null;
        case 'fatal':
          halted ??= decision.code;
          throw new FatalStop(decision.code);
      }
    }
  }

  /** `ids` ile yoklama (8.3; en çok 50 kimlik). `done` doğru olana kadar. */
  async function poll(
    ids: readonly string[],
    done: (item: Item) => boolean,
  ): Promise<Map<string, Item>> {
    const latest = new Map<string, Item>();
    const deadline = deps.now() + config.phaseTimeoutMs;
    while (deps.now() < deadline) {
      for (let i = 0; i < ids.length; i += 50) {
        const chunk = ids.slice(i, i + 50);
        // Ağ, durum veya biçim hatası ölçümü düşürmez (K10 Ö-5): bu tur atlanır, sonra yeniden.
        let res: HttpResponse;
        try {
          res = await deps.fetch(`${base}/api/v1/wardrobe/items?ids=${chunk.join(',')}`, {
            method: 'GET',
            headers: { ...auth },
          });
        } catch {
          report.pollErrors++;
          continue;
        }
        if (res.status === 401) throw new FatalStop('UNAUTHORIZED');
        if (res.status !== 200) {
          report.pollErrors++;
          continue;
        }
        try {
          for (const item of listBody.parse(await res.json()).items) latest.set(item.id, item);
        } catch {
          report.pollErrors++;
        }
      }
      if (ids.every((id) => latest.has(id) && done(latest.get(id)!))) return latest;
      await deps.sleep(config.pollMs);
    }
    return latest;
  }

  const batches = Array.from({ length: config.batches }, (_, b) => ({
    install: uuid(),
    indexes: Array.from({ length: config.perBatch }, (_, i) => b * config.perBatch + i),
    items: [] as { id: string; index: number }[],
  }));

  const t0 = deps.now();
  try {
    // 1) İki (veya --batches) telefon aynı anda kendi kuyruğunu yükler; telefon başına 2 eşzamanlı.
    await allSettledOrThrow(
      batches.map((batch) =>
        pool(batch.indexes, config.uploadConcurrency, async (index) => {
          const photo = await deps.makePhoto(index);
          const key = uuid();
          const body = await send(report.uploads, () =>
            deps.fetch(`${base}/api/v1/wardrobe/items`, {
              method: 'POST',
              headers: { ...auth, 'idempotency-key': key, 'x-install-id': batch.install },
              body: deps.form('photo', `foto-${index}.jpg`, 'image/jpeg', photo),
            }),
          );
          if (body === null) return;
          const parsed = itemBody.safeParse(body);
          if (parsed.success) {
            batch.items.push({ id: parsed.data.item.id, index });
          } else {
            const failed = report.uploads.failed;
            failed.set('BAD_RESPONSE', (failed.get('BAD_RESPONSE') ?? 0) + 1);
          }
        }),
      ),
    );
    report.uploads.wallMs = deps.now() - t0;
    deps.log(`Yükleme istekleri bitti (${sec(report.uploads.wallMs)}); işlenmesi bekleniyor`);

    // 2) Bütün parçalar PROCESSING'den çıkana kadar yoklanır.
    const allIds = batches.flatMap((b) => b.items.map((i) => i.id));
    const processed = await poll(allIds, (item) => item.status !== 'PROCESSING');
    for (const id of allIds) {
      const status = processed.get(id)?.status ?? 'PROCESSING';
      report.items[status] = (report.items[status] ?? 0) + 1;
    }
    if ((report.items.PROCESSING ?? 0) === 0) report.processingMs = deps.now() - t0;
    deps.log(`Parçalar işlendi (${sec(report.processingMs)})`);

    // 3) Kesik görüntüler: her telefon kendi parçaları için, aynı anda en çok 1 (8.10 "İstemci").
    if (report.cutouts) {
      const stats = report.cutouts;
      const t1 = deps.now();
      const sent: string[] = [];
      await allSettledOrThrow(
        batches.map((batch) =>
          pool(batch.items, 1, async ({ id, index }) => {
            const item = processed.get(id);
            const W = item?.photo?.width;
            const H = item?.photo?.height;
            if (item?.status !== 'READY' || !W || !H) {
              report.cleanups.SKIPPED = (report.cleanups.SKIPPED ?? 0) + 1;
              return;
            }
            const size = cutoutSize(W, H);
            const cutout = await deps.makeCutout(size.width, size.height, index);
            const body = await send(
              stats,
              () =>
                deps.fetch(`${base}/api/v1/wardrobe/items/${id}/cutout`, {
                  method: 'PUT',
                  headers: { ...auth, 'x-install-id': batch.install },
                  body: deps.form('cutout', `kesik-${index}.webp`, 'image/webp', cutout),
                }),
              { notFoundIsDone: true },
            );
            if (body !== null) sent.push(id);
          }),
        ),
      );
      stats.wallMs = deps.now() - t1;
      deps.log(`Kesik görüntü istekleri bitti (${sec(stats.wallMs)}); işlenmesi bekleniyor`);
      const cleaned = await poll(sent, (item) => item.cleanupStatus !== 'PENDING');
      for (const id of sent) {
        const status = cleaned.get(id)?.cleanupStatus ?? 'PENDING';
        report.cleanups[status] = (report.cleanups[status] ?? 0) + 1;
      }
      if ((report.cleanups.PENDING ?? 0) === 0) report.cleanupMs = deps.now() - t1;
    }
  } catch (err) {
    // Beklenmeyen hata da o ana kadarki özeti düşürmez (K10 Ö-5); yalnız hata türü yazılır.
    report.fatal =
      err instanceof FatalStop ? err.code : `beklenmeyen hata (${(err as Error)?.name ?? 'Error'})`;
  } finally {
    // Oturum kapatılır (5.5); hata olsa da sonuç değişmez.
    await deps
      .fetch(`${base}/api/v1/auth/logout`, { method: 'POST', headers: { ...auth } })
      .catch(() => undefined);
  }
  return report;
}
