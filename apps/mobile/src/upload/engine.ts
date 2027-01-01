// Kalıcı yükleme kuyruğu motoru (mimari 6.1, 8.5; sözleşme 8.1, 8.2, 8.3 `ids`, 8.8; requirements
// KOMBIN-GARDIROP-01 rev. 16.5-16.7).
//
// Kurallar:
// - Kuyruk diske sahibinin kimliğiyle (`Me.id`) yazılır. Açılışta etiket güvenli depodaki önbellek
//   sahibiyle uyuşmazsa (veya etiket yoksa) kuyruk ve yerel kopyalar silinir. Çıkışta, `401`
//   sonrası FARKLI kullanıcı girişinde ve düşen oturumun 7 günü dolunca `clear()` çalışır
//   (session/userData.ts temizleyicisi); aynı kullanıcı girerse kuyruk kaldığı yerden sürer. Kuyruk yalnız oturum sahibi kuyruğun sahibiyse
//   gönderir: önceki kişinin fotoğrafı yeni hesaba asla gitmez.
// - Aynı anda en çok 2 yükleme; her fotoğraf ayrı istek, aynı `Idempotency-Key` ile yeniden denenir.
// - Bağlantı yoksa beklenir ("Yüklenemedi" olmaz); bağlantı gelince sürer.
// - `429 RATE_LIMITED` / `UPLOAD_PROCESSING_LIMIT`: `Retry-After` (yoksa 30 sn) beklenir, aynı
//   anahtarla sürer; kopya denetiminin `429`'u da kuyruğu aynı süre bekletir. Yeni bekleme, süren
//   daha uzun beklemeyi kısaltmaz (`pauseFor`).
// - `429 UPLOAD_FAILURE_LIMIT`, `503 UPLOADS_PAUSED`, `409 WARDROBE_FULL`: kuyruk
//   durur, kalanlar "Yüklenemedi" listesine alınır; o sırada süren istek sonradan beklemeli bir hata
//   alırsa (`hold`) veya kopya kararı kuyruk durmuşken verilirse o satır da. `413`/`422`: dosya
//   adıyla "Eklenmedi".
// - `403 LEGAL_ACCEPTANCE_REQUIRED` / `426` (yükleme, kopya denetimi, yoklama): satır ve fotoğraf
//   durur, kuyruk ağa çıkmaz (api/queueGate.ts). Sözleşme kabul edilince, uygulama öne gelince ya da
//   (güncellemeden sonra) yeniden açılınca aynı anahtarla kendiliğinden sürer (`gateHeld`).
// - Kopya denetimi sunucu hatası (`5xx`, bekleme dışındaki `4xx`, geçersiz yanıt) alırsa denetlenen
//   satırlar "Yüklenemedi" olur, kuyruk durmaz; yeniden deneme önce denetler (rev. 16.42). Kuyruğa
//   daha önce eklenmiş aynı içerik de kopyadır (`earlierCopyIds`).
// - Kabul edilen parça `READY` olana kadar `ids` ile yoklanır; worker `FAILED` yaparsa satır
//   "Yüklenemedi" olur ve yerel kopya yeniden deneme için durur.
// - Uygulama tamamen kapanıp açılınca gönderilmemiş satırlar "Yüklenemedi" listesinde yeniden
//   denenebilir görünür (requirements "Arka plan ve kilit ekranı"); kapıda bekleyenler hariç.
// - Kayıt okunamazsa (disk hatası) yokluk sayılmaz: dosyalara dokunulmaz, üzerine yazılmaz; okuma öne
//   gelişte, bağlantıda ve yeni seçimde yinelenir, arada eklenen satırlar okunan kayda katılır.
// - M3b (telefonda arka plan temizleme) takılma yeri: `onReady` — bugün yerel kopya silinir.
import type { WardrobeItem } from '@kombin/contract';
import { ApiError, NetworkError } from '../api/errors.ts';
import { QueueGate, isGateError } from '../api/queueGate.ts';
import type { KeyValueStorage } from '../query/persister.ts';
import { localFileName, relocateFile } from './localFile.ts';
import {
  EMPTY_QUEUE,
  type FailureKind,
  type PreparedPhoto,
  type QueueData,
  type QueueEntry,
  type QueueReadState,
  type QueueStop,
  type RejectedEntry,
  type StoredQueue,
} from './types.ts';

export const UPLOAD_QUEUE_STORAGE_KEY = 'kombin.upload-queue';

export const MAX_CONCURRENT_UPLOADS = 2;
export const POLL_INTERVAL_MS = 5_000;
export const NETWORK_BACKOFF_MS = 5_000;
/** `Retry-After` gelmezse (sözleşme 8.1: işlenme sınırında 30 sn). */
export const DEFAULT_RETRY_AFTER_SECONDS = 30;
const MAX_IDS_PER_POLL = 50;

export interface EngineDeps {
  readonly storage: KeyValueStorage;
  now(): number;
  isOnline(): boolean;
  /** Oturum açıksa önbelleğin sahibi (`Me.id`), değilse `null`. */
  sessionOwner(): string | null;
  upload(entry: QueueEntry): Promise<WardrobeItem>;
  duplicateCheck(hashes: readonly string[]): Promise<string[]>;
  fetchItems(ids: readonly string[]): Promise<WardrobeItem[]>;
  deleteItem(id: string): Promise<void>;
  /** Kopyanın dosya adından bugünkü tam yolu (kayıttaki yol eskimiş olabilir, localFile.ts). */
  locateFile(fileName: string): string;
  fileExists(uri: string): boolean;
  deleteFile(uri: string): void;
  /** Kuyruğun bütün yerel dosyalarını siler (sahipsiz kalanlar dahil). */
  deleteAllFiles(): void;
  /** Kuyruk klasöründeki dosyalar (açılışta kayıtsız kopyaları silmek için). */
  listFiles?(): string[];
  /** Seçici / küçültme ara dosyaları (orijinallerin önbellek kopyaları). */
  deleteTempFiles?(): void;
  /** Sunucuda gardırop değişti (gardırop sorgularını yenile). */
  onServerChange(): void;
}

/** Kopya denetiminin `429` yanıtında beklenecek süre; başka hatada `null`. */
export function rateLimitWaitMs(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.status !== 429) return null;
  return (error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS) * 1000;
}

/**
 * Kopya denetiminde satırı sırada bekleten hatalar (`429` ve kapı ayrıca ele alınır): ağ hatası,
 * zaman aşımı, oturumun düşmesi (`401` ya da kesilen istek) ve JSON olarak okunamayan `200` (ör. otel
 * Wi-Fi giriş sayfası). Diğerleri, okunan ama bozuk `200` dahil, sunucu hatasıdır.
 */
function isCheckWaitError(error: unknown): boolean {
  if (error instanceof ApiError) return error.status === 401;
  if (error instanceof NetworkError) return true;
  return isRecord(error) && (error.name === 'AbortError' || error.name === 'SyntaxError');
}

export type RemoveResult = 'removed' | 'offline' | 'error';

export interface RetryAvailability {
  readonly enabled: boolean;
  readonly reason: 'limit' | 'full' | null;
  readonly reopenAt: number | null;
}

const ACTIVE_STATES = new Set(['queued', 'uploading', 'waiting', 'duplicate', 'sent']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Durmuş kuyrukta gönderilemeyen satırın "Yüklenemedi" nedeni. */
function stoppedFailure(stop: QueueStop | null): FailureKind {
  return stop?.code === 'WARDROBE_FULL' ? 'full' : 'retry';
}

/** Süresi dolmuş günlük sınır durma sayılmaz. */
function unexpired(stop: QueueStop | null, now: number): QueueStop | null {
  return stop?.code === 'UPLOAD_FAILURE_LIMIT' && stop.reopenAt <= now ? null : stop;
}

export class UploadEngine {
  private data: QueueData = EMPTY_QUEUE;
  private owner: string | null = null;
  /** `ready` değilken klasördeki hangi dosyaların kuyruğa ait olduğu bilinmez, kayda yazılmaz. */
  private readState: QueueReadState = 'reading';
  /** Yalnız son başlatılan okumanın sonucu işlenir. */
  private readRun = 0;
  /** Yasal kabul ya da sürüm kapısı: `resume()`'a kadar istek gitmez. */
  private readonly gate = new QueueGate();
  private readonly listeners = new Set<() => void>();
  private pauseUntil = 0;
  private inFlight = 0;
  private checking = false;
  private polling = false;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  /** Günlük sınırın açılış zamanı: geri çekilme zamanlayıcısından ayrıdır, onu ezmez (K-1). */
  private reopenTimer: ReturnType<typeof setTimeout> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  /** Silinmesi gereken kayıt silinemedi, diskte duruyor: yeniden okunmaz, `resume()` yine dener. */
  private staleRecord = false;
  /** `clear()` her çağrıda artar: eski kuşağın süren isteklerinin sonucu yok sayılır. */
  private generation = 0;

  constructor(private readonly deps: EngineDeps) {}

  // ---------- Okuma ----------

  getSnapshot = (): QueueData => this.data;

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

  /** Izgaradaki `FAILED` parça için kuyruk satırı (`clientUploadId` = `Idempotency-Key`). */
  entryForUpload(uploadId: string): QueueEntry | undefined {
    return this.data.entries.find((entry) => entry.id === uploadId);
  }

  /** Satırın fotoğrafı telefonda mı (yeniden denenebilir mi)? */
  hasLocalFile(entry: QueueEntry): boolean {
    return entry.fileUri !== null && this.deps.fileExists(entry.fileUri);
  }

  /** "Tekrar dene" / "Tümünü tekrar dene" açık mı (requirements "Kuyruk durunca pasif")? */
  retryAvailability(now = this.deps.now()): RetryAvailability {
    const stop = this.data.stop;
    if (stop?.code === 'UPLOAD_FAILURE_LIMIT' && now < stop.reopenAt) {
      return { enabled: false, reason: 'limit', reopenAt: stop.reopenAt };
    }
    if (stop?.code === 'WARDROBE_FULL') return { enabled: false, reason: 'full', reopenAt: null };
    return { enabled: true, reason: null, reopenAt: null };
  }

  // ---------- Yaşam döngüsü ----------

  /**
   * Açılışta bir kez, kalıcı önbellek sahibi okunduktan sonra (`owner` = güvenli depodaki etiket).
   * Etiket yoksa veya kayıttaki sahip farklıysa kayıt ve yerel kopyalar silinir.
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
    this.data = EMPTY_QUEUE;
    this.emit();
  }

  /** Açılışta okunamamış kaydı yeniden okur. */
  private async reload(): Promise<void> {
    const owner = this.deps.sessionOwner();
    if (owner === null) return;
    await this.read(owner, false);
    if (this.loaded) this.schedulePoll(0);
  }

  /**
   * `cleanup`: kayıtsız dosyalar da silinir. Uygulama kullanılırken yinelenen okumada silinmez:
   * klasörde o sırada hazırlanan, kuyruğa verilmemiş seçim olabilir.
   */
  private async read(owner: string | null, cleanup: boolean): Promise<void> {
    const generation = this.generation;
    this.readRun += 1;
    const run = this.readRun;
    const current = () => generation === this.generation && run === this.readRun;
    let stored: StoredQueue | null = null;
    let raw: string | null;
    try {
      raw = await this.deps.storage.getItem(UPLOAD_QUEUE_STORAGE_KEY);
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
          Array.isArray(parsed.data.entries) &&
          parsed.data.entries.every(isRecord)
        ) {
          stored = parsed as unknown as StoredQueue;
        }
      } catch {
        stored = null;
      }
    }
    if (!current()) return;
    // Kayıt okunamazken eklenen satırlar yalnız bellektedir.
    const held = this.loaded || this.owner !== owner ? [] : this.data.entries;
    this.readState = 'ready';
    this.owner = owner;
    const records = (stored?.data.entries ?? []).map((entry) =>
      relocateFile(entry, (name) => this.deps.locateFile(name)),
    );

    if (stored === null || owner === null || stored.owner !== owner) {
      // Etiketsiz, okunamayan veya başka kullanıcının kuyruğu: "farklı kullanıcı" gibi silinir.
      // Kayıt hiç yoksa da klasör boşaltılır (kayıt yazılmadan kapanmış uygulamanın sahipsiz kopyaları).
      for (const entry of records) this.safeDeleteFile(entry.fileUri);
      if (held.length > 0) {
        if (cleanup) this.pruneFiles();
        this.persist();
        this.emit();
        this.pump();
        return;
      }
      if (cleanup) this.safeDeleteAllFiles();
      this.data = EMPTY_QUEUE;
      this.emit();
      if (raw !== null) await this.removeRecord();
      return;
    }

    const now = this.deps.now();
    let unseen = stored.data.unseenFailures === true;
    // Durmuş kuyrukta satır sırada bırakılmaz: kendiliğinden gönderilemezdi.
    // Kayıt geç okunduysa (`held`) geçerli durma bellektekidir.
    const stop = unexpired(stored.data.stop, now);
    const activeStop = held.length > 0 ? unexpired(this.data.stop, now) : stop;
    const gateHeld = stored.data.gateHeld === true && stop === null && activeStop === null;
    const entries = records.map((entry): QueueEntry => {
      if (entry.state === 'queued' || entry.state === 'uploading' || entry.state === 'waiting') {
        if (gateHeld) return { ...entry, state: 'queued', waitReason: null };
        // Uygulama kapandı: gönderilmemişler "Yüklenemedi" listesinde yeniden denenebilir.
        unseen = true;
        return {
          ...entry,
          state: 'failed',
          failure: stoppedFailure(activeStop),
          waitReason: null,
        };
      }
      return entry;
    });
    if (held.length > 0) {
      // İlerleme, sonuç listeleri ve durma nedeni yeni seçiminkidir; sınır sürüyorsa sunucu söyler.
      this.data = {
        ...this.data,
        entries: [...entries, ...held],
        unseenFailures: unseen || this.data.unseenFailures,
        gateHeld: gateHeld || this.data.gateHeld === true,
      };
    } else {
      this.data = {
        ...EMPTY_QUEUE,
        ...stored.data,
        entries,
        stop,
        unseenFailures: unseen,
        gateHeld,
      };
    }
    // Hazırlanırken kapanan uygulamanın kopyaları (Kugisaki M3a K-2, Ö-2).
    if (cleanup) this.pruneFiles();
    const loadedStop = this.data.stop;
    if (loadedStop?.code === 'UPLOAD_FAILURE_LIMIT') this.scheduleReopen(loadedStop.reopenAt);
    this.persist();
    this.emit();
    this.pump();
  }

  /**
   * Kayıttaki satırlara ait olmayan kopyaları ve seçici ara dosyalarını siler. Kuyruk henüz
   * yüklenmediyse hangi kopyaların ona ait olduğu bilinmez, dokunulmaz.
   */
  pruneFiles(): void {
    if (!this.loaded) return;
    // Dosya adıyla (`<id>.jpg`) karşılaştırılır: iOS aynı dosyayı `/private/var` ↔ `/var`,
    // `file:///` ↔ `file:/` biçimleriyle verebilir; tam yol karşılaştırması kuyruğun kendi
    // kopyalarını silerdi (Kugisaki M3a 2. tur madde 1).
    const referenced = new Set(
      this.data.entries.flatMap((entry) =>
        entry.fileUri === null ? [] : [localFileName(entry.fileUri)],
      ),
    );
    try {
      for (const uri of this.deps.listFiles?.() ?? []) {
        if (!referenced.has(localFileName(uri))) this.safeDeleteFile(uri);
      }
      this.deps.deleteTempFiles?.();
    } catch {
      // Klasör okunamazsa sonraki açılışta yeniden denenir.
    }
  }

  /** Çıkış, hesap silme, farklı kullanıcı girişi, 7 günün dolması (session/userData.ts). */
  async clear(): Promise<void> {
    this.generation += 1;
    this.stopTimers();
    const entries = this.data.entries;
    this.data = EMPTY_QUEUE;
    this.owner = null;
    this.readState = 'ready';
    this.gate.open();
    this.inFlight = 0;
    this.checking = false;
    this.polling = false;
    this.pauseUntil = 0;
    for (const entry of entries) this.safeDeleteFile(entry.fileUri);
    this.safeDeleteAllFiles();
    await this.removeRecord();
    this.emit();
  }

  /** Bağlantı geldi, uygulama öne geldi, oturum açıldı veya sözleşme kabul edildi. */
  resume(): void {
    this.gate.open();
    if (!this.loaded) void this.reload();
    this.retryRemoval();
    this.pump();
    this.schedulePoll(0);
  }

  // ---------- Kullanıcı eylemleri ----------

  /** Telefonda hazırlanmış seçim (prepare.ts) kuyruğa eklenir. */
  enqueue(
    photos: readonly PreparedPhoto[],
    options: {
      duplicateChecked: boolean;
      rejected?: readonly RejectedEntry[];
      fullRejected?: readonly RejectedEntry[];
      batchLimitNotice?: boolean;
      /** Seçim sırasındaki kopya denetimi `429` aldı: kuyruk bu kadar bekler. */
      waitMs?: number | null;
    },
  ): void {
    const sessionOwner = this.deps.sessionOwner();
    if (sessionOwner === null) {
      for (const photo of photos) this.safeDeleteFile(photo.fileUri);
      return;
    }
    if (this.owner !== sessionOwner) {
      // Savunma: başka sahibin kuyruğu yeni kişiye karışmaz (olağanda temizleyici zaten sildi).
      for (const entry of this.data.entries) this.safeDeleteFile(entry.fileUri);
      this.data = EMPTY_QUEUE;
      this.owner = sessionOwner;
    }
    const now = this.deps.now();
    const limitActive = this.retryAvailability(now).reason === 'limit';
    const batchId = photos[0]?.id ?? `batch-${now}`;
    const added = photos.map((photo): QueueEntry => ({
      id: photo.id,
      batchId,
      fileName: photo.fileName,
      fileUri: photo.fileUri,
      sourceHash: photo.sourceHash,
      state: limitActive ? 'failed' : 'queued',
      serverItemId: null,
      failure: limitActive ? 'retry' : null,
      waitReason: null,
      duplicateChecked: options.duplicateChecked,
      createdAt: now,
    }));
    this.update((data) => {
      const active = data.entries.some((entry) => ACTIVE_STATES.has(entry.state));
      const keepStop = data.stop?.code === 'UPLOAD_FAILURE_LIMIT' && limitActive;
      return {
        ...data,
        entries: [...data.entries, ...added],
        stop: keepStop ? data.stop : null,
        progress: active
          ? { total: data.progress.total + added.length, uploaded: data.progress.uploaded }
          : { total: added.length, uploaded: 0 },
        rejected: active
          ? [...data.rejected, ...(options.rejected ?? [])]
          : [...(options.rejected ?? [])],
        fullRejected: active
          ? [...data.fullRejected, ...(options.fullRejected ?? [])]
          : [...(options.fullRejected ?? [])],
        batchLimitNotice: (active && data.batchLimitNotice) || options.batchLimitNotice === true,
        unseenFailures: limitActive ? true : data.unseenFailures,
        gateHeld: active && data.gateHeld === true,
      };
    });
    this.reopenGate();
    if (options.waitMs != null) this.pauseFor(options.waitMs);
    if (!this.loaded) void this.reload();
    this.pump();
  }

  /** Tek satırı yeniden sıraya alır (aynı `Idempotency-Key`). */
  retry(id: string): boolean {
    if (!this.prepareRetry()) return false;
    const entry = this.entryForUpload(id);
    if (!entry || entry.state !== 'failed' || !this.hasLocalFile(entry)) return false;
    this.requeue([id]);
    return true;
  }

  /** "Tümünü tekrar dene": fotoğrafı telefonda olmayan satırlar atlanır. */
  retryAll(): number {
    if (!this.prepareRetry()) return 0;
    const ids = this.data.entries
      .filter((entry) => entry.state === 'failed' && this.hasLocalFile(entry))
      .map((entry) => entry.id);
    this.requeue(ids);
    return ids.length;
  }

  /**
   * "Kaldır" (onaysız; sözleşme 8.8 "İstemci"). Sunucu kaydı varsa önce silinir (`204`/`404`
   * başarı), sonra telefondaki satır ve kopya. Sunucuya hiç ulaşmamış satırda bağlantı gerekmez.
   * Satır o anda yeniden yükleniyorsa (Tümünü tekrar dene ile yarış) yalnız eski kayıt silinir;
   * yeni kayıt sürer ve hata gösterilmez.
   */
  async remove(id: string): Promise<RemoveResult> {
    const entry = this.entryForUpload(id);
    if (!entry) return 'removed';
    if (entry.serverItemId !== null) {
      const result = await this.deleteOnServer(entry.serverItemId);
      if (result !== 'removed') return result;
    }
    const current = this.entryForUpload(id);
    if (!current) return 'removed';
    if (current.state === 'uploading' || current.serverItemId !== entry.serverItemId) {
      return 'removed';
    }
    this.dropEntries([id]);
    this.deps.onServerChange();
    return 'removed';
  }

  /** Izgarada fotoğrafı telefonda olmayan `FAILED` parçanın "Kaldır"ı. */
  async removeServerItem(itemId: string): Promise<RemoveResult> {
    const result = await this.deleteOnServer(itemId);
    if (result !== 'removed') return result;
    const ids = this.data.entries
      .filter((entry) => entry.serverItemId === itemId && entry.state !== 'uploading')
      .map((entry) => entry.id);
    if (ids.length > 0) this.dropEntries(ids);
    this.deps.onServerChange();
    return 'removed';
  }

  /**
   * Bağlantısız seçimin kopya kararı: "Ekleme" satırı kaldırır, "Yine de ekle" sıraya alır. Kuyruk
   * durmuşsa satır "Yüklenemedi"ye alınır; karar satırda kalır (`duplicateChecked`), yeniden
   * denemede kopya sorusu tekrar çıkmaz.
   */
  resolveDuplicates(decisions: Readonly<Record<string, 'skip' | 'add'>>): void {
    const skip = Object.keys(decisions).filter((id) => decisions[id] === 'skip');
    const add = new Set(Object.keys(decisions).filter((id) => decisions[id] === 'add'));
    if (skip.length > 0) this.dropEntries(skip);
    const stop = this.currentStop();
    if (stop !== null) {
      const ids = this.data.entries
        .filter((entry) => add.has(entry.id) && entry.state === 'duplicate')
        .map((entry) => entry.id);
      if (ids.length > 0) this.failEntries(ids, stoppedFailure(stop));
      return;
    }
    this.update((data) => ({
      ...data,
      entries: data.entries.map((entry) =>
        add.has(entry.id) && entry.state === 'duplicate'
          ? { ...entry, state: 'queued', duplicateChecked: true }
          : entry,
      ),
    }));
    this.pump();
  }

  /** Yükleme ekranı açıldı: "Yükleme bitti · n yüklenemedi" şeridi kalkar. */
  markSeen(): void {
    if (!this.data.unseenFailures && !this.data.batchLimitNotice) return;
    this.update((data) => ({ ...data, unseenFailures: false }));
  }

  /** "Bir seferde en fazla 50…" kutusu kapatıldı. */
  dismissBatchNotice(): void {
    if (!this.data.batchLimitNotice) return;
    this.update((data) => ({ ...data, batchLimitNotice: false }));
  }

  /** `GET /wardrobe/stats` geldi: gardırop dolu durması yer açılınca kalkar. */
  notifyCapacity(total: number, limit: number): void {
    if (this.data.stop?.code === 'WARDROBE_FULL' && total < limit) {
      this.update((data) => ({ ...data, stop: null }));
    }
  }

  /** Telefonda bekleyen (henüz sunucuya ulaşmamış) satır sayısı: kota ön denetimi (G-04 K-2). */
  pendingLocalCount(): number {
    return this.data.entries.filter(
      (entry) =>
        entry.state === 'queued' ||
        entry.state === 'uploading' ||
        entry.state === 'waiting' ||
        entry.state === 'duplicate',
    ).length;
  }

  /** Telefondaki kuyrukta bekleyen özetler (ön denetimde kopya sayılır). */
  queuedHashes(): Set<string> {
    return new Set(
      this.data.entries
        .filter((entry) => this.countsAsCopy(entry))
        .map((entry) => entry.sourceHash),
    );
  }

  // ---------- İç işleyiş ----------

  /** Fotoğrafı telefonda kalmamış "Yüklenemedi" satırı yeniden gönderilemez, kopya sayılmaz. */
  private countsAsCopy(entry: QueueEntry): boolean {
    return entry.state !== 'failed' || this.hasLocalFile(entry);
  }

  /** Aynı içeriği kuyruğa daha önce eklenmiş satırlar (kuyruk ekleme sırasındadır). */
  private earlierCopyIds(): Set<string> {
    const seen = new Set<string>();
    const copies = new Set<string>();
    for (const entry of this.data.entries) {
      if (seen.has(entry.sourceHash)) copies.add(entry.id);
      else if (this.countsAsCopy(entry)) seen.add(entry.sourceHash);
    }
    return copies;
  }

  /** Kişinin yeni seçimi ya da "Tekrar dene"si kapıyı bir kez daha yoklar. */
  private reopenGate(): void {
    const wasClosed = this.gate.isClosed;
    this.gate.open();
    if (wasClosed) this.schedulePoll(0);
  }

  /** Kapı yanıtı: kuyruk bekler ve bu, uygulama kapanıp açılınca da bilinir. */
  private holdAtGate(ticket: number): void {
    this.gate.close(ticket);
    if (this.data.gateHeld !== true) this.update((data) => ({ ...data, gateHeld: true }));
  }

  /** Sunucu isteği kabul etti: kapı kalkmış. */
  private passedGate(): void {
    if (this.data.gateHeld !== true || this.gate.isClosed) return;
    this.update((data) => ({ ...data, gateHeld: false }));
  }

  private canSend(): boolean {
    return (
      !this.gate.isClosed &&
      this.owner !== null &&
      this.deps.sessionOwner() === this.owner &&
      this.deps.isOnline() &&
      this.data.stop === null
    );
  }

  /** Geçerli durma; süresi dolmuş günlük sınır görüldüğü anda kalkar. */
  private currentStop(): QueueStop | null {
    const stop = unexpired(this.data.stop, this.deps.now());
    if (stop !== this.data.stop) this.update((data) => ({ ...data, stop }));
    return stop;
  }

  private pump(): void {
    this.currentStop();
    if (!this.canSend()) return;
    const now = this.deps.now();
    if (now < this.pauseUntil) {
      this.scheduleWake(this.pauseUntil - now);
      return;
    }
    // Bekleyen satırlar beklemeden çıkar (aynı anahtarla yeniden gönderilir).
    if (this.data.entries.some((entry) => entry.state === 'waiting')) {
      this.update((data) => ({
        ...data,
        entries: data.entries.map((entry) =>
          entry.state === 'waiting' ? { ...entry, state: 'queued' } : entry,
        ),
      }));
    }
    const unchecked = this.data.entries.filter(
      (entry) => entry.state === 'queued' && !entry.duplicateChecked,
    );
    if (unchecked.length > 0 && !this.checking) void this.runDuplicateCheck(unchecked);
    while (this.inFlight < MAX_CONCURRENT_UPLOADS) {
      const next = this.data.entries.find(
        (entry) => entry.state === 'queued' && entry.duplicateChecked,
      );
      if (!next) break;
      if (!this.hasLocalFile(next)) {
        // Kopya kayboldu (sistem önbelleği temizledi): yüklenmez, satır "Fotoğraf bu telefonda
        // yok" + "Kaldır" olur.
        this.failEntries([next.id], 'retry');
        continue;
      }
      void this.start(next);
    }
  }

  private async runDuplicateCheck(entries: readonly QueueEntry[]): Promise<void> {
    const generation = this.generation;
    const ticket = this.gate.ticket();
    this.checking = true;
    const hashes = [...new Set(entries.map((entry) => entry.sourceHash))].slice(0, 50);
    const checked = new Set(
      entries.filter((entry) => hashes.includes(entry.sourceHash)).map((entry) => entry.id),
    );
    // Önceki satır denetim sürerken yüklenip kuyruktan kalkabilir: istek anındaki eşleşme de sayılır.
    const copiesAtSend = this.earlierCopyIds();
    try {
      const existing = new Set(await this.deps.duplicateCheck(hashes));
      if (generation !== this.generation) return;
      this.passedGate();
      const copiesNow = this.earlierCopyIds();
      this.update((data) => ({
        ...data,
        entries: data.entries.map((entry) => {
          if (!checked.has(entry.id) || entry.state !== 'queued') return entry;
          return existing.has(entry.sourceHash) ||
            copiesAtSend.has(entry.id) ||
            copiesNow.has(entry.id)
            ? { ...entry, state: 'duplicate', duplicateChecked: true }
            : { ...entry, duplicateChecked: true };
        }),
      }));
    } catch (error) {
      if (generation !== this.generation) return;
      const waitMs = rateLimitWaitMs(error);
      if (isGateError(error)) this.holdAtGate(ticket);
      else if (waitMs !== null) this.pauseFor(waitMs);
      else if (isCheckWaitError(error)) this.backoffAfter();
      else {
        const ids = this.data.entries
          .filter((entry) => checked.has(entry.id) && entry.state === 'queued')
          .map((entry) => entry.id);
        if (ids.length > 0) this.failEntries(ids, 'retry');
      }
    } finally {
      if (generation === this.generation) {
        this.checking = false;
        this.pump();
      }
    }
  }

  private async start(entry: QueueEntry): Promise<void> {
    const generation = this.generation;
    const ticket = this.gate.ticket();
    this.inFlight += 1;
    this.patch(entry.id, { state: 'uploading', waitReason: null });
    try {
      const item = await this.deps.upload(entry);
      if (generation !== this.generation) return;
      this.passedGate();
      this.accepted(entry.id, item);
    } catch (error) {
      if (generation !== this.generation) return;
      this.uploadFailed(entry.id, error, ticket);
    } finally {
      if (generation === this.generation) {
        this.inFlight -= 1;
        this.pump();
      }
    }
  }

  private accepted(id: string, item: WardrobeItem): void {
    this.update((data) => ({
      ...data,
      progress: { ...data.progress, uploaded: data.progress.uploaded + 1 },
      entries: data.entries.map((entry) =>
        entry.id === id
          ? { ...entry, state: 'sent', serverItemId: item.id, failure: null, waitReason: null }
          : entry,
      ),
    }));
    this.deps.onServerChange();
    this.applyServerItems([item]);
    this.schedulePoll(POLL_INTERVAL_MS);
  }

  private uploadFailed(id: string, error: unknown, ticket: number): void {
    if (isGateError(error)) {
      this.hold(id, { state: 'queued' });
      this.holdAtGate(ticket);
      return;
    }
    if (error instanceof ApiError) {
      const retryAfterMs = (error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS) * 1000;
      if (error.status === 401) {
        // Oturum düştü: satır sırada kalır; aynı kullanıcı yeniden girince sürer.
        this.hold(id, { state: 'queued' });
        return;
      }
      if (error.code === 'RATE_LIMITED' || error.code === 'UPLOAD_PROCESSING_LIMIT') {
        this.hold(id, {
          state: 'waiting',
          waitReason: error.code === 'RATE_LIMITED' ? 'rate' : 'processing',
        });
        this.pauseFor(retryAfterMs);
        return;
      }
      if (error.code === 'UPLOAD_FAILURE_LIMIT') {
        this.stopQueue(
          { code: 'UPLOAD_FAILURE_LIMIT', reopenAt: this.deps.now() + retryAfterMs },
          'retry',
          id,
        );
        return;
      }
      if (error.code === 'UPLOADS_PAUSED') {
        this.stopQueue({ code: 'UPLOADS_PAUSED' }, 'retry', id);
        return;
      }
      if (error.code === 'WARDROBE_FULL') {
        this.stopQueue({ code: 'WARDROBE_FULL' }, 'full', id);
        return;
      }
      if (error.status === 413 || error.status === 422) {
        const entry = this.entryForUpload(id);
        this.dropEntries([id], {
          reject: { id, fileName: entry?.fileName ?? '', reason: error.message },
        });
        return;
      }
      this.failEntries([id], 'retry');
      return;
    }
    // Ağ hatası (bağlantı koptu, zaman aşımı, uygulama arka plandayken kesilen istek): satır sırada
    // kalır; bağlantı varsa kısa bir beklemeden sonra aynı anahtarla yeniden denenir.
    this.hold(id, { state: 'queued' });
    this.backoffAfter();
  }

  /**
   * Satır kendiliğinden sürmek üzere bekletilir. Kuyruk bu istek sürerken durduysa bekleyen satırı
   * gönderecek kimse yoktur: `stopQueue`'nun sıradakilere yaptığı gibi "Yüklenemedi"ye alınır.
   */
  private hold(id: string, waiting: Partial<QueueEntry>): void {
    const stop = this.currentStop();
    if (stop === null) this.patch(id, waiting);
    else this.failEntries([id], stoppedFailure(stop));
  }

  private backoffAfter(): void {
    if (!this.deps.isOnline()) return;
    this.pauseFor(NETWORK_BACKOFF_MS);
  }

  /** Kuyruk en az bu kadar bekler; süren daha uzun bekleme kısalmaz. */
  private pauseFor(ms: number): void {
    const now = this.deps.now();
    this.pauseUntil = Math.max(this.pauseUntil, now + ms);
    this.scheduleWake(this.pauseUntil - now);
  }

  private stopQueue(stop: NonNullable<QueueData['stop']>, kind: FailureKind, id: string): void {
    const ids = this.data.entries
      // Süren istekler kendi yanıtlarıyla sonuçlanır; sırada ve beklemede olanlar listeye alınır.
      .filter((entry) => entry.id === id || entry.state === 'queued' || entry.state === 'waiting')
      .map((entry) => entry.id);
    this.update((data) => ({ ...data, stop }));
    this.failEntries(ids, kind);
    if (stop.code === 'UPLOAD_FAILURE_LIMIT') this.scheduleReopen(stop.reopenAt);
  }

  /** Günlük sınır açılınca düğmeler açılır (görünüm yeniden çizilir); ayrı zamanlayıcı. */
  private scheduleReopen(at: number): void {
    if (this.reopenTimer !== null) clearTimeout(this.reopenTimer);
    this.reopenTimer = setTimeout(
      () => {
        this.reopenTimer = null;
        this.emit();
        this.pump();
      },
      Math.max(0, at - this.deps.now()),
    );
  }

  private failEntries(ids: readonly string[], kind: FailureKind): void {
    const set = new Set(ids);
    this.update((data) => ({
      ...data,
      unseenFailures: true,
      entries: data.entries.map((entry) =>
        set.has(entry.id) ? { ...entry, state: 'failed', failure: kind, waitReason: null } : entry,
      ),
    }));
  }

  private prepareRetry(): boolean {
    const availability = this.retryAvailability();
    if (!availability.enabled) return false;
    if (this.data.stop !== null) this.update((data) => ({ ...data, stop: null }));
    return true;
  }

  /**
   * `duplicateChecked` korunur: denetimi hiç yapılmamış satır gönderilmeden önce denetlenir, "Yine de
   * ekle" kararı verilmiş satıra soru yeniden sorulmaz.
   */
  private requeue(ids: readonly string[]): void {
    if (ids.length === 0) return;
    this.reopenGate();
    const set = new Set(ids);
    this.update((data) => ({
      ...data,
      entries: data.entries.map((entry) =>
        set.has(entry.id) ? { ...entry, state: 'queued', failure: null, waitReason: null } : entry,
      ),
    }));
    this.pump();
  }

  private async deleteOnServer(itemId: string): Promise<RemoveResult> {
    try {
      await this.deps.deleteItem(itemId);
      return 'removed';
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return 'removed';
      if (error instanceof NetworkError) return 'offline';
      return 'error';
    }
  }

  /** Satırları ve yerel kopyalarını siler; sunucuya ulaşmamış satır ilerleme toplamından düşer. */
  private dropEntries(ids: readonly string[], options: { reject?: RejectedEntry } = {}): void {
    const set = new Set(ids);
    const dropped = this.data.entries.filter((entry) => set.has(entry.id));
    for (const entry of dropped) this.safeDeleteFile(entry.fileUri);
    const notUploaded = dropped.filter((entry) => entry.state !== 'sent').length;
    this.update((data) => ({
      ...data,
      entries: data.entries.filter((entry) => !set.has(entry.id)),
      progress: {
        total: Math.max(0, data.progress.total - notUploaded),
        uploaded: data.progress.uploaded,
      },
      rejected: options.reject ? [...data.rejected, options.reject] : data.rejected,
    }));
  }

  /** Yoklama veya yükleme yanıtındaki parça durumunu satırlara işler. */
  private applyServerItems(items: readonly WardrobeItem[], polledIds?: readonly string[]): void {
    const byId = new Map(items.map((item) => [item.id, item]));
    const ready: string[] = [];
    const failed: string[] = [];
    const missing: string[] = [];
    for (const entry of this.data.entries) {
      if (entry.state !== 'sent' || entry.serverItemId === null) continue;
      const item = byId.get(entry.serverItemId);
      if (!item) {
        if (polledIds?.includes(entry.serverItemId)) missing.push(entry.id);
        continue;
      }
      if (item.status === 'READY') ready.push(entry.id);
      else if (item.status === 'FAILED') failed.push(entry.id);
    }
    if (ready.length > 0) this.onReady(ready);
    if (missing.length > 0) this.dropEntries(missing);
    if (failed.length > 0) {
      this.update((data) => ({
        ...data,
        progress: {
          ...data.progress,
          uploaded: Math.max(0, data.progress.uploaded - failed.length),
        },
      }));
      this.failEntries(failed, 'retry');
    }
    if (ready.length + failed.length + missing.length > 0) this.deps.onServerChange();
  }

  /**
   * Parça hazır: satır biter. M3b takılma yeri — telefonda arka plan temizleme gelince yerel kopya
   * burada temizleme kuyruğuna devredilir (requirements KOMBIN-GARDIROP-05 "yerel kopya"); bugün
   * silinir.
   */
  private onReady(ids: readonly string[]): void {
    const set = new Set(ids);
    for (const entry of this.data.entries) {
      if (set.has(entry.id)) this.safeDeleteFile(entry.fileUri);
    }
    this.update((data) => ({
      ...data,
      entries: data.entries.filter((entry) => !set.has(entry.id)),
    }));
  }

  private async poll(): Promise<void> {
    if (this.polling) return;
    const ids = this.data.entries
      .filter((entry) => entry.state === 'sent' && entry.serverItemId !== null)
      .map((entry) => entry.serverItemId as string)
      .slice(0, MAX_IDS_PER_POLL);
    if (ids.length === 0) return;
    if (this.owner === null || this.deps.sessionOwner() !== this.owner || !this.deps.isOnline()) {
      return;
    }
    if (this.gate.isClosed) return;
    const generation = this.generation;
    const ticket = this.gate.ticket();
    this.polling = true;
    try {
      const items = await this.deps.fetchItems(ids);
      if (generation !== this.generation) return;
      this.passedGate();
      this.applyServerItems(items, ids);
    } catch (error) {
      if (generation === this.generation && isGateError(error)) this.holdAtGate(ticket);
      // Diğer hatalar: bir sonraki yoklamada yeniden denenir.
    } finally {
      if (generation === this.generation) {
        this.polling = false;
        if (this.data.entries.some((entry) => entry.state === 'sent')) {
          this.schedulePoll(POLL_INTERVAL_MS);
        }
      }
    }
  }

  private schedulePoll(delayMs: number): void {
    if (this.pollTimer !== null) {
      if (delayMs > 0) return;
      clearTimeout(this.pollTimer);
    }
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
        // Günlük sınırın açılış saati geldiyse düğmeler açılır (görünüm yeniden çizilir).
        this.emit();
        this.pump();
      },
      Math.max(0, delayMs),
    );
  }

  private stopTimers(): void {
    if (this.wakeTimer !== null) clearTimeout(this.wakeTimer);
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    if (this.reopenTimer !== null) clearTimeout(this.reopenTimer);
    this.wakeTimer = null;
    this.pollTimer = null;
    this.reopenTimer = null;
  }

  private patch(id: string, changes: Partial<QueueEntry>): void {
    this.update((data) => ({
      ...data,
      entries: data.entries.map((entry) => (entry.id === id ? { ...entry, ...changes } : entry)),
    }));
  }

  private update(change: (data: QueueData) => QueueData): void {
    this.data = change(this.data);
    this.persist();
    this.emit();
  }

  private persist(): void {
    const owner = this.owner;
    if (owner === null || !this.loaded) return;
    const generation = this.generation;
    const record: StoredQueue = { version: 1, owner, data: this.data };
    this.writeChain = this.writeChain
      .then(async () => {
        if (generation !== this.generation) return;
        await this.deps.storage.setItem(UPLOAD_QUEUE_STORAGE_KEY, JSON.stringify(record));
        this.staleRecord = false;
      })
      .catch(() => undefined);
  }

  /** Yazmalarla aynı sıradadır: sonradan yazılan kaydı silmez. Hata çağıranı durdurmaz. */
  private removeRecord(): Promise<void> {
    this.writeChain = this.writeChain
      .then(() => this.deps.storage.removeItem(UPLOAD_QUEUE_STORAGE_KEY))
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
    this.data = EMPTY_QUEUE;
    this.emit();
  }

  /** Yalnız testler: bekleyen disk yazmaları. */
  flushForTests(): Promise<void> {
    return this.writeChain;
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
