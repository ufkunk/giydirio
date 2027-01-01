// Kalıcı paylaşım kuyruğunun veri biçimi (mimari 8.5; sözleşme 12.3, 12.4).
import type { Activity, Conditions } from '@kombin/contract';

/**
 * - `queued`: gönderilecek (bağlantı yok ya da ağ hatası sonrası kısa bekleme);
 * - `sending`: 12.3 isteği sürüyor;
 * - `waiting`: `429` `Retry-After` bekleniyor (aynı anahtarla kendiliğinden sürer);
 * - `processing`: sunucu kabul etti (`202`/`200`), 12.4 ile `READY` olana kadar yoklanır;
 * - `failed`: gönderilemedi veya sunucuda `FAILED`; yerel fotoğraf durur, "Tekrar dene";
 * - `closed`: 24 saatlik pencere kapandı ya da yerel fotoğraf kayboldu ("Bu kombin artık
 *   paylaşılamaz."); yerel fotoğraf silinmiştir.
 */
export type ShareJobState = 'queued' | 'sending' | 'waiting' | 'processing' | 'failed' | 'closed';

export interface ShareJob {
  /** `Idempotency-Key` (UUID v4); bütün yeniden denemelerde aynı. */
  readonly id: string;
  readonly wearLogId: string;
  /** "Bunu giydim" anı (12.1 `createdAt`): 24 saatlik pencere buradan sayılır. */
  readonly wearLogCreatedAt: string;
  readonly conditions: Conditions;
  readonly activity: Activity;
  readonly caption: string;
  /** Gösterilecek parçalar, sırasıyla (`[]` = "Tümünü gizle"). Kuyrukta değiştirilmez (12.3). */
  readonly itemIds: readonly string[];
  /**
   * EXIF/GPS'siz yerel kopya; `READY`'de, pencere kapanınca ve çıkışta silinir. Diskten okunan
   * kayıtta yalnız dosya adı geçerlidir, yol okurken yeniden kurulur (upload/localFile.ts).
   */
  readonly fileUri: string | null;
  readonly state: ShareJobState;
  /** Sunucudaki paylaşım (`202`/`200` sonrası). */
  readonly shareId: string | null;
  /** Kabul anı (yoklama aralığı: ilk 30 sn 2 sn, sonra 10 sn; sözleşme 1.13). */
  readonly acceptedAt: number | null;
  readonly createdAt: number;
  /**
   * `processing` iken: satır başarısızdı, uygulama yeniden açılınca durumu sunucudan (12.4) henüz
   * doğrulanmadı.
   */
  readonly recheck?: boolean;
  /** Biçimi bozuk 2xx yanıtından sonraki ardışık deneme sayısı (sınırlı; Kugisaki K-1). */
  readonly malformedAttempts?: number;
  /**
   * Arka planda kalıcı hatayla (4xx) reddedildiyse sunucu hata kodu (ör. `BANNED_CONTENT`): satır
   * yeniden denenmez, `closed` olur (Kugisaki K-2). Ret metni bu koda göre seçilir; API iletisiyle
   * metin karşılaştırması yapılmaz (Y1j, Gojo kararı). `null`/yok: pencere kapandı ya da yerel
   * fotoğraf yok.
   */
  readonly closedCode?: string | null;
  /**
   * Eski kayıt biçimi (Y1k öncesi): ret anında API metni yazılırdı. Artık yazılmaz; okunan eski
   * kayıtta yalnız "reddedildi" işaretidir ve genel ret metni gösterilir.
   */
  readonly closedMessage?: string | null;
}

export interface ShareQueueData {
  readonly jobs: readonly ShareJob[];
  /** 12.3 `404` (kombinin bütün parçaları silindi): yerel not bir kez gösterilecek. */
  readonly removedNotice: boolean;
}

export const EMPTY_SHARE_QUEUE: ShareQueueData = { jobs: [], removedNotice: false };

export interface StoredShareQueue {
  readonly version: 1;
  readonly owner: string;
  readonly data: ShareQueueData;
}

/** P-11'de hazırlanan paylaşım (kuyruğa verilmeden önce). */
export interface NewShare {
  readonly id: string;
  readonly wearLogId: string;
  readonly wearLogCreatedAt: string;
  readonly conditions: Conditions;
  readonly activity: Activity;
  readonly caption: string;
  readonly itemIds: readonly string[];
  readonly fileUri: string;
}
