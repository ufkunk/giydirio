// Ekranda gösterilecek hata metni: bağlantı yoksa "Bağlantı yok.", sunucu hatasında sözleşmenin
// Türkçe metni, beklenmeyende genel metin.
import { ERROR_CODES } from '@kombin/contract';
import { ApiError, NETWORK_ERROR_MESSAGE, NetworkError } from '../api/errors.ts';

export function errorText(error: unknown): string {
  if (error instanceof NetworkError) return NETWORK_ERROR_MESSAGE;
  if (error instanceof ApiError) return error.message;
  return ERROR_CODES.INTERNAL_ERROR.message;
}

export function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}
