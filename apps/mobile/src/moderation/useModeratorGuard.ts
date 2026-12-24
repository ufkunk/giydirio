// Moderatör ekranları (M-03..M-05) yalnız MODERATOR / OWNER içindir (sözleşme 16). Rol `me`'den
// okunur; `USER` ise (rol düştü, ya da ekran başka yoldan açıldı) ekran istek atmadan kapanır.
// Sunucu her istekte rolü yeniden denetler (`403 FORBIDDEN`); bu yalnız istemci tarafı perdedir.
// `me` önbellekte yokken okunamazsa (bağlantı yok / 5xx) ekran sonsuz iskelette kalmaz: hata kutusu
// + "Tekrar dene" (`meError`, `retryMe`).
import { useRouter } from 'expo-router';
import { useCallback, useEffect } from 'react';
import { useMe } from '../api/me.ts';

export function isModeratorRole(role: string | undefined): boolean {
  return role === 'MODERATOR' || role === 'OWNER';
}

export function useLeave(fallback: '/ayarlar' | '/sikayetler'): () => void {
  const router = useRouter();
  return useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(fallback);
  }, [router, fallback]);
}

export interface ModeratorGuard {
  /** `true`: istek atılabilir. */
  readonly allowed: boolean;
  /** Rol okunamadı (önbellekte `me` yok, istek hata verdi); `null` değilse hata kutusu çizilir. */
  readonly meError: Error | null;
  readonly meErrorUpdatedAt: number;
  readonly retryMe: () => void;
}

/** Rol `USER` görünürse ekran kapanır. */
export function useModeratorGuard(leave: () => void): ModeratorGuard {
  const me = useMe(true);
  const role = me.data?.role;
  const allowed = isModeratorRole(role);
  const denied = role !== undefined && !allowed;
  useEffect(() => {
    if (denied) leave();
  }, [denied, leave]);
  const { refetch } = me;
  const retryMe = useCallback(() => void refetch(), [refetch]);
  return {
    allowed,
    meError: me.data === undefined && me.isError ? me.error : null,
    meErrorUpdatedAt: me.errorUpdatedAt,
    retryMe,
  };
}
