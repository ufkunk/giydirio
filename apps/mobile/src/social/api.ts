// Arkadaşlık (sözleşme 7.1-7.11), rozetler (6.8) ve bildirimler (14.1) istekleri.
// Yanıtlar katı doğrulanmaz (sözleşme 1.1 ileriye uyum): ekranın dayandığı alanlar denetlenir,
// biçimi bozuk satır ve bilinmeyen bildirim türü atlanır.
import {
  BADGE_COUNT_CAP,
  type BadgesResponse,
  type NotificationItem,
  type Relationship,
  type UserSummary,
} from '@kombin/contract';
import { apiRequest, apiRequestWithStatus } from '../api/client.ts';
import { LIST_PAGE_LIMIT, type Page } from '../wear/api.ts';

/**
 * Sorgu anahtarları. Arkadaş listesi, gelen istekler ve kişi profili kalıcı önbellektedir (okunan
 * ekranlar: bağlantısızken son hâl; önbellek sahibin kimliğine bağlı, çıkışta silinir). Arama,
 * rozet ve bildirimler kalıcı önbelleğe yazılmaz (query/queryClient.ts `PERSIST_DEHYDRATE_OPTIONS`).
 */
export const SOCIAL_KEYS = {
  root: ['social'] as const,
  friends: ['social', 'friends'] as const,
  incoming: ['social', 'incoming'] as const,
  searchRoot: ['social', 'search'] as const,
  search: (q: string) => ['social', 'search', q] as const,
  userRoot: ['social', 'user'] as const,
  user: (id: string) => ['social', 'user', id] as const,
  userShares: (id: string) => ['social', 'userShares', id] as const,
  /** Rozet sayıları oturum kullanıcısına bağlıdır (başka kullanıcıda asla görünmez). */
  badges: (userId: string) => ['badges', userId] as const,
  badgesRoot: ['badges'] as const,
  notifications: ['notifications'] as const,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asUser(value: unknown): UserSummary | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.username !== 'string' ||
    typeof value.displayName !== 'string'
  ) {
    return null;
  }
  return { id: value.id, username: value.username, displayName: value.displayName };
}

const STATUSES: readonly Relationship['status'][] = [
  'NONE',
  'FRIEND',
  'REQUEST_SENT',
  'REQUEST_RECEIVED',
];

function asRelationship(value: unknown): Relationship | null {
  if (!isRecord(value) || !STATUSES.includes(value.status as Relationship['status'])) return null;
  return {
    status: value.status as Relationship['status'],
    requestId: typeof value.requestId === 'string' ? value.requestId : null,
  };
}

function pagePath(base: string, cursor: string | null): string {
  const params = [`limit=${LIST_PAGE_LIMIT}`];
  if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
  return `${base}?${params.join('&')}`;
}

function readPage<T>(value: unknown, read: (row: unknown) => T | null): Page<T> {
  if (!isRecord(value) || !Array.isArray(value.items)) throw new Error('Beklenmeyen yanıt.');
  const items: T[] = [];
  for (const row of value.items) {
    const parsed = read(row);
    if (parsed !== null) items.push(parsed);
  }
  return { items, nextCursor: typeof value.nextCursor === 'string' ? value.nextCursor : null };
}

// ---------- 7.1 / 7.2 ----------

export interface UserWithRelationship {
  readonly user: UserSummary;
  readonly relationship: Relationship;
}

function asUserWithRelationship(value: unknown): UserWithRelationship | null {
  if (!isRecord(value)) return null;
  const user = asUser(value.user);
  const relationship = asRelationship(value.relationship);
  return user && relationship ? { user, relationship } : null;
}

export async function searchUsers(
  q: string,
  signal?: AbortSignal,
): Promise<UserWithRelationship[]> {
  const data = await apiRequest<unknown>(`/users/search?q=${encodeURIComponent(q)}`, { signal });
  return readPage(data, asUserWithRelationship).items;
}

export interface UserProfile extends UserWithRelationship {
  readonly isMe: boolean;
}

export async function fetchUserProfile(id: string, signal?: AbortSignal): Promise<UserProfile> {
  const data = await apiRequest<unknown>(`/users/${encodeURIComponent(id)}`, { signal });
  const parsed = asUserWithRelationship(data);
  if (!parsed) throw new Error('Beklenmeyen yanıt.');
  return { ...parsed, isMe: isRecord(data) && data.isMe === true };
}

// ---------- 7.4 / 7.6 ----------

export interface Friend {
  readonly id: string;
  readonly user: UserSummary;
}

export async function fetchFriends(cursor: string | null, signal?: AbortSignal) {
  const data = await apiRequest<unknown>(pagePath('/friends', cursor), { signal });
  return readPage<Friend>(data, (row) => {
    const user = isRecord(row) ? asUser(row.user) : null;
    return user ? { id: user.id, user } : null;
  });
}

export interface IncomingRequest {
  readonly id: string;
  readonly sender: UserSummary;
  readonly createdAt: string;
  /**
   * Yalnız istemci: kabul başarılı oldu (satır "Arkadaşsınız"). Sunucu bu isteği artık
   * döndürmez; liste yenilenince satır kalkar.
   */
  readonly accepted?: true;
}

export async function fetchIncomingRequests(cursor: string | null, signal?: AbortSignal) {
  const data = await apiRequest<unknown>(pagePath('/friend-requests/incoming', cursor), {
    signal,
  });
  return readPage<IncomingRequest>(data, (row) => {
    if (!isRecord(row) || typeof row.id !== 'string') return null;
    const sender = asUser(row.sender);
    return sender
      ? { id: row.id, sender, createdAt: typeof row.createdAt === 'string' ? row.createdAt : '' }
      : null;
  });
}

// ---------- 7.5, 7.8 - 7.11 ----------

/** 7.8 sonucu, bakan kişinin yeni ilişkisi olarak. */
export async function sendFriendRequest(userId: string): Promise<Relationship> {
  const { data } = await apiRequestWithStatus<unknown>('/friend-requests', {
    method: 'POST',
    body: { userId },
  });
  if (isRecord(data) && data.result === 'BECAME_FRIENDS') {
    return { status: 'FRIEND', requestId: null };
  }
  const request = isRecord(data) ? data.request : undefined;
  if (
    isRecord(data) &&
    (data.result === 'REQUEST_SENT' || data.result === 'ALREADY_SENT') &&
    isRecord(request) &&
    typeof request.id === 'string'
  ) {
    return { status: 'REQUEST_SENT', requestId: request.id };
  }
  throw new Error('Beklenmeyen yanıt.');
}

export async function withdrawFriendRequest(requestId: string): Promise<void> {
  await apiRequest<void>(`/friend-requests/${encodeURIComponent(requestId)}`, {
    method: 'DELETE',
  });
}

export async function acceptFriendRequest(requestId: string): Promise<void> {
  await apiRequest<unknown>(`/friend-requests/${encodeURIComponent(requestId)}/accept`, {
    method: 'POST',
  });
}

export async function rejectFriendRequest(requestId: string): Promise<void> {
  await apiRequest<void>(`/friend-requests/${encodeURIComponent(requestId)}/reject`, {
    method: 'POST',
  });
}

export async function removeFriend(userId: string): Promise<void> {
  await apiRequest<void>(`/friends/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

// ---------- 6.8 ----------

function count(value: unknown, cap: number | null): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  const whole = Math.floor(value);
  return cap === null ? whole : Math.min(cap, whole);
}

export async function fetchBadges(signal?: AbortSignal): Promise<BadgesResponse> {
  const data = await apiRequest<unknown>('/badges', { signal });
  if (!isRecord(data)) throw new Error('Beklenmeyen yanıt.');
  return {
    pendingFriendRequests: count(data.pendingFriendRequests, null),
    unreadNotifications: count(data.unreadNotifications, BADGE_COUNT_CAP),
    openModerationCases:
      data.openModerationCases === null || data.openModerationCases === undefined
        ? null
        : count(data.openModerationCases, BADGE_COUNT_CAP),
  };
}

// ---------- 14.1 ----------

type NotificationShare = Extract<NotificationItem, { type: 'SHARE_LIKE' }>['share'];

function asNotification(value: unknown): NotificationItem | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.sortAt !== 'string' ||
    typeof value.type !== 'string'
  ) {
    return null;
  }
  const base = { id: value.id, sortAt: value.sortAt, read: value.read === true };
  const share =
    isRecord(value.share) &&
    typeof value.share.id === 'string' &&
    isRecord(value.share.thumbnail) &&
    typeof value.share.thumbnail.mediaId === 'string' &&
    Array.isArray(value.share.thumbnail.sizes)
      ? (value.share as unknown as NotificationShare)
      : null;
  switch (value.type) {
    case 'SHARE_LIKE': {
      const likers = isRecord(value.likers) ? value.likers : null;
      const recent = Array.isArray(likers?.recent)
        ? likers.recent.map(asUser).filter((user): user is UserSummary => user !== null)
        : [];
      if (!share || recent.length === 0) return null;
      return {
        ...base,
        type: 'SHARE_LIKE',
        share,
        likers: { count: Math.max(recent.length, count(likers?.count, null)), recent },
      };
    }
    case 'FRIEND_NEW_SHARE': {
      const actor = asUser(value.actor);
      return actor && share ? { ...base, type: 'FRIEND_NEW_SHARE', actor, share } : null;
    }
    case 'FRIEND_REQUEST_ACCEPTED': {
      const actor = asUser(value.actor);
      return actor ? { ...base, type: 'FRIEND_REQUEST_ACCEPTED', actor } : null;
    }
    case 'SHARE_REMOVED':
      return { ...base, type: 'SHARE_REMOVED' };
    default:
      // Bilinmeyen tür (yeni sunucu sürümü) atlanır (sözleşme 14.1, 1.1).
      return null;
  }
}

export async function fetchNotifications(
  cursor: string | null,
  signal?: AbortSignal,
): Promise<Page<NotificationItem>> {
  const data = await apiRequest<unknown>(pagePath('/notifications', cursor), { signal });
  return readPage(data, asNotification);
}
