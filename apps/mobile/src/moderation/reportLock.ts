// Moderasyon sınır kilitleri (sözleşme 1.9; 15.1 `429 REPORT_LIMIT`, 15.2 / 15.3 `429`):
// `Retry-After` dolana kadar ilgili düğme pasif kalır; ekran ya da pencere kapanıp yeniden açılsa da
// kilit sürer. Yalnız bellekte durur (diske yazılmaz), oturum kullanıcısına bağlıdır ve çıkışta /
// başka kullanıcı girişinde silinir (userData temizleyicisi). `searchLock` ile aynı desen.
// Kilit kurulamazsa (oturum kullanıcısı bilinmiyor ya da `Retry-After: 0`) `set` `false` döner;
// ekran o zaman API metnini düz hata kutusu olarak gösterir (Kugisaki M6b K-2).
import { useCallback, useSyncExternalStore } from 'react';
import type { ApiError } from '../api/errors.ts';
import { retryAfterOf } from '../auth/submitErrors.ts';
import { registerUserDataCleaner } from '../session/userData.ts';

export interface UserLock {
  readonly userId: string;
  readonly error: ApiError;
  /** Kilidin bittiği an (ms). */
  readonly until: number;
}

interface LockStore {
  get(): UserLock | null;
  set(lock: UserLock | null): void;
  subscribe(listener: () => void): () => void;
}

function createLockStore(): LockStore {
  let current: UserLock | null = null;
  const listeners = new Set<() => void>();
  const store: LockStore = {
    get: () => current,
    set: (lock) => {
      current = lock;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  registerUserDataCleaner(() => store.set(null));
  return store;
}

const reportStore = createLockStore();
const blockStore = createLockStore();
const unblockStore = createLockStore();

export function setReportLock(lock: UserLock | null): void {
  reportStore.set(lock);
}

/** Yalnız testler için. */
export function getReportLockForTests(): UserLock | null {
  return reportStore.get();
}

/** Yalnız testler için: tüm moderasyon kilitleri. */
export function resetModerationLocksForTests(): void {
  reportStore.set(null);
  blockStore.set(null);
  unblockStore.set(null);
}

function useUserLock(store: LockStore, userId: string | null) {
  const lock = useSyncExternalStore(store.subscribe, store.get, store.get);
  const set = useCallback(
    (error: ApiError): boolean => {
      const seconds = retryAfterOf(error);
      if (userId === null || !(seconds > 0)) return false;
      store.set({ userId, error, until: Date.now() + seconds * 1000 });
      return true;
    },
    [store, userId],
  );
  return { lock: lock && userId !== null && lock.userId === userId ? lock : null, set };
}

/** M-01 şikayet kilidi (oturum kullanıcısınınki; başka kullanıcınınki yok sayılır). */
export function useReportLock(userId: string | null) {
  return useUserLock(reportStore, userId);
}

/** M-02 engelleme kilidi. */
export function useBlockLock(userId: string | null) {
  return useUserLock(blockStore, userId);
}

/** Y-05 engel kaldırma kilidi. */
export function useUnblockLock(userId: string | null) {
  return useUserLock(unblockStore, userId);
}
