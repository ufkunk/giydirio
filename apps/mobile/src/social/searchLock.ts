// P-21 arama 429 kilidi (sözleşme 7.1): `Retry-After` dolana kadar yeni arama gönderilmez.
// Ekran kapanıp yeniden açılsa da kilit sürer. Yalnız bellekte durur (diske yazılmaz), oturum
// kullanıcısına bağlıdır ve çıkışta / başka kullanıcı girişinde silinir (userData temizleyicisi).
import { useCallback, useSyncExternalStore } from 'react';
import type { ApiError } from '../api/errors.ts';
import { registerUserDataCleaner } from '../session/userData.ts';

export interface SearchLock {
  readonly userId: string;
  readonly error: ApiError;
  /** Hatanın alındığı an (`Retry-After` buna göre sayılır). */
  readonly at: number;
}

let current: SearchLock | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function setSearchLock(lock: SearchLock | null): void {
  current = lock;
  emit();
}

registerUserDataCleaner(() => setSearchLock(null));

/** Yalnız testler için. */
export function getSearchLockForTests(): SearchLock | null {
  return current;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot() {
  return current;
}

/** Oturum kullanıcısının kilidi (başka kullanıcınınki yok sayılır). */
export function useSearchLock(userId: string | null) {
  const lock = useSyncExternalStore(subscribe, snapshot, snapshot);
  const set = useCallback(
    (error: ApiError, at: number) => {
      if (userId !== null) setSearchLock({ userId, error, at });
    },
    [userId],
  );
  return { lock: lock && userId !== null && lock.userId === userId ? lock : null, set };
}
