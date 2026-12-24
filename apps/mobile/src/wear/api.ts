// "Bunu giydim" ve Giydiklerim (sözleşme 12.1, 12.2), "Beğendiğim kombinler" (11.3, 11.4).
// Yanıtlar katı doğrulanmaz (sözleşme 1.1); ekranın dayandığı alanlar denetlenir, biçimi bozuk
// satır atlanır.
import {
  PAGINATION,
  type Activity,
  type Conditions,
  type LikedOutfit,
  type WearLog,
} from '@kombin/contract';
import { apiRequest, apiRequestWithStatus } from '../api/client.ts';

/**
 * Sorgu anahtarları. Giydiklerim ve beğenilen kombinler kalıcı önbelleğe yazılır (okunan ekran,
 * bağlantısızken son kaydedilen hâl; akis.md bölüm 1). İçlerinde konum yoktur (yalnız `tempMaxC`).
 */
export const WEAR_KEYS = {
  wearLogs: ['wearLogs'] as const,
  liked: ['likedOutfits'] as const,
};

export const LIST_PAGE_LIMIT = PAGINATION.default.defaultLimit;

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asWearLog(value: unknown): WearLog | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.localDate !== 'string' ||
    typeof value.createdAt !== 'string' ||
    !Array.isArray(value.items) ||
    !isRecord(value.conditions)
  ) {
    return null;
  }
  const share = isRecord(value.share) ? value.share : null;
  return {
    ...(value as unknown as WearLog),
    items: value.items.filter(
      (item): item is WearLog['items'][number] => isRecord(item) && typeof item.itemId === 'string',
    ),
    share:
      share && typeof share.id === 'string' && typeof share.status === 'string'
        ? (share as WearLog['share'])
        : null,
  };
}

function asPage<T>(value: unknown, read: (row: unknown) => T | null): Page<T> {
  if (!isRecord(value) || !Array.isArray(value.items)) throw new Error('Beklenmeyen yanıt.');
  const items: T[] = [];
  for (const row of value.items) {
    const parsed = read(row);
    if (parsed !== null) items.push(parsed);
  }
  return { items, nextCursor: typeof value.nextCursor === 'string' ? value.nextCursor : null };
}

function pagePath(base: string, cursor: string | null): string {
  const params = [`limit=${LIST_PAGE_LIMIT}`];
  if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
  return `${base}?${params.join('&')}`;
}

// ---------- 12.1 ----------

export interface WearRequest {
  readonly itemIds: readonly string[];
  readonly activity: Activity;
  readonly timeZone: string;
  readonly conditions: Conditions;
}

export interface WearResult {
  /** `true`: yeni kayıt (`201`, P-10 açılır); `false`: aynı gün aynı kombinin kaydı (`200`). */
  readonly created: boolean;
  readonly wearLog: WearLog;
  /** Yanıtın `Date` başlığı (ms); yoksa/okunamıyorsa `null` (12.1 K1). */
  readonly serverDate: number | null;
  /** Yanıtın alındığı yerel an, `performance.now()` tekdüze saatiyle (12.1 K1 çevirmesi). */
  readonly receivedAt: number;
}

/** 12.1 K1: `Date` saniye hassasiyetlidir; çevirmede 1 sn pay. */
export const K1_DATE_SLACK_MS = 1000;

/**
 * 12.1 K1 (rev. 1.12.7): yanıtsız kalan ilk denemenin ardından gelen `200` + `share: null`
 * kaydı, bu dokunuşun ilk gönderiminden (sunucu saatine çevrilmiş) önce oluşmadıysa bu dokunuşla
 * oluşmuş sayılır. Çevirme istemci saatiyle değil `Date` başlığıyla yapılır:
 * `ilkGönderimSunucu = Date − (yanıtın alındığı yerel an − ilk gönderimin yerel anı) − 1 sn`.
 * `Date` yoksa/okunamıyorsa `false` (P-10 açılmaz; güvenli yön). `firstSentAt` ve
 * `result.receivedAt` aynı tekdüze saatten (`performance.now()`) alınır; yalnız farkları kullanılır.
 */
export function createdBySameTap(result: WearResult, firstSentAt: number): boolean {
  if (result.serverDate === null) return false;
  const createdAt = Date.parse(result.wearLog.createdAt);
  if (!Number.isFinite(createdAt)) return false;
  const firstSentServer = result.serverDate - (result.receivedAt - firstSentAt) - K1_DATE_SLACK_MS;
  return createdAt >= firstSentServer;
}

export async function postWearLog(request: WearRequest): Promise<WearResult> {
  const { status, data, serverDate, receivedAt } = await apiRequestWithStatus<unknown>(
    '/wear-logs',
    {
      method: 'POST',
      body: {
        itemIds: request.itemIds,
        activity: request.activity,
        timeZone: request.timeZone,
        conditions: request.conditions,
      },
    },
  );
  const wearLog = asWearLog(isRecord(data) ? data.wearLog : undefined);
  if (!wearLog) throw new Error('Beklenmeyen yanıt.');
  return { created: status === 201, wearLog, serverDate, receivedAt };
}

// ---------- 12.2 ----------

export async function fetchWearLogs(
  cursor: string | null,
  signal?: AbortSignal,
): Promise<Page<WearLog>> {
  return asPage(await apiRequest<unknown>(pagePath('/wear-logs', cursor), { signal }), asWearLog);
}

// ---------- 11.4 / 11.3 ----------

function asLiked(value: unknown): LikedOutfit | null {
  if (
    !isRecord(value) ||
    typeof value.outfitKey !== 'string' ||
    typeof value.likedAt !== 'string' ||
    !Array.isArray(value.items)
  ) {
    return null;
  }
  return {
    ...(value as unknown as LikedOutfit),
    items: value.items.filter(
      (item): item is LikedOutfit['items'][number] =>
        isRecord(item) && typeof item.itemId === 'string',
    ),
  };
}

export async function fetchLikedOutfits(
  cursor: string | null,
  signal?: AbortSignal,
): Promise<Page<LikedOutfit>> {
  return asPage(
    await apiRequest<unknown>(pagePath('/outfit-feedback/liked', cursor), { signal }),
    asLiked,
  );
}
