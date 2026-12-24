// Engelleme ve paylaşım şikayeti sonrası açık ekranların kapanması (g6-ayarlar-4 M-02 notu:
// "P-22'den gelindiyse önceki ekrana dönülür"; g6-ayarlar-6: şikayet edilen paylaşım görünmez).
// Olaylar artan sıra numarasıyla tutulur; bir ekran yalnız KENDİSİ açıldıktan SONRA olan olaya
// tepki verir (daha sonra açılan eski bir profil kendiliğinden kapanmaz, sunucunun 404'ünü gösterir).
// Yalnız bellekte durur, oturum kullanıcısına bağlıdır: çıkışta / başka kullanıcı girişinde silinir.
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { registerUserDataCleaner } from '../session/userData.ts';

let sequence = 0;
const blockedAt = new Map<string, number>();
const hiddenAt = new Map<string, number>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Şu anki sıra: ekran açılışında saklanır. */
export function moderationSequence(): number {
  return sequence;
}

/** Engellenen kişinin önbellekte görülen paylaşımları (paylaşım → yazar); P-02 yazarı bilmese de. */
const shareAuthors = new Map<string, string>();

export function noteUserBlocked(userId: string, shareIds: readonly string[] = []): void {
  sequence += 1;
  blockedAt.set(userId, sequence);
  for (const shareId of shareIds) shareAuthors.set(shareId, userId);
  emit();
}

export function noteUserUnblocked(userId: string): void {
  if (!blockedAt.delete(userId)) return;
  sequence += 1;
  emit();
}

export function noteShareHidden(shareId: string): void {
  sequence += 1;
  hiddenAt.set(shareId, sequence);
  emit();
}

/** Kişi, `since` sırasından sonra engellendiyse `true`. */
export function blockedSince(userId: string, since: number): boolean {
  return (blockedAt.get(userId) ?? 0) > since;
}

/** Paylaşım, `since` sırasından sonra şikayetle gizlendiyse `true`. */
export function hiddenSince(shareId: string, since: number): boolean {
  return (hiddenAt.get(shareId) ?? 0) > since;
}

export function resetModerationEvents(): void {
  blockedAt.clear();
  hiddenAt.clear();
  shareAuthors.clear();
  sequence += 1;
  emit();
}

registerUserDataCleaner(resetModerationEvents);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Bu oturumda (açılış sırasından bağımsız) yazar engellendi ya da paylaşım şikayetle gizlendi mi?
 * Sonradan açılan P-02 önbellekte kalmış bir kopyayı göstermez, "Bulunamadı" der (Kugisaki M6b K-1).
 */
export function isShareGone(shareId: string, authorId: string | null | undefined): boolean {
  const author = authorId ?? shareAuthors.get(shareId);
  return hiddenSince(shareId, 0) || (author ? blockedSince(author, 0) : false);
}

/** Paylaşımın bilinen yazarı (kopya önbellekten kalktıysa engel kaydından). */
export function blockedAuthorOf(shareId: string): string | null {
  return shareAuthors.get(shareId) ?? null;
}

/** Olay oldukça yeniden çizim için sürüm. */
export function useModerationSequence(): number {
  return useSyncExternalStore(subscribe, moderationSequence, moderationSequence);
}

/**
 * Ekran açıldıktan sonra gösterdiği kişi engellendiyse ya da paylaşım şikayetle gizlendiyse, ekran
 * odaktayken (üstündeki M-01 kapandıktan sonra) `leave` bir kez çağrılır.
 */
export function useLeaveAfterModeration(
  target: { readonly userId?: string | null; readonly shareId?: string | null },
  leave: () => void,
): void {
  const [openedAt] = useState(moderationSequence);
  const left = useRef(false);
  // Olay olunca yeniden çizilir; `gone` yeni değeriyle hesaplanır.
  useModerationSequence();
  const { userId, shareId } = target;
  const gone =
    (userId ? blockedSince(userId, openedAt) : false) ||
    (shareId ? hiddenSince(shareId, openedAt) : false);
  useFocusEffect(
    useCallback(() => {
      if (gone && !left.current) {
        left.current = true;
        leave();
      }
    }, [gone, leave]),
  );
}
