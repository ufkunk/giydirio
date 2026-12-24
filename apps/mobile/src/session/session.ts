// Oturum durumu (mimari 4.1, sözleşme 1.2). Jeton yalnız güvenli depoda ve bellekte durur;
// loglara, hata kaydına ve URL'ye yazılmaz.
//
// Durumlar:
// - `loading`: açılışta güvenli depo okunuyor.
// - `signedOut`: jeton yok (ilk açılış, çıkış sonrası).
// - `expired`: jeton `401` ile düştü (süre doldu, şifre sıfırlandı, askı). Önbellek ve sahibi
//   etiketi SİLİNMEZ; sonraki girişte kimlik karşılaştırılır (mimari 8.5, userData.ts).
// - `signedIn`: jeton var.
import { useSyncExternalStore } from 'react';
import { SECURE_KEYS, deleteSecure, readSecure, writeSecure } from './secureStorage.ts';

export type SessionStatus = 'loading' | 'signedOut' | 'expired' | 'signedIn';

export interface SessionState {
  readonly status: SessionStatus;
  readonly token: string | null;
}

type Listener = () => void;
/** `401` dinleyicisine düşen jeton verilir (hesap silme denemesi o oturuma mı ait, deletion.ts). */
type UnauthorizedListener = (tokenUsed: string) => void;

let state: SessionState = { status: 'loading', token: null };
const listeners = new Set<Listener>();
const unauthorizedListeners = new Set<UnauthorizedListener>();
const signedOutListeners = new Set<() => void>();

function setState(next: SessionState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function getSessionState(): SessionState {
  return state;
}

export function getSessionToken(): string | null {
  return state.token;
}

export function subscribeSession(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `401` anında çalışacak temizlik (süren isteklerin iptali, sorgu iptali). */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

/**
 * Çıkış ve hesap silme anında çalışacak temizlik (M1 küçüğü): süren oturumlu istekler
 * (sorgu ve mutation) iptal edilir; yalnız çıkış isteğinin kendisi sürer (api/client.ts).
 */
export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener);
  return () => signedOutListeners.delete(listener);
}

export function useSession(): SessionState {
  return useSyncExternalStore(subscribeSession, getSessionState, getSessionState);
}

/** Açılışta bir kez: güvenli depodaki jetonu okur. */
export async function loadSession(): Promise<SessionState> {
  const token = await readSecure(SECURE_KEYS.sessionToken);
  setState(token ? { status: 'signedIn', token } : { status: 'signedOut', token: null });
  return state;
}

/**
 * Giriş/doğrulama başarılı: jeton güvenli depoya yazılır. Yazım başarısız olursa (anahtar zinciri
 * hatası) oturum YALNIZ BELLEKTE açılır ve uygulama kapanınca biter; jeton hiçbir durumda başka bir
 * depoya yazılmaz. Böylece tek kullanımlık doğrulama kodu boşa gitmez (M2a K4). `persisted` sonucu
 * yalnız bilgi içindir.
 */
export async function storeSessionToken(token: string): Promise<{ persisted: boolean }> {
  let persisted = true;
  try {
    await writeSecure(SECURE_KEYS.sessionToken, token);
  } catch {
    persisted = false;
  }
  setState({ status: 'signedIn', token });
  return { persisted };
}

/**
 * Oturumlu bir istek `401` aldı (sözleşme 1.2 "İstemcinin 401 davranışı"). `tokenUsed` isteğin
 * gönderildiği jetondur; jeton bu arada değiştiyse (yeni giriş) eski isteğin `401`'i yok sayılır.
 * İlk `401`'de jeton silinir ve dinleyiciler (istek/sorgu iptali) çalışır; sonrakiler etkisizdir.
 */
export function handleUnauthorized(tokenUsed: string | null): void {
  if (tokenUsed === null || state.token !== tokenUsed) return;
  setState({ status: 'expired', token: null });
  void deleteSecure(SECURE_KEYS.sessionToken);
  for (const listener of unauthorizedListeners) listener(tokenUsed);
}

/** Çıkış ve hesap silme: jeton silinir (önbellek temizliği userData.ts'te). */
export async function clearSessionToken(): Promise<void> {
  setState({ status: 'signedOut', token: null });
  for (const listener of signedOutListeners) listener();
  await deleteSecure(SECURE_KEYS.sessionToken);
}

/** Yalnız testler için. Modül düzeyindeki `401` dinleyicileri (api/client.ts) korunur. */
export function resetSessionForTests(
  next: SessionState = { status: 'loading', token: null },
): void {
  state = next;
  listeners.clear();
}
