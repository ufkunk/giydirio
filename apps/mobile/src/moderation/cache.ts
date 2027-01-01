// Şikayet ve engel sonrası yerel önbellek tutarlılığı (sözleşme 15.1 adım 6.4, 15.2; g6-ayarlar-4,
// -6 notları). Önce eldeki kopyalar hemen düzeltilir (kişinin kartları akıştan anında kalkar), sonra
// sunucudan yeniden okunması gereken listeler bayat işaretlenir.
import type { Share, UserSummary } from '@kombin/contract';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { cancelRefresh, patchQueriesData, patchQueryData } from '../query/patchCache.ts';
import { ME_QUERY_KEY } from '../session/userData.ts';
import { SHARE_KEYS, type FeedPage, type Liker } from '../share/api.ts';
import { findShare, updateShareEverywhere } from '../share/hooks.ts';
import {
  SOCIAL_KEYS,
  type Friend,
  type IncomingRequest,
  type UserProfile,
  type UserWithRelationship,
} from '../social/api.ts';
import type { Page } from '../wear/api.ts';
import { BLOCK_KEYS, type BlockedUser } from './api.ts';

type Pages<T> = InfiniteData<Page<T>, unknown>;

function filterPages<T, P extends Page<T>>(
  data: InfiniteData<P, unknown> | undefined,
  keep: (item: T) => boolean,
): InfiniteData<P, unknown> | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({ ...page, items: page.items.filter(keep) })),
  };
}

/**
 * Kişinin özetini önbellekteki kopyalardan bulur (M-01 hedef kartı): profil, Engellediklerim,
 * arkadaşlar, gelen istekler, arama, akış yazarları.
 */
export function findUserSummary(client: QueryClient, userId: string): UserSummary | undefined {
  const profile = client.getQueryData<UserProfile>(SOCIAL_KEYS.user(userId));
  if (profile) return profile.user;
  for (const [, data] of client.getQueriesData<Pages<BlockedUser>>({
    queryKey: BLOCK_KEYS.blocks,
  })) {
    for (const page of data?.pages ?? []) {
      const row = page.items.find((item) => item.id === userId);
      if (row) return row.user;
    }
  }
  for (const [, data] of client.getQueriesData<Pages<Friend>>({ queryKey: SOCIAL_KEYS.friends })) {
    for (const page of data?.pages ?? []) {
      const row = page.items.find((item) => item.id === userId);
      if (row) return row.user;
    }
  }
  for (const [, data] of client.getQueriesData<Pages<IncomingRequest>>({
    queryKey: SOCIAL_KEYS.incoming,
  })) {
    for (const page of data?.pages ?? []) {
      const row = page.items.find((item) => item.sender.id === userId);
      if (row) return row.sender;
    }
  }
  for (const [, rows] of client.getQueriesData<UserWithRelationship[]>({
    queryKey: SOCIAL_KEYS.searchRoot,
  })) {
    const row = rows?.find((item) => item.user.id === userId);
    if (row) return row.user;
  }
  for (const [, data] of client.getQueriesData<InfiniteData<FeedPage, unknown>>({
    queryKey: SHARE_KEYS.feed,
  })) {
    for (const page of data?.pages ?? []) {
      const share = page.items.find((item) => item.author.id === userId);
      if (share) return share.author;
    }
  }
  return undefined;
}

/** Bakan kişi bu kişiyle arkadaş mı (M-02 metni)? Bilinmiyorsa `fallback`. */
export function isFriendInCache(client: QueryClient, userId: string, fallback: boolean): boolean {
  const profile = client.getQueryData<UserProfile>(SOCIAL_KEYS.user(userId));
  if (profile) return profile.relationship.status === 'FRIEND';
  for (const [, data] of client.getQueriesData<Pages<Friend>>({ queryKey: SOCIAL_KEYS.friends })) {
    if (data?.pages.some((page) => page.items.some((item) => item.id === userId))) return true;
  }
  return fallback;
}

/** Paylaşım detaylarını (`['social', 'share', id]`) ve beğenenlerini sorgu anahtarından okur. */
function shareIdOf(queryKey: readonly unknown[], kind: 'share' | 'likes'): string | null {
  const [head, second, id] = queryKey;
  return head === 'social' && second === kind && typeof id === 'string' ? id : null;
}

/**
 * 15.2 başarılı (201 / 200): etki iki yönlü (arama, akış, profil, beğenenler, istek). Arkadaşlık
 * kalkar, iki yöndeki bekleyen istekler iptal olur; engellenene bildirim gitmez.
 */
export function afterBlock(client: QueryClient, user: UserSummary): string[] {
  const id = user.id;
  const shareIds = sharesOfAuthor(client, id);
  // Akış: kişinin kartları hemen kalkar (P-01'den gelindiyse; g6-ayarlar-4 M-02 notu).
  patchQueriesData<InfiniteData<FeedPage, unknown>>(client, { queryKey: SHARE_KEYS.feed }, (data) =>
    filterPages<Share, FeedPage>(data, (share) => share.author.id !== id),
  );
  // Kişinin paylaşım ayrıntıları ve ızgarası artık görünmez. Ayrıntı sorgusu açık olsa da (P-02
  // ekranda, aktif) silinir: yoksa kalıcı önbellekte kalır ve bağlantı yokken yeniden açılabilirdi
  // (Kugisaki M6b K-1). Açık P-02 olaydan sonra kapanır (events).
  client.removeQueries({
    predicate: (query) => {
      const shareId = shareIdOf(query.queryKey, 'share');
      if (shareId === null) return false;
      return (query.state.data as Share | undefined)?.author.id === id;
    },
  });
  client.removeQueries({ queryKey: SOCIAL_KEYS.userShares(id) });
  // Profil: açık P-22 yenilenmeden kapanır (events); açık değilse kayıt silinir (diskte kalmasın),
  // açıksa kalan kopya kapanana kadar "arkadaş değil" olur.
  const profileQuery = client.getQueryCache().find({ queryKey: SOCIAL_KEYS.user(id), exact: true });
  if (profileQuery && profileQuery.getObserversCount() > 0) {
    patchQueryData<UserProfile>(client, SOCIAL_KEYS.user(id), (profile) =>
      profile ? { ...profile, relationship: { status: 'NONE', requestId: null } } : profile,
    );
  } else {
    client.removeQueries({ queryKey: SOCIAL_KEYS.user(id), exact: true });
  }
  // Arkadaş listesi ve gelen istekler.
  patchQueryData<Pages<Friend>>(client, SOCIAL_KEYS.friends, (data) =>
    filterPages<Friend, Page<Friend>>(data, (row) => row.id !== id),
  );
  patchQueryData<Pages<IncomingRequest>>(client, SOCIAL_KEYS.incoming, (data) =>
    filterPages<IncomingRequest, Page<IncomingRequest>>(data, (row) => row.sender.id !== id),
  );
  // Arama ve beğenenler: kişi görünmez.
  patchQueriesData<UserWithRelationship[]>(client, { queryKey: SOCIAL_KEYS.searchRoot }, (rows) =>
    rows?.filter((row) => row.user.id !== id),
  );
  patchQueriesData<Pages<Liker>>(
    client,
    { predicate: (query) => shareIdOf(query.queryKey, 'likes') !== null },
    (data) => filterPages<Liker, Page<Liker>>(data, (row) => row.user.id !== id),
  );

  void client.invalidateQueries({ queryKey: SHARE_KEYS.feed });
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.friends });
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.incoming });
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.notifications });
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.badgesRoot });
  void client.invalidateQueries({ queryKey: ME_QUERY_KEY });
  void client.invalidateQueries({ queryKey: BLOCK_KEYS.blocks });
  return shareIds;
}

/** Kişinin önbellekte görülen paylaşım kimlikleri (akış, ayrıntılar, ızgara). */
function sharesOfAuthor(client: QueryClient, authorId: string): string[] {
  const ids = new Set<string>();
  for (const [, data] of client.getQueriesData<InfiniteData<FeedPage, unknown>>({
    queryKey: SHARE_KEYS.feed,
  })) {
    for (const page of data?.pages ?? []) {
      for (const share of page.items) if (share.author.id === authorId) ids.add(share.id);
    }
  }
  for (const [, data] of client.getQueriesData<Pages<Share>>({
    queryKey: SOCIAL_KEYS.userShares(authorId),
  })) {
    for (const page of data?.pages ?? []) for (const share of page.items) ids.add(share.id);
  }
  for (const query of client.getQueryCache().findAll()) {
    const shareId = shareIdOf(query.queryKey, 'share');
    if (shareId !== null && (query.state.data as Share | undefined)?.author.id === authorId) {
      ids.add(shareId);
    }
  }
  return [...ids];
}

/** 15.3 başarılı: satır listeden kalkar; arkadaşlık geri gelmez, kişi yeniden aranabilir. */
export async function afterUnblock(client: QueryClient, userId: string): Promise<void> {
  // Sürmekte olan (eski) liste okuması satırı geri getirmesin (Kugisaki M6b K-4): önce iptal
  // edilir (iptalin eski veriye dönüşü bitene kadar beklenir), sonra satır kaldırılır.
  await cancelRefresh(client, { queryKey: BLOCK_KEYS.blocks });
  patchQueryData<Pages<BlockedUser>>(client, BLOCK_KEYS.blocks, (data) =>
    filterPages<BlockedUser, Page<BlockedUser>>(data, (row) => row.id !== userId),
  );
  client.removeQueries({ queryKey: SOCIAL_KEYS.user(userId) });
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.searchRoot });
}

/**
 * Paylaşım şikayeti kabul edildi (201): paylaşım şikayet edenin akışından, profil ızgarasından ve
 * medya erişiminden hemen kalkar (sözleşme 15.1 adım 6.4, `hidden_shares`).
 */
export function afterShareReported(client: QueryClient, shareId: string): void {
  const authorId = findShare(client, shareId)?.author.id;
  updateShareEverywhere(client, shareId, () => null);
  patchQueriesData<Pages<Share>>(client, { queryKey: ['social', 'userShares'] }, (data) =>
    filterPages<Share, Page<Share>>(data, (share) => share.id !== shareId),
  );
  // Açık P-02'deki (aktif) sorgu da silinir; kalıcı önbellekte kalmaz (Kugisaki M6b K-1).
  client.removeQueries({ queryKey: SHARE_KEYS.share(shareId) });
  client.removeQueries({ queryKey: SHARE_KEYS.likes(shareId) });
  void client.invalidateQueries({ queryKey: SHARE_KEYS.feed });
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.notifications });
  if (authorId) void client.invalidateQueries({ queryKey: SOCIAL_KEYS.userShares(authorId) });
}
