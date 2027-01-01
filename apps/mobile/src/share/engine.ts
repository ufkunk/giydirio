// Kalıcı paylaşım kuyruğu motoru (mimari 8.5; sözleşme 1.9, 1.10, 1.13, 12.1 `share`, 12.3, 12.4;
// requirements KOMBIN-PAYLASIM-01, karar 28, 37).
//
// Kurallar:
// - Kuyruk diske sahibinin kimliğiyle (`Me.id`) yazılır; açılışta etiket uyuşmazsa kayıt ve yerel
//   fotoğraflar silinir. Çıkışta, farklı kullanıcı girişinde ve düşen oturumun 7 günü dolunca
//   `clear()` çalışır; aynı kullanıcı girerse kaldığı yerden sürer. Yalnız oturum sahibi kuyruğun sahibiyse gönderilir.
// - Her paylaşım tek istek, bütün yeniden denemelerde aynı `Idempotency-Key` (satır kimliği).
// - Bağlantı yoksa beklenir ("Bağlantı bekleniyor"); bağlantı gelince sürer. Ağ hatası / zaman
//   aşımında kısa bir beklemeden sonra aynı anahtarla yeniden denenir.
// - `429 RATE_LIMITED` / `UPLOAD_PROCESSING_LIMIT`: `Retry-After` (yoksa 30 sn) beklenip aynı
//   anahtarla sürer.
// - `403 LEGAL_ACCEPTANCE_REQUIRED` / `426`: satır ve fotoğraf durur, kuyruk ağa çıkmaz (api/queueGate.ts).
//   Sözleşme kabul edilince, uygulama öne gelince ya da (güncellemeden sonra) yeniden açılınca sürer.
// - Kayıt okunamazsa (disk hatası) yokluk sayılmaz: dosyalara dokunulmaz, üzerine yazılmaz; okuma öne
//   gelişte, bağlantıda ve yeni paylaşımda yinelenir, arada eklenen satırlar okunan kayda katılır.
// - `202`/`200` sonrası 12.4 ile yoklanır: ilk 30 sn 2 sn, sonra 10 sn; uygulama arka plandayken
//   yoklanmaz (1.13). `READY`: yerel fotoğraf silinir, satır biter. `FAILED`: "Paylaşılamadı,
//   tekrar dene" (yerel fotoğraf durur).
// - `404` (kombinin bütün parçaları silindi, 12.3 "Hepsi silindiyse"): satır ve yerel fotoğraf
//   silinir, yeniden denenmez; "parçalar silindi" notu bir kez gösterilir.
// - 24 saatlik pencere ("Bunu giydim"den) kapanınca ya da yerel fotoğraf kaybolunca satır `closed`
//   olur, fotoğraf silinir ("Bu kombin artık paylaşılamaz."; karar 37).
// - Uygulama kapanıp açılınca gönderilmemiş satırlar aynı anahtarla yeniden gönderilir (12.3 adım 2:
//   sunucuda kayıt varsa `200`, çift kart yok); `failed` + sunucu kaydı olanlar önce 12.4 ile
//   doğrulanır (`recheck`; oturum veya bağlantı yokken 24 saatlik pencere onlara da uygulanır);
//   kabul edilmişler yoklanmaya devam eder.
// - Arka planda kalıcı 4xx ret (ör. BANNED_CONTENT): satır `closed` (`closedCode` ile), yeniden
//   denenmez. Biçimi bozuk 2xx yanıtı en çok `MAX_MALFORMED_ATTEMPTS` kez denenir, sonra `failed`.
import type { Share } from '@kombin/contract';
import { ApiError, NetworkError } from '../api/errors.ts';
import { QueueGate, isGateError } from '../api/queueGate.ts';
import type { KeyValueStorage } from '../query/persister.ts';
import { localFileName, relocateFile } from '../upload/localFile.ts';
import type { QueueReadState } from '../upload/types.ts';
import { SHARE_WINDOW_MS, type LocalShareState } from './bridge.ts';
import {
  EMPTY_SHARE_QUEUE,
  type NewShare,
  type ShareJob,
  type ShareJobState,
  type ShareQueueData,
  type StoredShareQueue,
} from './types.ts';

export const SHARE_QUEUE_STORAGE_KEY = 'kombin.share-queue';
export const NETWORK_BACKOFF_MS = 5_000;
export const DEFAULT_RETRY_AFTER_SECONDS = 30;
/** Yoklama (sözleşme 1.13): ilk 30 sn'de 2 sn, sonra 10 sn. */
export const FAST_POLL_MS = 2_000;
export const SLOW_POLL_MS = 10_000;
export const FAST_POLL_WINDOW_MS = 30_000;
/** Kapanmış satır, "Bunu giydim"den bu kadar sonra kayıttan silinir (Giydiklerim yalnız 12.1 `share`'a döner). */
export const CLOSED_RETENTION_MS = 2 * SHARE_WINDOW_MS;
/** Biçimi bozuk 2xx yanıtında (gövde okunamadı) en çok bu kadar kendiliğinden deneme, sonra `failed`. */
export const MAX_MALFORMED_ATTEMPTS = 3;

export interface ShareEngineDeps {
  readonly storage: KeyValueStorage;
  now(): number;
  isOnline(): boolean;
  /** Uygulama önde mi (arka planda yoklama yapılmaz). */
  isActive(): boolean;
  /** Oturum açıksa önbelleğin sahibi (`Me.id`), değilse `null`. */
  sessionOwner(): string | null;
  upload(job: ShareJob): Promise<Share>;
  fetchShare(id: string): Promise<Share>;
  /** Kopyanın dosya adından bugünkü tam yolu (kayıttaki yol eskimiş olabilir, localFile.ts). */
  locateFile(fileName: string): string;
  fileExists(uri: string): boolean;
  deleteFile(uri: string): void;
  /** Kuyruk klasörünün bütün dosyaları (sahipsiz kalanlar dahil). */
  deleteAllFiles(): void;
  /** Kuyruk klasöründeki dosyalar (açılışta kayıtsız kopyaları silmek için). */
  listFiles?(): string[];
  /** Sunucuda paylaşım değişti (akış, Paylaşımlarım, Giydiklerim yenilensin). */
  onServerChange(): void;
}

/** P-11'in ilk gönderim sonucu. */
export type SubmitOutcome =
  | { readonly kind: 'accepted' }
  /** Kuyrukta kaldı: bağlantı yok (`offline`) ya da sınır beklemesi; ekran kapanır, Akış açılır. */
  | { readonly kind: 'queued'; readonly offline: boolean }
  /** Gönderilemedi; satır kuyruktan çıktı, fotoğraf formda kalır. */
  | { readonly kind: 'error'; readonly error: ApiError };

const UNSENT: ReadonlySet<ShareJobState> = new Set(['queued', 'sending', 'waiting']);

/** Satırı kuyrukta tutan hatalar: oturum düştü (`401`), kapı ya da `429` bekleme sınırları. */
function isWaitError(error: ApiError): boolean {
  return (
    error.status === 401 ||
    isGateError(error) ||
    error.code === 'RATE_LIMITED' ||
    error.code === 'UPLOAD_PROCESSING_LIMIT'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Oturum istek sürerken bitti (api/client.ts). */
function isAborted(error: unknown): boolean {
  return isRecord(error) && error.name === 'AbortError';
}

export class ShareEngine {
  private data: ShareQueueData = EMPTY_SHARE_QUEUE;
  private owner: string | null = null;
  /** `ready` değilken klasördeki hangi dosyaların kuyruğa ait olduğu bilinmez, kayda yazılmaz. */
  private readState: QueueReadState = 'reading';
  /** Yalnız son başlatılan okumanın sonucu işlenir. */
  private readRun = 0;
  /** Yasal kabul ya da sürüm kapısı: `resume()`'a kadar istek gitmez. */
  private readonly gate = new QueueGate();
  private readonly listeners = new Set<() => void>();
  private pauseUntil = 0;
  private sending = false;
  private polling = false;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private pollDueAt = 0;
  private writeChain: Promise<void> = Promise.resolve();
  /** Silinmesi gereken kayıt silinemedi, diskte duruyor: yeniden okunmaz, `resume()` yine dener. */
  private staleRecord = false;
  private generation = 0;
  /** Bu çalıştırmada kapanan satırlar: yalnız onlar akışta kart olarak kalır ("oturum boyunca"). */
  private readonly closedThisRun = new Set<string>();

  constructor(private readonly deps: ShareEngineDeps) {}

  // ---------- Okuma ----------

  getSnapshot = (): ShareQueueData => this.data;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getOwner(): string | null {
    return this.owner;
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  getReadState = (): QueueReadState => this.readState;

  private get loaded(): boolean {
    return this.readState === 'ready';
  }

  jobFor(wearLogId: string): ShareJob | undefined {
    return this.data.jobs.find((job) => job.wearLogId === wearLogId);
  }

  hasLocalFile(job: ShareJob): boolean {
    return job.fileUri !== null && this.deps.fileExists(job.fileUri);
  }

  /** "Bunu giydim"de seçilen fotoğrafın yerel kopyası telefonda mı (karar 37)? */
  hasLocalPhoto(wearLogId: string): boolean {
    const job = this.jobFor(wearLogId);
    return job !== undefined && job.state !== 'closed' && this.hasLocalFile(job);
  }

  localState(wearLogId: string): LocalShareState | null {
    const job = this.jobFor(wearLogId);
    if (!job) return null;
    if (job.state === 'processing') return 'processing';
    if (job.state === 'failed') return 'failed';
    if (job.state === 'closed') return 'closed';
    return 'sending';
  }

  windowOpen(job: Pick<ShareJob, 'wearLogCreatedAt'>, now = this.deps.now()): boolean {
    const created = Date.parse(job.wearLogCreatedAt);
    return Number.isFinite(created) && now - created < SHARE_WINDOW_MS;
  }

  /** Akıştaki kendi kartları (en yeni üstte): süren, başarısız ve bu çalıştırmada kapananlar. */
  feedJobs(): ShareJob[] {
    return this.data.jobs
      .filter((job) => job.state !== 'closed' || this.closedThisRun.has(job.id))
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  // ---------- Yaşam döngüsü ----------

  /**
   * Açılışta bir kez (`owner` = güvenli depodaki önbellek sahibi).
   * Etiket okunamadıysa (`undefined`) kayda ve dosyalara dokunulmaz; aynı kişi girince yüklenir.
   */
  async load(owner: string | null | undefined): Promise<void> {
    if (owner === undefined) {
      this.readRun += 1;
      this.forget();
      return;
    }
    await this.read(owner, true);
  }

  /** Kayıt okunamadı: diskte ne olduğu bilinmiyor. */
  private forget(): void {
    this.readState = 'unreadable';
    this.owner = null;
    this.data = EMPTY_SHARE_QUEUE;
    this.emit();
  }

  /** Açılışta okunamamış kaydı yeniden okur. */
  private async reload(): Promise<void> {
    const owner = this.deps.sessionOwner();
    if (owner !== null) await this.read(owner, false);
  }

  /**
   * `cleanup`: kayıtsız dosyalar da silinir. Uygulama kullanılırken yinelenen okumada silinmez:
   * klasörde formdaki, kuyruğa verilmemiş fotoğraf olabilir.
   */
  private async read(owner: string | null, cleanup: boolean): Promise<void> {
    const generation = this.generation;
    this.readRun += 1;
    const run = this.readRun;
    const current = () => generation === this.generation && run === this.readRun;
    let stored: StoredShareQueue | null = null;
    let raw: string | null;
    try {
      raw = await this.deps.storage.getItem(SHARE_QUEUE_STORAGE_KEY);
    } catch {
      if (!current()) return;
      if (this.loaded) this.forget();
      else if (this.readState === 'reading') {
        // İlk okuma: o sırada eklenen satırlar bellekte kalır.
        this.readState = 'unreadable';
        this.emit();
      }
      return;
    }
    if (raw !== null && !this.staleRecord) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (
          isRecord(parsed) &&
          parsed.version === 1 &&
          typeof parsed.owner === 'string' &&
          isRecord(parsed.data) &&
          Array.isArray(parsed.data.jobs) &&
          parsed.data.jobs.every(isRecord)
        ) {
          stored = parsed as unknown as StoredShareQueue;
        }
      } catch {
        stored = null;
      }
    }
    if (!current()) return;
    // Kayıt okunamazken eklenen satırlar yalnız bellektedir.
    const held = this.loaded || this.owner !== owner ? [] : this.data.jobs;
    this.readState = 'ready';
    this.owner = owner;
    const records = (stored?.data.jobs ?? []).map((job) =>
      relocateFile(job, (name) => this.deps.locateFile(name)),
    );

    if (stored === null || owner === null || stored.owner !== owner) {
      for (const job of records) this.safeDeleteFile(job.fileUri);
      if (held.length > 0) {
        if (cleanup) this.pruneFiles();
        this.persist();
        this.emit();
        this.pump();
        return;
      }
      if (cleanup) this.safeDeleteAllFiles();
      this.data = EMPTY_SHARE_QUEUE;
      this.emit();
      if (raw !== null) await this.removeRecord();
      return;
    }

    const now = this.deps.now();
    // Aynı kayda bu arada yeni satır eklendiyse eskisinin yerini alır (`submit` ile aynı).
    const isReplaced = (job: ShareJob) => held.some((other) => other.wearLogId === job.wearLogId);
    for (const job of records) if (isReplaced(job)) this.safeDeleteFile(job.fileUri);
    const kept = records.filter((job) => !isReplaced(job));
    this.data = {
      removedNotice: stored.data.removedNotice === true || this.data.removedNotice,
      jobs: kept.map((job): ShareJob => {
        // Uygulama gönderim sırasında kapandı: istek sunucuya ulaşmış olabilir (Kugisaki K-4). Satır
        // aynı `Idempotency-Key` ile yeniden gönderilir; sunucuda kayıt varsa 12.3 `200` döner
        // (gövde okunmaz) ve çift paylaşım ya da çift kart oluşmaz.
        if (UNSENT.has(job.state)) return { ...job, state: 'queued' };
        // `failed` + sunucu kaydı: önce 12.4 ile durum doğrulanır (READY ise satır biter).
        if (job.state === 'failed' && job.shareId !== null) {
          return { ...job, state: 'processing', acceptedAt: now, recheck: true };
        }
        return job;
      }),
    };
    if (held.length > 0) this.data = { ...this.data, jobs: [...this.data.jobs, ...held] };
    if (cleanup) this.pruneFiles();
    this.expire();
    this.persist();
    this.emit();
    this.pump();
    this.schedulePoll(0);
  }

  /** Kayıttaki satırlara ait olmayan yerel fotoğrafları siler; kuyruk yüklenmediyse dokunmaz. */
  pruneFiles(): void {
    if (!this.loaded) return;
    const referenced = new Set(
      this.data.jobs.flatMap((job) => (job.fileUri === null ? [] : [localFileName(job.fileUri)])),
    );
    try {
      for (const uri of this.deps.listFiles?.() ?? []) {
        if (!referenced.has(localFileName(uri))) this.safeDeleteFile(uri);
      }
    } catch {
      // Klasör okunamazsa sonraki açılışta yeniden denenir.
    }
  }

  /** Çıkış, hesap silme, farklı kullanıcı girişi, 7 günün dolması (session/userData.ts). */
  async clear(): Promise<void> {
    this.generation += 1;
    this.stopTimers();
    const jobs = this.data.jobs;
    this.data = EMPTY_SHARE_QUEUE;
    this.owner = null;
    this.readState = 'ready';
    this.gate.open();
    this.sending = false;
    this.polling = false;
    this.pauseUntil = 0;
    this.closedThisRun.clear();
    for (const job of jobs) this.safeDeleteFile(job.fileUri);
    this.safeDeleteAllFiles();
    await this.removeRecord();
    this.emit();
  }

  /** Bağlantı geldi, uygulama öne geldi, oturum açıldı veya sözleşme kabul edildi. */
  resume(): void {
    this.gate.open();
    if (!this.loaded) void this.reload();
    this.retryRemoval();
    this.expire();
    this.pump();
    this.schedulePoll(0);
  }

  // ---------- Kullanıcı eylemleri ----------

  /**
   * P-11 "Paylaş": satır kuyruğa yazılır ve hemen gönderilir. Sonuç ekranın ne yapacağını söyler;
   * `error`'da satır kuyruktan çıkar ve fotoğraf dosyası formda kalır (silinmez).
   */
  async submit(share: NewShare): Promise<SubmitOutcome> {
    if (!this.loaded) await this.reload();
    const sessionOwner = this.deps.sessionOwner();
    if (sessionOwner === null) {
      return {
        kind: 'error',
        error: new ApiError({ status: 401, code: 'UNAUTHORIZED', message: '' }),
      };
    }
    if (this.owner !== sessionOwner) {
      for (const job of this.data.jobs) this.safeDeleteFile(job.fileUri);
      this.data = EMPTY_SHARE_QUEUE;
      this.owner = sessionOwner;
    }
    this.gate.open();
    const now = this.deps.now();
    const job: ShareJob = {
      ...share,
      itemIds: [...share.itemIds],
      state: 'queued',
      shareId: null,
      acceptedAt: null,
      createdAt: now,
    };
    this.update((data) => ({
      ...data,
      // Aynı kayda eski bir satır kaldıysa (ör. kapanmış) yenisi yerini alır.
      jobs: [...data.jobs.filter((other) => other.wearLogId !== job.wearLogId), job],
    }));
    if (!this.deps.isOnline()) return { kind: 'queued', offline: true };
    if (this.sending || now < this.pauseUntil) {
      this.pump();
      return { kind: 'queued', offline: false };
    }
    const generation = this.generation;
    const result = await this.send(job.id, true);
    if (generation !== this.generation) return { kind: 'queued', offline: false };
    this.pump();
    return result;
  }

  /** "Tekrar dene" (P-31, K-04, akış kartı): aynı `Idempotency-Key` ile yeniden gönderim. */
  retry(wearLogId: string): boolean {
    const job = this.jobFor(wearLogId);
    if (!job || job.state !== 'failed') return false;
    if (!this.windowOpen(job) || !this.hasLocalFile(job)) {
      this.close([job.id]);
      return false;
    }
    this.gate.open();
    this.patch(job.id, { state: 'queued', malformedAttempts: 0 });
    this.pump();
    return true;
  }

  /** "parçalar silindi" notu gösterildi: telefonda işaretlenir, bir daha çıkmaz. */
  takeRemovedNotice(): boolean {
    if (!this.data.removedNotice) return false;
    this.update((data) => ({ ...data, removedNotice: false }));
    return true;
  }

  // ---------- İç işleyiş ----------

  private canSend(): boolean {
    return (
      !this.gate.isClosed &&
      this.owner !== null &&
      this.deps.sessionOwner() === this.owner &&
      this.deps.isOnline()
    );
  }

  private pump(): void {
    if (this.sending || !this.canSend()) return;
    const now = this.deps.now();
    if (now < this.pauseUntil) {
      this.scheduleWake(this.pauseUntil - now);
      return;
    }
    const next = this.data.jobs.find((job) => job.state === 'queued' || job.state === 'waiting');
    if (!next) return;
    if (!this.windowOpen(next, now) || !this.hasLocalFile(next)) {
      this.close([next.id]);
      this.pump();
      return;
    }
    const generation = this.generation;
    void this.send(next.id).then(() => {
      if (generation === this.generation) this.pump();
    });
  }

  /**
   * Tek gönderim; sonucu satıra işler. `foreground` (P-11'in ilk gönderimi): bekleme dışındaki
   * API hataları formda gösterilir; satır kuyruktan çıkar, fotoğraf dosyası silinmez.
   */
  private async send(id: string, foreground = false): Promise<SubmitOutcome> {
    const job = this.data.jobs.find((entry) => entry.id === id);
    if (!job) return { kind: 'queued', offline: false };
    const generation = this.generation;
    const ticket = this.gate.ticket();
    this.sending = true;
    this.patch(id, { state: 'sending' });
    try {
      const share = await this.deps.upload(job);
      if (generation !== this.generation) return { kind: 'queued', offline: false };
      this.accepted(id, share);
      return { kind: 'accepted' };
    } catch (error) {
      if (generation !== this.generation) return { kind: 'queued', offline: false };
      if (foreground && error instanceof ApiError && !isWaitError(error)) {
        this.update((data) => ({ ...data, jobs: data.jobs.filter((other) => other.id !== id) }));
        return { kind: 'error', error };
      }
      return this.sendFailed(id, error, ticket);
    } finally {
      if (generation === this.generation) this.sending = false;
    }
  }

  private accepted(id: string, share: Share): void {
    const now = this.deps.now();
    this.patch(id, {
      state: 'processing',
      shareId: share.id,
      acceptedAt: now,
      recheck: false,
      malformedAttempts: 0,
    });
    this.deps.onServerChange();
    // 200 ile dönen kayıt zaten hazır olabilir.
    this.applyShare(id, share);
    this.schedulePoll(FAST_POLL_MS);
  }

  private sendFailed(id: string, error: unknown, ticket: number): SubmitOutcome {
    if (error instanceof NetworkError || isAborted(error)) {
      // Ağ hatası, zaman aşımı ya da oturum düşünce kesilen istek (bozuk yanıt sayılmaz): sırada kalır, aynı anahtarla yeniden denenir. P-11'deki "Bağlantı
      // yok" notu yalnız telefon gerçekten bağlantısızken; zaman aşımında Akış'taki kart sürer.
      this.patch(id, { state: 'queued' });
      this.backoff(NETWORK_BACKOFF_MS);
      return { kind: 'queued', offline: !this.deps.isOnline() };
    }
    if (!(error instanceof ApiError)) {
      // Biçimi bozuk 2xx yanıtı (gövde okunamadı): sınırlı sayıda aynı anahtarla yeniden denenir,
      // sonra "Paylaşılamadı, tekrar dene" (Kugisaki K-1). Sunucuda kayıt oluştuysa yinelenen
      // istek 12.3 `200` ile o kaydı döndürür.
      const job = this.data.jobs.find((entry) => entry.id === id);
      const attempts = (job?.malformedAttempts ?? 0) + 1;
      if (attempts >= MAX_MALFORMED_ATTEMPTS) {
        this.patch(id, { state: 'failed', malformedAttempts: attempts });
        return { kind: 'queued', offline: false };
      }
      this.patch(id, { state: 'queued', malformedAttempts: attempts });
      this.backoff(NETWORK_BACKOFF_MS);
      return { kind: 'queued', offline: false };
    }
    if (error.status === 401 || isGateError(error)) {
      if (isGateError(error)) this.gate.close(ticket);
      this.patch(id, { state: 'queued' });
      return { kind: 'queued', offline: false };
    }
    if (error.code === 'RATE_LIMITED' || error.code === 'UPLOAD_PROCESSING_LIMIT') {
      this.patch(id, { state: 'waiting' });
      this.backoff((error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS) * 1000);
      return { kind: 'queued', offline: false };
    }
    if (error.status === 404) {
      // Kombinin bütün parçaları silindi (kayıt da silindi): yeniden denenmez, not bir kez.
      this.drop([id]);
      this.update((data) => ({ ...data, removedNotice: true }));
      this.deps.onServerChange();
      return { kind: 'error', error };
    }
    if (error.code === 'ALREADY_SHARED') {
      this.drop([id]);
      this.deps.onServerChange();
      return { kind: 'error', error };
    }
    if (error.code === 'SHARE_WINDOW_CLOSED') {
      this.close([id]);
      return { kind: 'error', error };
    }
    if (error.status >= 400 && error.status < 500) {
      // Kalıcı ret (BANNED_CONTENT, INVALID_SHARE_ITEMS, VALIDATION_ERROR, 413, 415, ...): aynı
      // istek aynı sonucu verir; kuyruktaki açıklama ve parçalar değiştirilemez (12.3). Satır son
      // duruma geçer, "Tekrar dene" yoktur (Kugisaki K-2).
      this.close([id], error.code);
      return { kind: 'error', error };
    }
    // 5xx ve benzeri geçici sunucu hataları: "Paylaşılamadı, tekrar dene".
    this.patch(id, { state: 'failed' });
    return { kind: 'error', error };
  }

  private backoff(ms: number): void {
    this.pauseUntil = this.deps.now() + ms;
    this.scheduleWake(ms);
  }

  /** 12.4 yanıtını satıra işler. */
  private applyShare(id: string, share: Share): void {
    if (share.status === 'READY') {
      this.drop([id]);
      this.deps.onServerChange();
    } else if (share.status === 'FAILED') {
      this.patch(id, { state: 'failed', acceptedAt: null, recheck: false });
      this.deps.onServerChange();
    } else if (this.data.jobs.some((job) => job.id === id && job.recheck)) {
      this.patch(id, { recheck: false });
    }
  }

  private async poll(): Promise<void> {
    if (this.polling) return;
    const jobs = this.data.jobs.filter((job) => job.state === 'processing' && job.shareId);
    if (jobs.length === 0) return;
    if (!this.canSend() || !this.deps.isActive()) return;
    const generation = this.generation;
    this.polling = true;
    try {
      for (const job of jobs) {
        const ticket = this.gate.ticket();
        try {
          const share = await this.deps.fetchShare(job.shareId as string);
          if (generation !== this.generation) return;
          this.applyShare(job.id, share);
        } catch (error) {
          if (generation !== this.generation) return;
          if (isGateError(error)) {
            this.gate.close(ticket);
            return;
          }
          if (error instanceof ApiError && error.status === 404) {
            // Paylaşım artık yok (silindi): satır biter.
            this.drop([job.id]);
            this.deps.onServerChange();
          }
          // Ağ hatası: bir sonraki yoklamada yeniden denenir.
        }
      }
    } finally {
      if (generation === this.generation) {
        this.polling = false;
        this.schedulePoll(this.nextPollDelay());
      }
    }
  }

  private nextPollDelay(): number {
    const now = this.deps.now();
    const fresh = this.data.jobs.some(
      (job) =>
        job.state === 'processing' &&
        job.acceptedAt !== null &&
        now - job.acceptedAt < FAST_POLL_WINDOW_MS,
    );
    return fresh ? FAST_POLL_MS : SLOW_POLL_MS;
  }

  private schedulePoll(delayMs: number): void {
    if (!this.data.jobs.some((job) => job.state === 'processing')) return;
    const due = this.deps.now() + delayMs;
    if (this.pollTimer !== null) {
      // Kurulu zamanlayıcı daha erkense o kalır; yeni paylaşım hızlı yoklamaya (2 sn) geçebilsin
      // diye daha geç olan (ör. 10 sn) zamanlayıcı yeniden kurulur (Kugisaki K-3).
      if (this.pollDueAt <= due) return;
      clearTimeout(this.pollTimer);
    }
    this.pollDueAt = due;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.poll();
    }, delayMs);
  }

  private scheduleWake(delayMs: number): void {
    if (this.wakeTimer !== null) clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(
      () => {
        this.wakeTimer = null;
        this.pump();
      },
      Math.max(0, delayMs),
    );
  }

  /** Pencere kapanan / fotoğrafı kaybolan satırlar kapanır; çok eski kapalı satırlar silinir. */
  private expire(): void {
    const now = this.deps.now();
    const toClose: string[] = [];
    const toDrop: string[] = [];
    for (const job of this.data.jobs) {
      const created = Date.parse(job.wearLogCreatedAt);
      if (job.state === 'closed') {
        if (!Number.isFinite(created) || now - created >= CLOSED_RETENTION_MS) toDrop.push(job.id);
        continue;
      }
      if (job.state === 'sending') continue;
      // Sunucunun işlediği paylaşıma pencere uygulanmaz. Son bilinen hâli "başarısız" olan, hemen
      // sorulabiliyorsa önce doğrulanır; sorulamıyorsa fotoğrafı 24 saatten uzun beklemez.
      if (job.state === 'processing' && (!job.recheck || this.canSend())) continue;
      if (!this.windowOpen(job, now) || !this.hasLocalFile(job)) toClose.push(job.id);
    }
    if (toClose.length > 0) this.close(toClose);
    if (toDrop.length > 0) this.drop(toDrop);
  }

  /** `code`: sunucunun kalıcı ret kodu (K-2, Y1j); yoksa pencere kapandı / yerel fotoğraf yok. */
  private close(ids: readonly string[], code: string | null = null): void {
    const set = new Set(ids);
    for (const job of this.data.jobs) {
      if (set.has(job.id)) {
        this.safeDeleteFile(job.fileUri);
        this.closedThisRun.add(job.id);
      }
    }
    this.update((data) => ({
      ...data,
      jobs: data.jobs.map((job) =>
        set.has(job.id)
          ? {
              ...job,
              state: 'closed',
              fileUri: null,
              acceptedAt: null,
              closedCode: code ?? job.closedCode ?? null,
            }
          : job,
      ),
    }));
  }

  private drop(ids: readonly string[]): void {
    const set = new Set(ids);
    for (const job of this.data.jobs) if (set.has(job.id)) this.safeDeleteFile(job.fileUri);
    this.update((data) => ({ ...data, jobs: data.jobs.filter((job) => !set.has(job.id)) }));
  }

  private patch(id: string, changes: Partial<ShareJob>): void {
    this.update((data) => ({
      ...data,
      jobs: data.jobs.map((job) => (job.id === id ? { ...job, ...changes } : job)),
    }));
  }

  private update(change: (data: ShareQueueData) => ShareQueueData): void {
    this.data = change(this.data);
    this.persist();
    this.emit();
  }

  private persist(): void {
    const owner = this.owner;
    if (owner === null || !this.loaded) return;
    const generation = this.generation;
    const record: StoredShareQueue = { version: 1, owner, data: this.data };
    this.writeChain = this.writeChain
      .then(async () => {
        if (generation !== this.generation) return;
        await this.deps.storage.setItem(SHARE_QUEUE_STORAGE_KEY, JSON.stringify(record));
        this.staleRecord = false;
      })
      .catch(() => undefined);
  }

  /** Yazmalarla aynı sıradadır: sonradan yazılan kaydı silmez. Hata çağıranı durdurmaz. */
  private removeRecord(): Promise<void> {
    this.writeChain = this.writeChain
      .then(() => this.deps.storage.removeItem(SHARE_QUEUE_STORAGE_KEY))
      .then(
        () => {
          this.staleRecord = false;
        },
        () => {
          this.staleRecord = true;
        },
      );
    return this.writeChain;
  }

  /** Kuyruğun yeni sahibi varsa eski kaydın üzerine onun kuyruğu yazılır, yoksa kayıt silinir. */
  private retryRemoval(): void {
    if (!this.staleRecord) return;
    if (this.owner === null) void this.removeRecord();
    else this.persist();
  }

  /** Yalnız testler: yeni açılan uygulama gibi, kayıt henüz hiç okunmadı. */
  resetForTests(): void {
    this.readRun += 1;
    this.staleRecord = false;
    this.readState = 'reading';
    this.owner = null;
    this.data = EMPTY_SHARE_QUEUE;
    this.emit();
  }

  /** Yalnız testler: bekleyen disk yazmaları. */
  flushForTests(): Promise<void> {
    return this.writeChain;
  }

  private stopTimers(): void {
    if (this.wakeTimer !== null) clearTimeout(this.wakeTimer);
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    this.wakeTimer = null;
    this.pollTimer = null;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private safeDeleteFile(uri: string | null): void {
    if (uri === null) return;
    try {
      this.deps.deleteFile(uri);
    } catch {
      // Silinemeyen kopya `deleteAllFiles` ile veya sonraki temizlikte gider.
    }
  }

  private safeDeleteAllFiles(): void {
    try {
      this.deps.deleteAllFiles();
    } catch {
      // Klasör yoksa sorun değil.
    }
  }
}
