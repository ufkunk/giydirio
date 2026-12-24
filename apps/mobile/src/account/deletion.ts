// Hesap silme (Y-08; KOMBIN-HESAP-05, sözleşme 5.8 / 6.7) için ekranlar arası durum. Hepsi yalnız
// bellektedir.
// - Silme penceresi (`AccountDeletionHost`): S-02 Güncelle, S-05 Yasal kabul ve S-06 Askı ekranlarındaki
//   "Hesabımı sil" bunu açar (o ekranlar tek ekranlık dallardır, yığına ekran eklenmez). Y-01'den
//   açılan Y-08 ise yığındaki `hesap-sil` ekranıdır; ikisi aynı formu (`AccountDeletionView`) çizer.
//   Kip açılış anında seçilir (oturum varsa 6.7, yoksa 5.8); pencere açıkken oturum düşerse kip
//   değişmez, pencere kapanır (401 / çıkış dinleyicisi).
// - Başarı kutusu: silme sonrası H-01'in üstünde "Hesabın ve verilerin silindi…" (bir kez; H-01'den
//   başka ekrana geçince kalkar).
// - Oturumlu silme denemesi (Kugisaki M6a Ö-1, `deleteAccountInSession`): 6.7 başka isteklerin
//   `401`'iyle kesilmez; sonucu belirsizken (sürüyor, süre doldu, bağlantı koptu) o oturumun aldığı
//   `401` "hesap silindi" sayılır ve bütün yerel veri silinir (yalnız jeton değil). İstek sürerken
//   ve sonucu belirsizken form açıksa yükleme / paylaşım kuyrukları duraklatılır.
import type { QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { ApiError } from '../api/errors.ts';
import { appQueryClient } from '../query/queryClient.ts';
import { getSessionState, onSignedOut, onUnauthorized } from '../session/session.ts';
import { setSuspension } from '../session/suspension.ts';
import { signOutLocally } from '../session/userData.ts';

export type DeletionMode = 'session' | 'identifier';

function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  const get = () => value;
  const set = (next: T) => {
    if (Object.is(value, next)) return;
    value = next;
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return { get, set, subscribe };
}

/** Açık pencerenin kipi; `null` kapalı. */
const dialog = createStore<DeletionMode | null>(null);
const notice = createStore(false);

export function openAccountDeletion(): void {
  dialog.set(getSessionState().status === 'signedIn' ? 'session' : 'identifier');
}

export function closeAccountDeletion(): void {
  dialog.set(null);
}

export function useAccountDeletionMode(): DeletionMode | null {
  return useSyncExternalStore(dialog.subscribe, dialog.get, dialog.get);
}

export function useAccountDeletedNotice(): boolean {
  return useSyncExternalStore(notice.subscribe, notice.get, notice.get);
}

export function clearAccountDeletedNotice(): void {
  notice.set(false);
}

// ---------- Oturumlu silme denemesi (6.7) ----------

interface Attempt {
  id: number;
  /** Denemenin gönderildiği oturum jetonu. */
  token: string;
  /** İstek sürüyor. */
  inFlight: boolean;
  /** Aynı oturumda daha önce sonucu belirsiz bir deneme oldu (sunucu silmiş olabilir). */
  afterUncertain: boolean;
  /** İstek sürerken bu oturum `401` aldı (sunucu oturumları sildi). */
  sawUnauthorized: boolean;
}

let attempt: Attempt | null = null;
let nextAttemptId = 1;
/** Açık silme formu sayısı (sonuç belirsizken kuyrukların duraklı kalması için). */
let openForms = 0;
const pauseListeners = new Set<() => void>();

function notifyPause(change: () => void): void {
  const before = isDeletionPausingQueues();
  change();
  if (before !== isDeletionPausingQueues()) {
    for (const listener of pauseListeners) listener();
  }
}

function setAttempt(next: Attempt | null): void {
  notifyPause(() => {
    attempt = next;
  });
}

/**
 * Yükleme / paylaşım kuyrukları ağa çıkmasın mı? Silme isteği sürerken ve sonucu belirsiz bir
 * deneme varken form açıksa: evet.
 */
export function isDeletionPausingQueues(): boolean {
  return attempt !== null && (attempt.inFlight || openForms > 0);
}

/** Duraklatma değişince kuyruklar sürdürülür (upload/queue.ts, share/queue.ts). */
export function subscribeDeletionPause(listener: () => void): () => void {
  pauseListeners.add(listener);
  return () => pauseListeners.delete(listener);
}

/** Silme formu açıldı; dönen işlev kapanışta çağrılır. */
export function registerDeletionForm(): () => void {
  notifyPause(() => {
    openForms += 1;
  });
  return () =>
    notifyPause(() => {
      openForms = Math.max(0, openForms - 1);
    });
}

export type SessionDeletionResult = { kind: 'deleted' } | { kind: 'error'; error: unknown };

/**
 * 6.7 isteği ve sonucunun yorumu (Kugisaki M6a Ö-1). Karar formun dışında verilir: oturum düşünce
 * form kapanabilir, temizlik yine yapılır.
 * - `204` → silindi.
 * - İstek sürerken bu oturum `401` aldıysa ve yanıt gelmediyse (süre / bağlantı) → silindi sayılır.
 * - 6.7'nin kendisi `401`: aynı oturumda önceki deneme belirsizse silindi sayılır; değilse oturum
 *   zaten düşmüştü (olağan 401, giriş ekranı).
 * - Süre / bağlantı (401 yok): belirsiz; "Tekrar dene" bekler. Bu arada o oturumun aldığı bir 401
 *   (form kapalı olsa da) "silindi" sayılır.
 * - Diğer hatalar (yanlış şifre, 429…): hesap silinmedi.
 */
export async function deleteAccountInSession(
  client: QueryClient,
  request: () => Promise<void>,
): Promise<SessionDeletionResult> {
  const token = getSessionState().token;
  if (token === null) {
    try {
      await request();
    } catch (error) {
      return { kind: 'error', error };
    }
    return { kind: 'error', error: new Error('Oturum yok.') };
  }
  const id = nextAttemptId++;
  const afterUncertain = attempt !== null && attempt.token === token && !attempt.inFlight;
  setAttempt({ id, token, inFlight: true, afterUncertain, sawUnauthorized: false });
  try {
    await request();
  } catch (error) {
    const current = attempt?.id === id ? attempt : null;
    // Başka yoldan bitirildi (ör. çıkış temizliği): hesap durumu bu formu ilgilendirmez.
    if (current === null) return { kind: 'error', error };
    const own401 = error instanceof ApiError && error.status === 401;
    const uncertain = !(error instanceof ApiError);
    if ((own401 && current.afterUncertain) || (uncertain && current.sawUnauthorized)) {
      await finishAccountDeletion(client);
      return { kind: 'deleted' };
    }
    setAttempt(uncertain ? { ...current, inFlight: false } : null);
    // Oturum bu arada düştüyse oturumlu pencere kalmaz.
    if (getSessionState().status !== 'signedIn' && dialog.get() === 'session') dialog.set(null);
    return { kind: 'error', error };
  }
  if (attempt !== null && attempt.id !== id) return { kind: 'deleted' };
  await finishAccountDeletion(client);
  return { kind: 'deleted' };
}

/**
 * Sunucu `204` dedikten (ya da belirsiz denemeden sonra `401` geldikten) sonra: bütün yerel veri
 * (jeton, kalıcı önbellek, medya önbelleği, yükleme ve paylaşım kuyrukları, askı durumu) silinir;
 * kök yerleşim H-01'i açar ve başarı kutusu görünür. Sunucuda oturumlar zaten silindi; çıkış isteği
 * (5.5) gönderilmez.
 */
export async function finishAccountDeletion(client: QueryClient): Promise<void> {
  setAttempt(null);
  notice.set(true);
  dialog.set(null);
  await signOutLocally(client);
  setSuspension(null);
}

onUnauthorized((tokenUsed) => {
  if (attempt !== null && attempt.token === tokenUsed) {
    // İstek sürüyor: karar yanıt gelince (deleteAccountInSession). Sonuç belirsizdi: silindi.
    if (attempt.inFlight) attempt = { ...attempt, sawUnauthorized: true };
    else void finishAccountDeletion(appQueryClient);
    return;
  }
  // Oturum düştü: açık oturumlu silme penceresi kalmaz (giriş ekranı açılır).
  if (dialog.get() === 'session') dialog.set(null);
});

onSignedOut(() => {
  if (dialog.get() === 'session') dialog.set(null);
  if (attempt !== null && !attempt.inFlight) setAttempt(null);
});

/** Yalnız testler için. */
export function resetAccountDeletionForTests(): void {
  dialog.set(null);
  notice.set(false);
  setAttempt(null);
  openForms = 0;
}
