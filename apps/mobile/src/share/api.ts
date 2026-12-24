// Paylaşım, akış ve beğeni istekleri (sözleşme 7.3, 12.3-12.6, 13.1-13.4).
// Yanıtlar katı doğrulanmaz (sözleşme 1.1 ileriye uyum): ekranın dayandığı alanlar denetlenir,
// biçimi bozuk satır atlanır.
import type { FeedResponse, LikeResponse, Share, UserSummary } from '@kombin/contract';
import { apiRequest } from '../api/client.ts';
import { LIST_PAGE_LIMIT, type Page } from '../wear/api.ts';

/**
 * Sorgu anahtarları. Akış ve Paylaşımlarım kalıcı önbellektedir (mimari 8.5: bağlantısızken son
 * hâl; önbellek sahibin kimliğine bağlı, çıkışta silinir). Arkadaşların görselleri ise diske
 * yazılmaz (`ShareImage` `cachePolicy="memory"`); bağlantısızken yerinde yer tutucu görünür.
 */
export const SHARE_KEYS = {
  feed: ['social', 'feed'] as const,
  share: (id: string) => ['social', 'share', id] as const,
  likes: (id: string) => ['social', 'likes', id] as const,
  myShares: (userId: string) => ['myShares', userId] as const,
  myRoot: ['myShares'] as const,
};

/** 12.3 yükleme süre sınırı (25 MB'a kadar gövde değil, küçültülmüş ~1-2 MB JPEG). */
export const SHARE_UPLOAD_TIMEOUT_MS = 180_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asShare(value: unknown): Share | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.status !== 'string' ||
    typeof value.createdAt !== 'string' ||
    !isRecord(value.author) ||
    typeof value.author.id !== 'string' ||
    !isRecord(value.conditions)
  ) {
    return null;
  }
  const items = Array.isArray(value.items)
    ? value.items.filter(
        (item): item is Share['items'][number] =>
          isRecord(item) && isRecord(item.copy) && typeof item.copy.mediaId === 'string',
      )
    : [];
  return {
    ...(value as unknown as Share),
    caption: typeof value.caption === 'string' ? value.caption : '',
    likeCount: typeof value.likeCount === 'number' ? value.likeCount : 0,
    likedByMe: value.likedByMe === true,
    photo: isRecord(value.photo) ? (value.photo as Share['photo']) : null,
    items,
    own: isRecord(value.own) ? (value.own as Share['own']) : null,
  };
}

function shareOf(data: unknown): Share {
  const share = asShare(isRecord(data) ? data.share : undefined);
  if (!share) throw new Error('Beklenmeyen yanıt.');
  return share;
}

function pagePath(base: string, cursor: string | null): string {
  const params = [`limit=${LIST_PAGE_LIMIT}`];
  if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
  return `${base}?${params.join('&')}`;
}

function readItems<T>(value: unknown, read: (row: unknown) => T | null): T[] {
  if (!isRecord(value) || !Array.isArray(value.items)) throw new Error('Beklenmeyen yanıt.');
  const items: T[] = [];
  for (const row of value.items) {
    const parsed = read(row);
    if (parsed !== null) items.push(parsed);
  }
  return items;
}

// ---------- 12.3 ----------

export interface ShareUpload {
  /** `Idempotency-Key` (kuyruk satırı kimliği, UUID v4). */
  readonly key: string;
  readonly wearLogId: string;
  readonly caption: string;
  readonly itemIds: readonly string[];
  readonly fileUri: string;
}

/**
 * 12.3 `POST /shares`: çok parçalı gövde, metin parçaları (`wearLogId`, `caption`, `itemIds`)
 * dosyadan ÖNCE. `202` yeni kayıt, `200` aynı anahtarla süren/hazır kayıt.
 */
export async function postShare(upload: ShareUpload): Promise<Share> {
  const form = new FormData();
  form.append('wearLogId', upload.wearLogId);
  if (upload.caption.length > 0) form.append('caption', upload.caption);
  form.append('itemIds', JSON.stringify(upload.itemIds));
  // React Native FormData dosya parçası: { uri, name, type }.
  form.append('photo', {
    uri: upload.fileUri,
    name: `${upload.key}.jpg`,
    type: 'image/jpeg',
  } as unknown as Blob);
  const data = await apiRequest<unknown>('/shares', {
    method: 'POST',
    formData: form,
    headers: { 'Idempotency-Key': upload.key },
    timeoutMs: SHARE_UPLOAD_TIMEOUT_MS,
  });
  return shareOf(data);
}

// ---------- 12.4 - 12.6 ----------

export async function fetchShare(id: string, signal?: AbortSignal): Promise<Share> {
  return shareOf(await apiRequest<unknown>(`/shares/${encodeURIComponent(id)}`, { signal }));
}

export async function patchShareCaption(id: string, caption: string): Promise<Share> {
  return shareOf(
    await apiRequest<unknown>(`/shares/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { caption },
    }),
  );
}

export async function deleteShare(id: string): Promise<void> {
  await apiRequest<unknown>(`/shares/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ---------- 13.1 ----------

export interface FeedPage extends Page<Share> {
  readonly emptyReason: FeedResponse['emptyReason'];
}

export async function fetchFeed(cursor: string | null, signal?: AbortSignal): Promise<FeedPage> {
  const data = await apiRequest<unknown>(pagePath('/feed', cursor), { signal });
  const items = readItems(data, asShare);
  const record = data as Record<string, unknown>;
  const reason = record.emptyReason;
  return {
    items,
    nextCursor: typeof record.nextCursor === 'string' ? record.nextCursor : null,
    emptyReason: reason === 'NO_FRIENDS' || reason === 'NO_SHARES' ? reason : null,
  };
}

// ---------- 13.2 - 13.4 ----------

function asLike(data: unknown): LikeResponse {
  if (!isRecord(data) || typeof data.liked !== 'boolean' || typeof data.likeCount !== 'number') {
    throw new Error('Beklenmeyen yanıt.');
  }
  return { liked: data.liked, likeCount: data.likeCount };
}

export async function setLike(id: string, liked: boolean): Promise<LikeResponse> {
  return asLike(
    await apiRequest<unknown>(`/shares/${encodeURIComponent(id)}/like`, {
      method: liked ? 'PUT' : 'DELETE',
    }),
  );
}

export interface Liker {
  readonly user: UserSummary;
  readonly likedAt: string;
}

function asLiker(value: unknown): Liker | null {
  if (!isRecord(value) || !isRecord(value.user) || typeof value.user.id !== 'string') return null;
  return {
    user: value.user as unknown as UserSummary,
    likedAt: typeof value.likedAt === 'string' ? value.likedAt : '',
  };
}

export async function fetchLikes(
  id: string,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<Page<Liker>> {
  const data = await apiRequest<unknown>(
    pagePath(`/shares/${encodeURIComponent(id)}/likes`, cursor),
    { signal },
  );
  const items = readItems(data, asLiker);
  const next = (data as Record<string, unknown>).nextCursor;
  return { items, nextCursor: typeof next === 'string' ? next : null };
}

// ---------- 7.3 ----------

export async function fetchUserShares(
  userId: string,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<Page<Share>> {
  const data = await apiRequest<unknown>(
    pagePath(`/users/${encodeURIComponent(userId)}/shares`, cursor),
    { signal },
  );
  const items = readItems(data, asShare);
  const next = (data as Record<string, unknown>).nextCursor;
  return { items, nextCursor: typeof next === 'string' ? next : null };
}
