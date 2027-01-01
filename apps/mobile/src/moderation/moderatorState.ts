// Moderatör eylemlerinden sonra yerel durum (KOMBIN-MODERASYON-03; sözleşme 6.8, 16.3-16.7):
// - Kapanan kayıt M-03 listesinden hemen çıkar, liste ve Şikayetler rozeti (`badges.
//   openModerationCases`) sunucudan yeniden okunur; rozet beklerken 1 azaltılır (0'ın altına inmez).
// - Kaldırılan paylaşım ve askıya alınan kişinin içeriği moderatörün kendi akış / profil
//   önbelleğinden de düşer (moderatör aynı zamanda arkadaş olabilir).
// - M-04'ten M-03'e dönüşte kısa bildirim yalnız bellekte bekler (Y-01 flash kalıbı).
// - Rol düştüyse (`403 FORBIDDEN`) `me` ve rozet yeniden okunur; Y-01'den Moderasyon bölümü kalkar.
import type { BadgesResponse, ModerationActionName } from '@kombin/contract';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { cancelRefresh, patchQueriesData, patchQueryData } from '../query/patchCache.ts';
import { ME_QUERY_KEY, registerUserDataCleaner } from '../session/userData.ts';
import { SHARE_KEYS } from '../share/api.ts';
import { updateShareEverywhere } from '../share/hooks.ts';
import { SOCIAL_KEYS } from '../social/api.ts';
import type { Page } from '../wear/api.ts';
import { MODERATION_KEYS, type CaseSummary, type SuspendedUser } from './moderatorApi.ts';
import { CASES_TEXTS } from './texts.ts';

let pendingFlash: string | null = null;

registerUserDataCleaner(() => {
  pendingFlash = null;
});

export function setCasesFlash(message: string): void {
  pendingFlash = message;
}

export function takeCasesFlash(): string | null {
  const value = pendingFlash;
  pendingFlash = null;
  return value;
}

/** Yalnız testler için. */
export function resetModeratorStateForTests(): void {
  pendingFlash = null;
}

export const ACTION_DONE_TEXT: Record<ModerationActionName, string> = {
  DISMISS: CASES_TEXTS.dismissed,
  REMOVE_SHARE: CASES_TEXTS.shareRemoved,
  SUSPEND: CASES_TEXTS.suspended,
};

/** Şikayetler rozeti 1 azalır (sunucu sayımı gelene kadar); `null` (rol yok) değişmez. */
function decrementCaseBadge(client: QueryClient): void {
  patchQueriesData<BadgesResponse>(client, { queryKey: SOCIAL_KEYS.badgesRoot }, (old) =>
    old && typeof old.openModerationCases === 'number'
      ? { ...old, openModerationCases: Math.max(0, old.openModerationCases - 1) }
      : old,
  );
}

export function refreshCaseBadge(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.badgesRoot });
}

/** Kayıt artık açık değil (eylem başarılı, `404`, `409 CASE_CLOSED`): listeden çıkar. */
export function forgetCase(client: QueryClient, caseId: string): void {
  let removed = false;
  patchQueryData<InfiniteData<Page<CaseSummary>, unknown>>(
    client,
    MODERATION_KEYS.cases,
    (data) => {
      if (!data) return data;
      return {
        ...data,
        pages: data.pages.map((page) => {
          const items = page.items.filter((item) => item.id !== caseId);
          if (items.length !== page.items.length) removed = true;
          return { ...page, items };
        }),
      };
    },
  );
  if (removed) decrementCaseBadge(client);
  void client.invalidateQueries({ queryKey: MODERATION_KEYS.cases });
  refreshCaseBadge(client);
}

/** 16.3-16.5 başarılı. */
export function afterCaseAction(
  client: QueryClient,
  caseId: string,
  action: ModerationActionName,
  shareIds: readonly string[],
): void {
  forgetCase(client, caseId);
  if (action === 'REMOVE_SHARE') {
    for (const id of shareIds) {
      updateShareEverywhere(client, id, () => null);
      client.removeQueries({ queryKey: SHARE_KEYS.share(id) });
      client.removeQueries({ queryKey: SHARE_KEYS.likes(id) });
    }
    void client.invalidateQueries({ queryKey: SHARE_KEYS.feed });
  }
  if (action === 'SUSPEND') {
    // Askıdaki kişinin paylaşımları, profili ve arkadaş listesindeki yeri görünmez (16.5).
    for (const id of shareIds) {
      updateShareEverywhere(client, id, () => null);
      client.removeQueries({ queryKey: SHARE_KEYS.share(id) });
    }
    void client.invalidateQueries({ queryKey: SHARE_KEYS.feed });
    void client.invalidateQueries({ queryKey: SOCIAL_KEYS.friends });
    void client.invalidateQueries({ queryKey: SOCIAL_KEYS.userRoot });
    void client.invalidateQueries({ queryKey: MODERATION_KEYS.suspended });
  }
}

/**
 * Bağlantısız denemeden sonra yinelenen eylem `409 CASE_CLOSED` aldı: kaydı ilk denememiz mi
 * yoksa başka bir moderatör mü kapattı bilinmez (sonuçlanmış kayıt 16.2'de `404`). Paylaşımlar
 * önbellekten silinmez (karar "reddet" olmuş olabilir); etkilenebilecek her şey yeniden okunur.
 */
export function afterUncertainCaseClose(
  client: QueryClient,
  caseId: string,
  shareIds: readonly string[],
): void {
  forgetCase(client, caseId);
  for (const id of shareIds) {
    void client.invalidateQueries({ queryKey: SHARE_KEYS.share(id) });
  }
  void client.invalidateQueries({ queryKey: SHARE_KEYS.feed });
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.friends });
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.userRoot });
  void client.invalidateQueries({ queryKey: MODERATION_KEYS.suspended });
}

/** 16.7 başarılı ya da `404` (bu arada kaldırıldı): satır listeden kalkar. */
export async function forgetSuspended(client: QueryClient, userId: string): Promise<void> {
  // Sürmekte olan eski okuma satırı geri getirmesin (M6b K-4 ile aynı).
  await cancelRefresh(client, { queryKey: MODERATION_KEYS.suspended });
  patchQueryData<InfiniteData<Page<SuspendedUser>, unknown>>(
    client,
    MODERATION_KEYS.suspended,
    (data) =>
      data
        ? {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              items: page.items.filter((item) => item.id !== userId),
            })),
          }
        : data,
  );
}

/** Askı kalktı: kişi yeniden görünür (arkadaş listesi, akış). */
export function afterUnsuspend(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: SHARE_KEYS.feed });
  void client.invalidateQueries({ queryKey: SOCIAL_KEYS.friends });
}

/** `403 FORBIDDEN`: rol bu arada düşmüş olabilir; Y-01 bölümü `me` ile kalkar. */
export function afterForbidden(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: ME_QUERY_KEY });
  refreshCaseBadge(client);
}
