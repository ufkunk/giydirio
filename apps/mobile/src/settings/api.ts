// Ayarlar uçları (sözleşme 5.8, 6.2, 6.3, 6.7). Yanıtlar katı doğrulanmaz (1.1); `Me` döndüren
// uçta yalnız `me.id` denetlenir. Şifreler yalnız istek gövdesinde gider; hiçbir hata metnine, log'a
// veya sorgu önbelleğine yazılmaz (mutation'lar diske yazılmaz, query/queryClient.ts).
import type { Me } from '@kombin/contract';
import type { QueryClient } from '@tanstack/react-query';
import { apiRequest } from '../api/client.ts';
import { getInstallId } from '../session/installId.ts';
import { SHARE_KEYS } from '../share/api.ts';
import { ME_QUERY_KEY } from '../session/userData.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 6.2 `PATCH /me {displayName}` → `me` önbelleği yanıtla güncellenir. */
export async function updateDisplayName(client: QueryClient, displayName: string): Promise<Me> {
  const value = await apiRequest<unknown>('/me', { method: 'PATCH', body: { displayName } });
  const me = isRecord(value) ? value.me : undefined;
  if (!isRecord(me) || typeof me.id !== 'string') throw new Error('Beklenmeyen yanıt.');
  const next = me as unknown as Me;
  // Süren eski `GET /me` yanıtı yeni adın üstüne yazmasın.
  await client.cancelQueries({ queryKey: ME_QUERY_KEY });
  client.setQueryData(ME_QUERY_KEY, next);
  // Kendi paylaşım kartlarındaki ad sunucudan gelir (Kugisaki M6a K-1): akış ve paylaşımlarım yenilenir.
  void client.invalidateQueries({ queryKey: SHARE_KEYS.feed });
  void client.invalidateQueries({ queryKey: SHARE_KEYS.myRoot });
  void client.invalidateQueries({ queryKey: ['social', 'share'] });
  return next;
}

/** 6.3 `PUT /me/password` (`204`; bu oturum açık kalır). */
export function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  return apiRequest<void>('/me/password', {
    method: 'PUT',
    body: { currentPassword, newPassword },
  });
}

/**
 * Hesap silme isteklerinin süre sınırı: sunucu bütün veriyi tek işlemde siler, olağan 15 sn
 * yetmeyebilir (Kugisaki M6a Ö-1).
 */
export const ACCOUNT_DELETION_TIMEOUT_MS = 60_000;

/**
 * 6.7 `POST /me/account-deletion` (`204`; sürüm denetiminden muaf). Başka bir isteğin `401`'i bu
 * isteği kesmez (`keepOnSignOut`): sunucu oturumları sildiği anda kuyruktaki bir istek `401`
 * alabilir; o `401` deletion.ts'te "hesap silindi" sayılır.
 */
export function deleteMyAccount(password: string): Promise<void> {
  return apiRequest<void>('/me/account-deletion', {
    method: 'POST',
    body: { password, confirm: true },
    keepOnSignOut: true,
    timeoutMs: ACCOUNT_DELETION_TIMEOUT_MS,
  });
}

/** 5.8 `POST /auth/account-deletion` (oturumsuz; S-06 askı, oturumsuz S-02). */
export async function deleteAccountWithPassword(
  identifier: string,
  password: string,
): Promise<void> {
  const installId = await getInstallId().catch(() => null);
  await apiRequest<void>('/auth/account-deletion', {
    method: 'POST',
    auth: false,
    body: { identifier, password, confirm: true },
    headers: installId ? { 'X-Install-Id': installId } : {},
    timeoutMs: ACCOUNT_DELETION_TIMEOUT_MS,
  });
}
