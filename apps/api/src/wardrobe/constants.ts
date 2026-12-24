// Gardırop ve temizleme süreleri (sözleşme 8.1, 8.10, 19.2; şema 3.3). Sabitler kodda tek yerdedir ve
// iş süresiyle (`jobs/constants.ts`) birlikte değişir.
import { META_LIMITS, RATE_LIMITS } from '@kombin/contract';
import type { BodyTimeouts } from '../http/multipart.ts';
import { SWEEP_ATTEMPT_AGE_SEC } from '../jobs/constants.ts';
import { DAY_MS, HOUR_MS } from '../lib/clock.ts';

/** Son denemesi bundan yeni kayıt süpürmede atlanır (6 dk = iş süresi + 60 sn). */
export const SWEEP_ATTEMPT_AGE_MS = SWEEP_ATTEMPT_AGE_SEC * 1000;
/** Bu kadar süredir `PROCESSING` kalan parça saatlik süpürmede `FAILED` olur. */
export const STALE_PROCESSING_MS = HOUR_MS;
/** Kesik görüntü: son denemesi bundan eski ve işlenmemişse kontrolsüz bitmiş sayılır (8.10). */
export const CUTOUT_STALE_ATTEMPT_MS = HOUR_MS;
/** Temizleniyor zaman aşımı: `ready_at` + 7 × 24 saat. */
export const CLEANUP_TIMEOUT_MS = 7 * DAY_MS;
/** `uploads/` ve `tmp/` dosyalarının süpürme yaşı. */
export const SCRATCH_MAX_AGE_MS = HOUR_MS;

/** 8.1 adım 4: dosya 10 MB + metin parçaları ve multipart başlıkları için 64 KB. */
export const UPLOAD_BODY_MAX = META_LIMITS.uploadBytes + 64 * 1024;
/** 8.10 adım 4: kesik görüntü 2 MB + multipart başlıkları için 16 KB. */
export const CUTOUT_BODY_MAX = META_LIMITS.cutoutBytes + 16 * 1024;
/** 8.1 metin parçaları toplamı (1.5). */
export const MULTIPART_TEXT_MAX = 16 * 1024;

/**
 * Dosyalı uçların gövde okuma zaman aşımı (sözleşme rev. 1.9.4: 8.1 adım 7, 8.10 adım 6 ve test (o)): 30 sn
 * boyunca veri gelmezse ya da gövde 180 sn'de bitmezse okuma yarıda kesilmiş sayılır (durum değişmez,
 * yanıt yazılmaz). 180 sn, 10 MB'ı ~470 kbit/sn'de taşır. `app.ts` `requestTimeout` bundan uzundur.
 */
export const BODY_TIMEOUTS: BodyTimeouts = { idleMs: 30_000, totalMs: 180_000 };

/** Aynı anda işlenen kayıt (parça + paylaşım + kesik görüntü). */
export const PROCESSING_MAX = RATE_LIMITS.uploadProcessingMax;
export const PROCESSING_RETRY_AFTER_SEC = RATE_LIMITS.uploadProcessingRetryAfterSeconds;
