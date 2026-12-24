// Hesap formlarında gönderim hatalarının ortak işlenişi (sözleşme 1.7, 1.9; g2-hesap-9 S-03).
// Davranış yalnız `code`'a göre seçilir. Bağlantı yoksa "Bağlantı yok." + "Tekrar dene" kutusu
// (formdaki bilgiler kaybolmaz); `429`'da `Retry-After` dolana kadar düğme pasif, saat simgeli kutu.
import { ERROR_CODES, type ErrorCode } from '@kombin/contract';
import { ApiError, NetworkError } from '../api/errors.ts';
import type { IconName } from '../components/Icon.tsx';
import type { MessageKind } from '../components/MessageBox.tsx';
import { T } from './texts.ts';

export interface FormBox {
  kind: MessageKind;
  icon: IconName;
  text: string;
  /** "Tekrar dene" düğmesi (yalnız bağlantı yok). */
  retry?: boolean;
}

/** İptal edilen istek (çıkış, ekrandan ayrılma): kullanıcıya gösterilmez. */
export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export const OFFLINE_BOX: FormBox = {
  kind: 'err',
  icon: 'baglantiyok',
  text: T.offline,
  retry: true,
};

/** Bilinen kodda contract metni, bilinmeyen kodda sunucunun Türkçe iletisi. */
export function messageFor(error: ApiError): string {
  const known = (ERROR_CODES as Record<string, { message: string | null } | undefined>)[error.code];
  return known?.message ?? (error.message || T.genericError);
}

export function isCode(error: unknown, code: ErrorCode): error is ApiError {
  return error instanceof ApiError && error.code === code;
}

/** `Retry-After` (sn): başlık, yoksa `details.retryAfterSeconds`, yoksa 60. */
export function retryAfterOf(error: ApiError): number {
  if (error.retryAfterSeconds !== null) return error.retryAfterSeconds;
  const fromDetails = error.details?.retryAfterSeconds;
  return typeof fromDetails === 'number' && fromDetails > 0 ? fromDetails : 60;
}

/**
 * Ekrana özgü olmayan hatalar: bağlantı yok, IP sınırı, beklenmeyen hata. `lockFor` saniyesi
 * döndüğünde ekran düğmesini o kadar pasif tutar.
 */
export function genericSubmitError(error: unknown): { box: FormBox; lockFor?: number } {
  if (error instanceof NetworkError) return { box: OFFLINE_BOX };
  if (error instanceof ApiError) {
    if (error.status === 429) {
      return {
        box: { kind: 'err', icon: 'saat', text: messageFor(error) },
        lockFor: retryAfterOf(error),
      };
    }
    return { box: { kind: 'err', icon: 'uyari', text: messageFor(error) } };
  }
  return { box: { kind: 'err', icon: 'uyari', text: T.genericError } };
}
