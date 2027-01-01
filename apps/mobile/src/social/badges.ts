// Rozet yoklaması (sözleşme 6.8 `GET /badges`, mimari 7.1: push yok).
// - Yalnız ana sekmeler açıkken (oturum var, yasal kabul tamam) ve uygulama ön plandayken: açılışta,
//   uygulama öne gelince (TanStack `focusManager`, kök yerleşim AppState'e bağlar) ve açık ekranda
//   60 sn'de bir. Arka planda yoklanmaz (`refetchIntervalInBackground: false`).
// - Sorgu anahtarı oturum kullanıcısının kimliğini içerir; kalıcı önbelleğe yazılmaz; çıkışta
//   sorgu önbelleğiyle birlikte silinir (userData.clearUserData).
// - `429`: `Retry-After` (yoksa 60 sn) dolana kadar ağa çıkılmaz; öne gelme veya ekran açılışı da
//   bu süreyi delmez. Son bilinen sayılar ekranda kalır.
import type { BadgesResponse } from '@kombin/contract';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useMe } from '../api/me.ts';
import { ApiError } from '../api/errors.ts';
import { retryAfterOf } from '../auth/submitErrors.ts';
import { patchQueriesData } from '../query/patchCache.ts';
import { registerUserDataCleaner } from '../session/userData.ts';
import { SOCIAL_KEYS, fetchBadges } from './api.ts';

export const BADGES_POLL_MS = 60_000;

let blocked: { until: number; error: ApiError } | null = null;

registerUserDataCleaner(() => {
  blocked = null;
});

/** Yalnız testler için. */
export function resetBadgesForTests(): void {
  blocked = null;
}

/** Yalnız testler için: 429 kilidi var mı? */
export function badgesBlockedForTests(): boolean {
  return blocked !== null;
}

async function loadBadges(signal: AbortSignal): Promise<BadgesResponse> {
  if (blocked !== null) {
    if (Date.now() < blocked.until) throw blocked.error;
    blocked = null;
  }
  try {
    return await fetchBadges(signal);
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) {
      blocked = { until: Date.now() + retryAfterOf(error) * 1000, error };
    }
    throw error;
  }
}

function nextPoll(): number {
  if (blocked === null) return BADGES_POLL_MS;
  return Math.max(BADGES_POLL_MS, blocked.until - Date.now());
}

/**
 * Yoklayan gözlemci: ana sekme yerleşimi bir kez çağırır (sekmelerin üstündeki ekranlar açıkken de
 * sekme yerleşimi takılı kalır, yoklama sürer).
 */
export function useBadgesPolling(): void {
  const me = useMe(true);
  const userId = me.data?.id ?? null;
  useQuery({
    queryKey: SOCIAL_KEYS.badges(userId ?? 'none'),
    queryFn: ({ signal }) => loadBadges(signal),
    enabled: userId !== null,
    refetchInterval: nextPoll,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
    // Kendi kilidi var (`Retry-After`); 5xx / bağlantı hatası bir sonraki turda yeniden denenir.
    retry: false,
  });
}

const ZERO: BadgesResponse = {
  pendingFriendRequests: 0,
  unreadNotifications: 0,
  openModerationCases: null,
};

/** Rozet sayılarını okur (istek göndermez; yoklama `useBadgesPolling`'de). */
export function useBadges(): BadgesResponse {
  const me = useMe(true);
  const userId = me.data?.id ?? null;
  const query = useQuery({
    queryKey: SOCIAL_KEYS.badges(userId ?? 'none'),
    queryFn: ({ signal }) => loadBadges(signal),
    enabled: false,
  });
  return userId !== null && query.data ? query.data : ZERO;
}

/** Bir ekran açılınca rozetler hemen yenilenir (ör. Arkadaşlar, Bildirimler). */
export function useRefreshBadges(): () => void {
  const client = useQueryClient();
  // Kararlı kimlik: `useFocusEffect` / `useEffect` bağımlılığında her çizimde yeniden çalışmasın.
  return useCallback(
    () => void client.invalidateQueries({ queryKey: SOCIAL_KEYS.badgesRoot }),
    [client],
  );
}

type BadgeChange = Partial<Record<'pendingFriendRequests' | 'unreadNotifications', number>>;

/**
 * İyimser değişiklik (ör. istek kabulü: bekleyen sayı 1 azalır). Sayı 0'ın altına inmez; dönen
 * değer gerçekten uygulanan değişikliktir. Geri almak için bunun tersi verilir (0'da kalmış bir
 * sayı geri almada 1 olmaz).
 */
export function adjustBadges(client: QueryClient, change: BadgeChange): Required<BadgeChange> {
  const applied = { pendingFriendRequests: 0, unreadNotifications: 0 };
  patchQueriesData<BadgesResponse>(client, { queryKey: SOCIAL_KEYS.badgesRoot }, (old) => {
    if (!old) return old;
    const pendingFriendRequests = Math.max(
      0,
      old.pendingFriendRequests + (change.pendingFriendRequests ?? 0),
    );
    const unreadNotifications = Math.max(
      0,
      old.unreadNotifications + (change.unreadNotifications ?? 0),
    );
    applied.pendingFriendRequests = pendingFriendRequests - old.pendingFriendRequests;
    applied.unreadNotifications = unreadNotifications - old.unreadNotifications;
    return { ...old, pendingFriendRequests, unreadNotifications };
  });
  return applied;
}

/** `adjustBadges`'in uyguladığı değişikliği geri alır. */
export function revertBadges(client: QueryClient, applied: Required<BadgeChange>): void {
  if (applied.pendingFriendRequests === 0 && applied.unreadNotifications === 0) return;
  adjustBadges(client, {
    pendingFriendRequests: -applied.pendingFriendRequests,
    unreadNotifications: -applied.unreadNotifications,
  });
}
