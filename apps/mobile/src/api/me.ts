// Oturumdaki kullanıcı (sözleşme 6.1 `GET /me`, 6.4 yasal kabul, 14.2 bildirim okundu).
// `Me` kalıcı sorgu önbelleğindedir (kullanıcı kimliğine bağlı, mimari 8.5); giriş/doğrulama yanıtı
// önbelleğe doğrudan yazılır (userData.completeSignIn). Uygulama öne gelince bayatsa yeniden çekilir:
// yasal kabul durumu (S-05) ve tek seferlik "Paylaşımın kaldırıldı" uyarısı (S-07) buradan okunur.
//
// Yanıtlar katı doğrulanmaz (sözleşme 1.1); ekran kararları aşağıdaki güvenli okuyucularla verilir,
// beklenmeyen biçimde "bekleyen yok" sayılır.
import {
  ACCEPTANCE_DOCUMENTS,
  NOTIFICATION_READ_MAX,
  type AcceptanceDocument,
  type LegalAcceptancesRequest,
  type Me,
} from '@kombin/contract';
import { useQuery } from '@tanstack/react-query';
import { ME_QUERY_KEY } from '../session/userData.ts';
import { apiRequest } from './client.ts';

/** Öne gelişte en çok dakikada bir yeniden çekilir (girişin hemen ardından ikinci istek gitmez). */
export const ME_STALE_TIME_MS = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asMe(value: unknown): Me {
  const me = isRecord(value) ? value.me : undefined;
  if (!isRecord(me) || typeof me.id !== 'string') throw new Error('Beklenmeyen yanıt.');
  return me as unknown as Me;
}

export async function fetchMe(signal?: AbortSignal): Promise<Me> {
  return asMe(await apiRequest<unknown>('/me', { signal }));
}

export function useMe(enabled: boolean, options: { refetchOnMount?: 'always' } = {}) {
  return useQuery({
    queryKey: ME_QUERY_KEY,
    queryFn: ({ signal }) => fetchMe(signal),
    enabled,
    staleTime: ME_STALE_TIME_MS,
    // Profil (P-30) her açılışta arkadaş sayısını yeniler.
    ...(options.refetchOnMount ? { refetchOnMount: options.refetchOnMount } : {}),
  });
}

/** Kabul bekleyen belgeler (sözleşme sırasıyla; bilinmeyen belge adı atlanır). */
export function pendingDocumentsOf(me: unknown): AcceptanceDocument[] {
  const legal = isRecord(me) ? me.legal : undefined;
  const pending = isRecord(legal) ? legal.pendingDocuments : undefined;
  if (!Array.isArray(pending)) return [];
  return ACCEPTANCE_DOCUMENTS.filter((doc) => pending.includes(doc));
}

/** `true` yalnız sunucu açıkça söylerse (6.1; istemci hâli tahmin etmez). */
export function isFirstAcceptance(me: unknown): boolean {
  const legal = isRecord(me) ? me.legal : undefined;
  return isRecord(legal) && legal.firstAcceptance === true;
}

/** Okunmamış `SHARE_REMOVED` bildirim kimlikleri (6.1 `pendingAlerts`; bilinmeyen tür atlanır). */
export function removedShareAlertIds(me: unknown): string[] {
  const alerts = isRecord(me) ? me.pendingAlerts : undefined;
  if (!Array.isArray(alerts)) return [];
  const ids: string[] = [];
  for (const alert of alerts) {
    if (
      isRecord(alert) &&
      alert.type === 'SHARE_REMOVED' &&
      typeof alert.notificationId === 'string' &&
      !ids.includes(alert.notificationId)
    ) {
      ids.push(alert.notificationId);
    }
  }
  return ids;
}

/** 6.4 `POST /me/legal-acceptances` → güncel `Me`. */
export async function acceptLegal(accepted: LegalAcceptancesRequest['accepted']): Promise<Me> {
  return asMe(
    await apiRequest<unknown>('/me/legal-acceptances', { method: 'POST', body: { accepted } }),
  );
}

/** 14.2 `POST /notifications/read` (`ids`, istek başına en çok 100). `{ all: true }` kullanılmaz:
 * öbür bildirimleri de okundu yapardı. */
export async function markNotificationsRead(ids: readonly string[]): Promise<void> {
  for (let start = 0; start < ids.length; start += NOTIFICATION_READ_MAX) {
    await apiRequest<void>('/notifications/read', {
      method: 'POST',
      body: { ids: ids.slice(start, start + NOTIFICATION_READ_MAX) },
    });
  }
}
