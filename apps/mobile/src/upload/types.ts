// Kalıcı yükleme kuyruğu tipleri (mimari 6.1, 8.5; sözleşme 8.1; requirements KOMBIN-GARDIROP-01).

/**
 * - `queued`: sırada (bağlantı yoksa da burada bekler; "Yüklenemedi" olmaz).
 * - `uploading`: istek sürüyor (aynı anda en çok 2).
 * - `waiting`: `429 RATE_LIMITED` / `UPLOAD_PROCESSING_LIMIT`: `Retry-After` sonra kendiliğinden.
 * - `duplicate`: bağlantısız seçimin kopya denetimi eşleşti; kişinin kararını bekler.
 * - `sent`: sunucu kabul etti (`202`/`200`); parça `READY` olana kadar `ids` ile yoklanır. Worker
 *   parçayı `FAILED` yaparsa yeniden denenebilsin diye yerel kopya bu sürede tutulur.
 * - `failed`: "Yüklenemedi" listesinde (tek dokunuşla aynı `Idempotency-Key` ile yeniden).
 */
export type EntryState = 'queued' | 'uploading' | 'waiting' | 'duplicate' | 'sent' | 'failed';

/** `full`: `409 WARDROBE_FULL` ile gönderilemedi ("Gardırobun dolu"); diğerleri `retry`. */
export type FailureKind = 'retry' | 'full';

export type WaitReason = 'processing' | 'rate';

export interface QueueEntry {
  /** İstemcinin ürettiği yükleme kimliği = `Idempotency-Key` (UUID v4, sözleşme 1.10). */
  readonly id: string;
  /** Aynı seçimden gelenler (bağlantısız seçimin kopya denetimi seçim başına yapılır). */
  readonly batchId: string;
  readonly fileName: string;
  /**
   * Uygulama klasöründeki küçültülmüş JPEG kopyası; `null` = telefonda yok. Diskten okunan kayıtta
   * yalnız dosya adı geçerlidir, yol okurken yeniden kurulur (localFile.ts).
   */
  readonly fileUri: string | null;
  /** Orijinal dosyanın SHA-256'sı (8.1 `sourceHash`, 8.2). */
  readonly sourceHash: string;
  readonly state: EntryState;
  /** Sunucudaki parça kimliği (kabulden sonra; "Kaldır" 8.8 ile siler). */
  readonly serverItemId: string | null;
  readonly failure: FailureKind | null;
  readonly waitReason: WaitReason | null;
  /** Kopya denetimi yapıldı mı (seçim anında bağlantı varsa ön denetimde yapılır). */
  readonly duplicateChecked: boolean;
  readonly createdAt: number;
}

/** "Eklenmedi" (25 MB, tür, 413/422): yeniden denenmez, ilerleme toplamına girmez. */
export interface RejectedEntry {
  readonly id: string;
  readonly fileName: string;
  readonly reason: string;
}

/** Kuyruğu durduran sunucu yanıtı (sözleşme 8.1 "İstemci kuyruk davranışı"). */
export type QueueStop =
  | { readonly code: 'UPLOAD_FAILURE_LIMIT'; readonly reopenAt: number }
  | { readonly code: 'UPLOADS_PAUSED' }
  | { readonly code: 'WARDROBE_FULL' };

export interface QueueData {
  readonly entries: readonly QueueEntry[];
  readonly rejected: readonly RejectedEntry[];
  readonly stop: QueueStop | null;
  /** "12 / 30 yüklendi": bu yükleme oturumunda sıraya alınan ve sunucunun kabul ettiği sayılar. */
  readonly progress: { readonly total: number; readonly uploaded: number };
  /** Ön denetimde kota yetmediği için ayrılanlar ("Gardırobun dolu", yeniden denenmez). */
  readonly fullRejected: readonly RejectedEntry[];
  /** "Bir seferde en fazla 50 fotoğraf…" kutusu. */
  readonly batchLimitNotice: boolean;
  /** Bitti + yüklenemeyen var: şerit yükleme ekranı açılana kadar kalır. */
  readonly unseenFailures: boolean;
  /**
   * Yasal kabul ya da sürüm kapısı yüzünden bekliyor (api/queueGate.ts). Diske de yazılır: uygulama
   * güncellenip açılınca gönderilmemiş satırlar "Yüklenemedi"ye düşmez, kendiliğinden sürer.
   */
  readonly gateHeld?: boolean;
}

export const EMPTY_QUEUE: QueueData = {
  entries: [],
  rejected: [],
  stop: null,
  progress: { total: 0, uploaded: 0 },
  fullRejected: [],
  batchLimitNotice: false,
  unseenFailures: false,
};

/**
 * Telefondaki kuyruk kaydının okunma durumu (iki kuyrukta ortak).
 * - `reading`: ilk okuma henüz bitmedi.
 * - `ready`: kayıt okundu ya da silindi; kuyruğun tamamı bellekte. Silme disk hatası aldıysa da
 *   böyledir: diskte kalan eski kayıt artık kuyruk sayılmaz.
 * - `unreadable`: kayıt ya da sahip etiketi okunamadı, diskte ne olduğu bilinmiyor. Yeniden okuma
 *   sürerken de böyle kalır, yalnız başarılı okuma veya silme bitirir.
 */
export type QueueReadState = 'reading' | 'ready' | 'unreadable';

/** Diske yazılan kayıt: sahibin kimliğiyle (mimari 8.5 "Kullanıcıya bağlılık"). */
export interface StoredQueue {
  readonly version: 1;
  readonly owner: string;
  readonly data: QueueData;
}

/** Kuyruğa eklenecek, telefonda hazırlanmış fotoğraf (upload/prepare.ts). */
export interface PreparedPhoto {
  readonly id: string;
  readonly fileName: string;
  readonly fileUri: string;
  readonly sourceHash: string;
}
