// İstemci hata türleri. Davranış yalnız `code`'a göre seçilir (sözleşme 1.7); `message` sunucunun
// Türkçe metnidir ve kullanıcıya gösterilebilir.
import { ERROR_CODES, type ErrorCode } from '@kombin/contract';

export const NETWORK_ERROR_MESSAGE = 'Bağlantı yok.';

export class ApiError extends Error {
  readonly status: number;
  /** Sözleşmedeki kod; bilinmeyen kod (yeni sunucu sürümü) dize olarak kalır. */
  readonly code: ErrorCode | (string & {});
  readonly details: Readonly<Record<string, unknown>> | undefined;
  /** `Retry-After` başlığı (saniye), varsa. */
  readonly retryAfterSeconds: number | null;

  constructor(init: {
    status: number;
    code: string;
    message: string;
    details?: Record<string, unknown>;
    retryAfterSeconds?: number | null;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }
}

/** Sunucuya ulaşılamadı (bağlantı yok, DNS, zaman aşımı). */
export class NetworkError extends Error {
  constructor() {
    super(NETWORK_ERROR_MESSAGE);
    this.name = 'NetworkError';
  }
}

export function isApiError(error: unknown, code?: ErrorCode): error is ApiError {
  return error instanceof ApiError && (code === undefined || error.code === code);
}

/** Gövdesi okunamayan hata yanıtı için sözleşmedeki genel metin. */
export function fallbackError(status: number): ApiError {
  if (status === 401) {
    return new ApiError({
      status,
      code: 'UNAUTHORIZED',
      message: ERROR_CODES.UNAUTHORIZED.message,
    });
  }
  if (status === 426) {
    return new ApiError({
      status,
      code: 'APP_UPDATE_REQUIRED',
      message: ERROR_CODES.APP_UPDATE_REQUIRED.message,
    });
  }
  return new ApiError({
    status,
    code: 'INTERNAL_ERROR',
    message: ERROR_CODES.INTERNAL_ERROR.message,
  });
}
