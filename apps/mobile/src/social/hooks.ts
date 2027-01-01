// Arkadaşlık sorguları (7.1-7.4, 7.6) ve ilişki eylemleri (7.5, 7.8-7.11).
// İlişki değişince bütün kopyalar birlikte güncellenir: arama sonuçları, kişi profili, gelen
// istekler; arkadaş olununca / çıkınca arkadaş listesi, `me` (`friendCount`, sözleşme 6.1 istemci
// kuralı), akış ve rozetler yenilenir.
import type { Relationship, Share } from '@kombin/contract';
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, NetworkError } from '../api/errors.ts';
import { isAbort, messageFor } from '../auth/submitErrors.ts';
import { blockedSince, moderationSequence } from '../moderation/events.ts';
import { cancelRefresh, patchQueriesData, patchQueryData } from '../query/patchCache.ts';
import { ME_QUERY_KEY } from '../session/userData.ts';
import { SHARE_KEYS, fetchUserShares } from '../share/api.ts';
import type { Page } from '../wear/api.ts';
import { nextCursorOf } from '../wear/hooks.ts';
import {
  SOCIAL_KEYS,
  acceptFriendRequest,
  fetchFriends,
  fetchIncomingRequests,
  fetchUserProfile,
  rejectFriendRequest,
  removeFriend,
  searchUsers,
  sendFriendRequest,
  withdrawFriendRequest,
  type Friend,
  type IncomingRequest,
  type UserProfile,
  type UserWithRelationship,
} from './api.ts';
import { adjustBadges, revertBadges } from './badges.ts';
import { FRIENDS_TEXTS as T } from './texts.ts';

export const SEARCH_MIN_LENGTH = 3;
export const SEARCH_MAX_LENGTH = 20;

export function useFriends() {
  return useInfiniteQuery({
    queryKey: SOCIAL_KEYS.friends,
    queryFn: ({ pageParam, signal }) => fetchFriends(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<Friend>, all: Page<Friend>[]) => nextCursorOf(last, all),
  });
}

export function useIncomingRequests() {
  return useInfiniteQuery({
    queryKey: SOCIAL_KEYS.incoming,
    queryFn: ({ pageParam, signal }) => fetchIncomingRequests(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<IncomingRequest>, all: Page<IncomingRequest>[]) =>
      nextCursorOf(last, all),
  });
}

export function useUserProfile(id: string) {
  return useQuery({
    queryKey: SOCIAL_KEYS.user(id),
    queryFn: ({ signal }) => fetchUserProfile(id, signal),
    refetchOnMount: 'always',
  });
}

export function useUserShares(id: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: SOCIAL_KEYS.userShares(id),
    queryFn: ({ pageParam, signal }) => fetchUserShares(id, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<Share>, all: Page<Share>[]) => nextCursorOf(last, all),
    enabled,
    refetchOnMount: 'always',
  });
}

/**
 * 7.1 arama. 3 karakterden kısa sorguda istek yok; `locked` (429 `Retry-After`) iken de yok.
 * Yeni sorgu gelene kadar eski sonuçlar ekranda kalır (`placeholderData`).
 */
export function useUserSearch(q: string, locked: boolean) {
  return useQuery({
    queryKey: SOCIAL_KEYS.search(q),
    queryFn: ({ signal }) => searchUsers(q, signal),
    enabled: q.length >= SEARCH_MIN_LENGTH && !locked,
    placeholderData: (previous) => previous,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
  });
}

/** Debounce: yazmayı bırakınca (300 ms) değer. */
export function useDebounced(value: string, delayMs = 300): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

// ---------- Önbellek güncellemeleri ----------

/** Bir kişinin ilişkisini arama sonuçlarında ve profilde değiştirir. */
export function setRelationship(client: QueryClient, userId: string, relationship: Relationship) {
  patchQueriesData<UserWithRelationship[]>(client, { queryKey: SOCIAL_KEYS.searchRoot }, (rows) =>
    rows?.map((row) => (row.user.id === userId ? { ...row, relationship } : row)),
  );
  patchQueryData<UserProfile>(client, SOCIAL_KEYS.user(userId), (profile) =>
    profile ? { ...profile, relationship } : profile,
  );
}

type IncomingData = InfiniteData<Page<IncomingRequest>, unknown>;

/** Kaldırılan satırın yeri: ret başarısız olursa yalnız bu satır geri konur. */
export interface IncomingPosition {
  readonly row: IncomingRequest;
  readonly page: number;
  readonly index: number;
}

export function removeIncoming(client: QueryClient, requestId: string): IncomingPosition | null {
  let position: IncomingPosition | null = null;
  patchQueryData<IncomingData>(client, SOCIAL_KEYS.incoming, (data) =>
    data
      ? {
          ...data,
          pages: data.pages.map((page, pageIndex) => {
            const index = page.items.findIndex((row) => row.id === requestId);
            if (index < 0) return page;
            position ??= { row: page.items[index]!, page: pageIndex, index };
            return { ...page, items: page.items.filter((row) => row.id !== requestId) };
          }),
        }
      : data,
  );
  return position;
}

/** Ret geri alınırken yalnız o satır eski yerine konur; arada değişen diğer satırlar korunur. */
export function restoreIncoming(client: QueryClient, position: IncomingPosition): void {
  patchQueryData<IncomingData>(client, SOCIAL_KEYS.incoming, (data) => {
    if (!data || data.pages.length === 0) return data;
    if (data.pages.some((page) => page.items.some((row) => row.id === position.row.id))) {
      return data;
    }
    const target = Math.min(position.page, data.pages.length - 1);
    return {
      ...data,
      pages: data.pages.map((page, pageIndex) => {
        if (pageIndex !== target) return page;
        const items = [...page.items];
        items.splice(Math.min(position.index, items.length), 0, position.row);
        return { ...page, items };
      }),
    };
  });
}

/** Kabul edilen istek önbellekte işaretlenir: bölüm / ekran değişse de satır "Arkadaşsınız" kalır. */
export function markIncomingAccepted(client: QueryClient, requestId: string): void {
  patchQueryData<IncomingData>(client, SOCIAL_KEYS.incoming, (data) =>
    data
      ? {
          ...data,
          pages: data.pages.map((page) =>
            page.items.some((row) => row.id === requestId)
              ? {
                  ...page,
                  items: page.items.map((row) =>
                    row.id === requestId ? { ...row, accepted: true as const } : row,
                  ),
                }
              : page,
          ),
        }
      : data,
  );
}

/**
 * Arkadaşlık kuruldu ya da kalktı: liste, sayı (`me`), akış ve kişinin ızgarası yenilenir.
 * `incoming`: gelen istekler de yeniden okunur (P-21 / P-22'den kurulan arkadaşlıkta o kişinin
 * isteği listeden kalkar). P-20'deki iyimser kabulde verilmez; satır "Arkadaşsınız" kalır.
 */
export function afterFriendshipChange(
  client: QueryClient,
  userId: string,
  options: { incoming?: boolean } = {},
) {
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.friends });
  void client.invalidateQueries({ queryKey: ME_QUERY_KEY });
  void client.invalidateQueries({ queryKey: SHARE_KEYS.feed });
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.userShares(userId) });
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.badgesRoot });
  if (options.incoming) void client.invalidateQueries({ queryKey: SOCIAL_KEYS.incoming });
}

// ---------- Eylem hataları ----------

export type ActionProblem =
  | { readonly kind: 'offline' }
  | { readonly kind: 'api'; readonly code: string; readonly text: string };

export function problemOf(error: unknown): ActionProblem | null {
  if (isAbort(error)) return null;
  if (error instanceof ApiError) return { kind: 'api', code: error.code, text: messageFor(error) };
  if (error instanceof NetworkError) return { kind: 'offline' };
  return { kind: 'api', code: 'INTERNAL_ERROR', text: T.error };
}

function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

export type RelationshipAction = 'add' | 'withdraw' | 'accept' | 'reject';

export interface PendingAction {
  readonly userId: string;
  readonly action: RelationshipAction;
  readonly requestId: string | null;
}

/**
 * Arama (P-21) ve kişi profili (P-22) eylemleri: iyimser değil, düğme "gönderiliyor" hâlinde bekler
 * (g5-paylasim-9). Hata tek kutuda gösterilir; bağlantı yoksa "Tekrar dene" son eylemi yineler.
 */
export function useRelationshipActions() {
  const client = useQueryClient();
  const mounted = useMounted();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ action: PendingAction; problem: ActionProblem } | null>(
    null,
  );

  // Kilit ref ile: çift dokunuşta ikinci çağrı, durum çizilmeden önce de geri döner.
  const running = useRef(false);

  const run = useCallback(
    async (pending: PendingAction) => {
      if (running.current) return;
      const { userId, action, requestId } = pending;
      if (action !== 'add' && !requestId) {
        // Sözleşme dışı yanıt (istek kimliği yok): düğme sessiz kalmaz, genel hata gösterilir ve
        // ilişki yeniden okunur.
        setProblem({
          action: pending,
          problem: { kind: 'api', code: 'INTERNAL_ERROR', text: T.error },
        });
        void client.invalidateQueries({ queryKey: SOCIAL_KEYS.searchRoot });
        void client.invalidateQueries({ queryKey: SOCIAL_KEYS.user(userId) });
        return;
      }
      running.current = true;
      setBusy(userId);
      setProblem(null);
      // İstek sürerken kişi engellenirse geç gelen yanıt önbelleğe ilişki yazmaz (Kugisaki M6b K-10).
      const since = moderationSequence();
      try {
        if (action === 'add') {
          const relationship = await sendFriendRequest(userId);
          if (blockedSince(userId, since)) return;
          setRelationship(client, userId, relationship);
          if (relationship.status === 'FRIEND') {
            afterFriendshipChange(client, userId, { incoming: true });
          }
        } else if (action === 'withdraw' && requestId) {
          await withdrawFriendRequest(requestId);
          if (blockedSince(userId, since)) return;
          setRelationship(client, userId, { status: 'NONE', requestId: null });
        } else if (action === 'accept' && requestId) {
          await acceptFriendRequest(requestId);
          if (blockedSince(userId, since)) return;
          setRelationship(client, userId, { status: 'FRIEND', requestId: null });
          removeIncoming(client, requestId);
          adjustBadges(client, { pendingFriendRequests: -1 });
          afterFriendshipChange(client, userId, { incoming: true });
        } else if (action === 'reject' && requestId) {
          await rejectFriendRequest(requestId);
          if (blockedSince(userId, since)) return;
          setRelationship(client, userId, { status: 'NONE', requestId: null });
          removeIncoming(client, requestId);
          adjustBadges(client, { pendingFriendRequests: -1 });
          // Yoldaki liste yanıtı ret işlenmeden okunmuş olabilir: iptal edilir, yeniden okunur.
          void client.invalidateQueries({ queryKey: SOCIAL_KEYS.incoming });
          void client.invalidateQueries({ queryKey: SOCIAL_KEYS.badgesRoot });
        }
      } catch (error) {
        const found = problemOf(error);
        if (blockedSince(userId, since)) return;
        if (found?.kind === 'api' && found.code === 'ALREADY_FRIENDS') {
          setRelationship(client, userId, { status: 'FRIEND', requestId: null });
          afterFriendshipChange(client, userId, { incoming: true });
        } else if (
          found?.kind === 'api' &&
          (found.code === 'REQUEST_NOT_PENDING' || found.code === 'NOT_FOUND')
        ) {
          // İstek ya da kişi değişti: güncel ilişki yeniden okunur.
          void client.invalidateQueries({ queryKey: SOCIAL_KEYS.searchRoot });
          void client.invalidateQueries({ queryKey: SOCIAL_KEYS.user(userId) });
          void client.invalidateQueries({ queryKey: SOCIAL_KEYS.incoming });
        }
        if (found && mounted.current) setProblem({ action: pending, problem: found });
      } finally {
        running.current = false;
        if (mounted.current) setBusy(null);
      }
    },
    [client, mounted],
  );

  const retry = useCallback(() => {
    if (problem) void run(problem.action);
  }, [problem, run]);

  const clearProblem = useCallback(() => setProblem(null), []);

  return { busy, problem, run, retry, clearProblem };
}

/** İlişkiden düğme eylemi (P-21 / P-22; `FRIEND`'de düğme değil rozet). */
export function primaryActionOf(userId: string, relationship: Relationship): PendingAction | null {
  switch (relationship.status) {
    case 'NONE':
      return { userId, action: 'add', requestId: null };
    case 'REQUEST_SENT':
      return { userId, action: 'withdraw', requestId: relationship.requestId };
    case 'REQUEST_RECEIVED':
      return { userId, action: 'accept', requestId: relationship.requestId };
    default:
      return null;
  }
}

// ---------- P-20 İstekler: iyimser kabul / ret ----------

/**
 * Süren eylem. `accepted`: satır "Arkadaşsınız"; `rejected`: satır gizli. Bu arada gelen eski liste
 * yanıtı düğmeleri ya da satırı geri getirmesin.
 */
export type RequestOutcome = 'accepted' | 'rejected';

/**
 * Gelen isteği kabul / ret (7.10 / 7.11), iyimser:
 * - Kabul: satır hemen "Arkadaşsınız" olur, rozet 1 azalır; istek liste yenilenince kalkar
 *   (g5-paylasim-8 "SONUÇLAR (BU EKRAN AÇIKKEN)").
 * - Ret: satır hemen kalkar, rozet 1 azalır (onaysız).
 * Başarısızsa eski hâline döner, satırın altında kutu: bağlantı yoksa "Bağlantı yok." + "Tekrar
 * dene"; `409 REQUEST_NOT_PENDING` "Bu istek artık geçerli değil." (satır yenilemede kalkar).
 * Telefon bağlantısızsa istek gönderilmez, satır değişmez.
 */
export function useIncomingActions(online: boolean) {
  const client = useQueryClient();
  const mounted = useMounted();
  const busy = useRef(new Set<string>());
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, RequestOutcome>>(() => new Map());
  const [problems, setProblems] = useState<
    ReadonlyMap<string, { action: 'accept' | 'reject'; problem: ActionProblem }>
  >(() => new Map());

  const setProblemFor = useCallback(
    (id: string, value: { action: 'accept' | 'reject'; problem: ActionProblem } | null) => {
      if (!mounted.current) return;
      setProblems((current) => {
        if (!value && !current.has(id)) return current;
        const next = new Map(current);
        if (value) next.set(id, value);
        else next.delete(id);
        return next;
      });
    },
    [mounted],
  );

  const setOutcome = useCallback(
    (id: string, value: RequestOutcome | null) => {
      if (!mounted.current) return;
      setOutcomes((current) => {
        const next = new Map(current);
        if (value) next.set(id, value);
        else next.delete(id);
        return next;
      });
    },
    [mounted],
  );

  const act = useCallback(
    async (request: IncomingRequest, action: 'accept' | 'reject') => {
      if (busy.current.has(request.id)) return;
      if (!online) {
        setProblemFor(request.id, { action, problem: { kind: 'offline' } });
        return;
      }
      busy.current.add(request.id);
      setProblemFor(request.id, null);
      // İyimser hâl: kabulde yerel işaret (diske yazılmaz), retçe satır önbellekten kalkar.
      let position: IncomingPosition | null = null;
      if (action === 'accept') {
        setOutcome(request.id, 'accepted');
      } else {
        // Yoldaki bir liste yenilemesi kaldırılan satırı geri getirmesin. İptal edilen yenileme hemen
        // yeniden başlayabilir (bekleyen sonraki sayfa, useNextPage.ts): satır ayrıca gizlenir.
        setOutcome(request.id, 'rejected');
        await cancelRefresh(client, { queryKey: SOCIAL_KEYS.incoming });
        position = removeIncoming(client, request.id);
      }
      // Yoldaki bir rozet yoklaması iyimser sayıyı ezmesin.
      await cancelRefresh(client, { queryKey: SOCIAL_KEYS.badgesRoot });
      const applied = adjustBadges(client, { pendingFriendRequests: -1 });
      try {
        if (action === 'accept') {
          await acceptFriendRequest(request.id);
          // Yoldaki bir liste yenilemesi işareti ezmesin; işaret önbellekte kalır.
          await cancelRefresh(client, { queryKey: SOCIAL_KEYS.incoming });
          markIncomingAccepted(client, request.id);
          setOutcome(request.id, null);
          setRelationship(client, request.sender.id, { status: 'FRIEND', requestId: null });
          afterFriendshipChange(client, request.sender.id);
        } else {
          await rejectFriendRequest(request.id);
          // Ret işlenmeden okunmuş liste geldiyse ya da yoldaysa satır yine kaldırılır.
          await cancelRefresh(client, { queryKey: SOCIAL_KEYS.incoming });
          removeIncoming(client, request.id);
          setOutcome(request.id, null);
          setRelationship(client, request.sender.id, { status: 'NONE', requestId: null });
          void client.invalidateQueries({ queryKey: SOCIAL_KEYS.badgesRoot });
        }
      } catch (error) {
        revertBadges(client, applied);
        if (position) restoreIncoming(client, position);
        setOutcome(request.id, null);
        const found = problemOf(error);
        if (found) setProblemFor(request.id, { action, problem: found });
        if (found?.kind === 'api') {
          void client.invalidateQueries({ queryKey: SOCIAL_KEYS.badgesRoot });
        }
      } finally {
        busy.current.delete(request.id);
      }
    },
    [client, online, setOutcome, setProblemFor],
  );

  /**
   * Liste yenilenince eski hata kutuları kalkar. `outcomes` temizlenmez: yalnız süren kabul ve
   * retleri tutar (bitince `act` siler); yenilenen liste onları henüz işlenmemiş gösterebilir.
   */
  const clearProblems = useCallback(() => setProblems(new Map()), []);

  return { outcomes, problems, act, clearProblems };
}

// ---------- P-22 Arkadaşlıktan çıkar ----------

export function useUnfriend(userId: string, onDone: () => void) {
  const client = useQueryClient();
  const mounted = useMounted();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ActionProblem | null>(null);

  const running = useRef(false);

  const confirm = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await removeFriend(userId);
      setRelationship(client, userId, { status: 'NONE', requestId: null });
      client.removeQueries({ queryKey: SOCIAL_KEYS.userShares(userId) });
      afterFriendshipChange(client, userId);
      if (mounted.current) onDone();
    } catch (error) {
      const found = problemOf(error);
      if (found?.kind === 'api' && found.code === 'NOT_FOUND') {
        // Zaten arkadaş değil (ya da hesap yok): profil yeniden okunur.
        void client.invalidateQueries({ queryKey: SOCIAL_KEYS.user(userId) });
        afterFriendshipChange(client, userId);
        if (mounted.current) onDone();
      } else if (found && mounted.current) {
        setProblem(found);
      }
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [client, mounted, onDone, userId]);

  return { busy, problem, confirm, clearProblem: () => setProblem(null) };
}
