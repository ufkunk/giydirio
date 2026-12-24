// Şikayet ve engelleme istekleri (sözleşme 15.1-15.4). Yanıtlar katı doğrulanmaz (sözleşme 1.1
// ileriye uyum): ekranın dayandığı alanlar denetlenir, biçimi bozuk satır atlanır.
import type { ReportRequest, UserSummary } from '@kombin/contract';
import { apiRequest } from '../api/client.ts';
import { asUser } from '../social/api.ts';
import { LIST_PAGE_LIMIT, type Page } from '../wear/api.ts';

/**
 * Engellediklerim (15.4) anahtarı. Liste önbellekten gösterilmez (g6-ayarlar-4 notu, mimari 8.5
 * listesinde yok): kalıcı önbelleğe yazılmaz (query/queryClient.ts) ve ekran kapanınca bellekten de
 * düşer (`gcTime: 0`).
 */
export const BLOCK_KEYS = {
  blocks: ['blocks'] as const,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------- 15.1 ----------

export interface ReportResult {
  /** Engel zaten yoksa `true`: sonuç ekranında "Bu kişiyi de engelle" (KOMBIN-MODERASYON-01). */
  readonly offerBlock: boolean;
}

export async function postReport(body: ReportRequest): Promise<ReportResult> {
  const data = await apiRequest<unknown>('/reports', { method: 'POST', body });
  // Alan yoksa / bozuksa düğme gösterilmez (yanlışlıkla engelli kişiye teklif yok).
  return { offerBlock: isRecord(data) && data.offerBlock === true };
}

// ---------- 15.2 / 15.3 ----------

/** `201` yeni engel, `200` zaten engelli (aynı sonuç). */
export async function blockUser(userId: string): Promise<void> {
  await apiRequest<unknown>('/blocks', { method: 'POST', body: { userId } });
}

/** `204` (engel yoksa da `204`). */
export async function unblockUser(userId: string): Promise<void> {
  await apiRequest<void>(`/blocks/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

// ---------- 15.4 ----------

export interface BlockedUser {
  /** Satır anahtarı: engellenen kişinin kimliği. */
  readonly id: string;
  readonly user: UserSummary;
  readonly blockedAt: string;
}

export async function fetchBlocks(
  cursor: string | null,
  signal?: AbortSignal,
): Promise<Page<BlockedUser>> {
  const params = [`limit=${LIST_PAGE_LIMIT}`];
  if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
  const data = await apiRequest<unknown>(`/blocks?${params.join('&')}`, { signal });
  if (!isRecord(data) || !Array.isArray(data.items)) throw new Error('Beklenmeyen yanıt.');
  const items: BlockedUser[] = [];
  for (const row of data.items) {
    const user = isRecord(row) ? asUser(row.user) : null;
    if (!user || !isRecord(row)) continue;
    items.push({
      id: user.id,
      user,
      blockedAt: typeof row.blockedAt === 'string' ? row.blockedAt : '',
    });
  }
  return { items, nextCursor: typeof data.nextCursor === 'string' ? data.nextCursor : null };
}
