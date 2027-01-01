// Cihazdaki kullanıcı verisinin kullanıcıya bağlılığı (mimari 8.5 "Kullanıcıya bağlılık",
// akis.md bölüm 2). Kalıcı sorgu önbelleği, medya disk önbelleği ve kuyruklar sahibinin kimliğiyle
// (`Me.id`) etiketlenir; etiket güvenli depodadır.
//
// - `401` (S-300): jeton, sorgu ve görsel önbelleği hemen silinir. Yalnız gönderilmemiş yükleme ve
//   paylaşım kuyrukları (dosyalarıyla), sahibinin etiketi ve oturumun düştüğü an kalır.
// - Sonraki giriş (5.2/5.4 yanıtındaki `me.id`): aynı kullanıcıysa kuyruklar sürer. Farklı
//   kullanıcıysa, etiket yok/okunamıyorsa ya da 7 gün dolduysa kuyruklar, yeni kullanıcının verisi
//   yüklenmeden ÖNCE silinir. Giriş yapılmazsa süre açılışta ve uygulama öne gelince denetlenir;
//   etiket o denetimde okunamazsa (güvenli depo hatası) kuyruklara ve düşme kaydına dokunulmaz.
// - Çıkış ve hesap silme: her şey hemen silinir.
// - Yarıda kalan silme sonraki açılışta tamamlanır (sessionEnd.ts, `openStoredSession`).
// Görsel önbelleği, kuyruklar ve ekran durumları kendi temizleyicilerini `registerUserDataCleaner`
// ile ekler.
import { matchQuery, type QueryClient } from '@tanstack/react-query';
import type { Me } from '@kombin/contract';
import { clearAuthMemory } from '../auth/authMemory.ts';
import { clearPendingVerification } from '../auth/pendingVerification.ts';
import { appQueryClient, queryPersister } from '../query/queryClient.ts';
import { finishInstall } from './installMarker.ts';
import {
  SECURE_KEYS,
  deleteSecure,
  readSecure,
  readSecureResult,
  writeSecure,
  type SecureRead,
} from './secureStorage.ts';
import {
  endSession,
  getSessionState,
  getSessionToken,
  loadSession,
  markSignedOut,
  onUnauthorized,
  storeSessionToken,
} from './session.ts';
import {
  clearSessionEnd,
  mustWipe,
  readSessionEnd,
  runSessionTask,
  writeSessionEnd,
} from './sessionEnd.ts';

export const ME_QUERY_KEY = ['me'] as const;

type Cleaner = () => Promise<void> | void;
/** `owner`: girişte kuyrukların sahibi (giren kişi); diğer durumlarda `null`. */
type KeepUnsentCleaner = (owner: string | null) => Promise<void> | void;
interface CleanerEntry {
  readonly all: Cleaner;
  readonly keepUnsent: KeepUnsentCleaner;
}
const cleaners = new Set<CleanerEntry>();

/**
 * `keepUnsent`: gönderilmemiş işler kalırken (`401`, aynı kullanıcının yeniden girişi) `cleaner`
 * yerine çalışır; yalnız kuyruklar verir.
 */
export function registerUserDataCleaner(
  cleaner: Cleaner,
  keepUnsent: KeepUnsentCleaner = cleaner,
): () => void {
  const entry = { all: cleaner, keepUnsent };
  cleaners.add(entry);
  return () => cleaners.delete(entry);
}

export function readCacheOwner(): Promise<string | null> {
  return readSecure(SECURE_KEYS.cacheOwner);
}

async function attempt(step: () => Promise<unknown> | unknown): Promise<void> {
  try {
    await step();
  } catch {
    // Bir adımın hatası sonraki temizlik adımlarını durdurmaz (Kugisaki M1 bulgu 12).
  }
}

/**
 * Bellek + kalıcı sorgu önbelleği ve kayıtlı temizleyiciler. Önce kalıcı yazma sahipsiz yapılır:
 * temizlik sırasında ve sonrasında eski kullanıcının verisi diske yazılamaz; sıraya girmiş gecikmeli
 * yazma `removeClient` ile düşürülür. Yoldaki yanıtları api/client.ts düşürür.
 */
async function clearData(
  queryClient: QueryClient,
  scope: keyof CleanerEntry,
  owner: string | null = null,
): Promise<void> {
  queryPersister.setOwner(null);
  await attempt(() => queryClient.getMutationCache().clear());
  await attempt(() => queryClient.cancelQueries());
  await attempt(() => queryClient.clear());
  await attempt(() => queryPersister.removeClient());
  for (const cleaner of cleaners) await attempt(() => cleaner[scope](owner));
}

/** Bütün kullanıcı verisini siler: jeton, önbellekler, kuyruklar, etiket. */
export async function clearUserData(queryClient: QueryClient): Promise<void> {
  await writeSessionEnd({ kind: 'wipe' });
  const tokenDeleted = await deleteSecure(SECURE_KEYS.sessionToken);
  await deleteSecure(SECURE_KEYS.deletionAttempt);
  await clearData(queryClient, 'all');
  const ownerDeleted = await deleteSecure(SECURE_KEYS.cacheOwner);
  // Biri silinemediyse kayıt kalır, sonraki açılış yeniden dener.
  if (tokenDeleted && ownerDeleted) await deleteSecure(SECURE_KEYS.sessionEnd);
}

// Oturum düştü (yalnız geçerli oturumun `401`'i; session.handleUnauthorized).
onUnauthorized(() => {
  queryPersister.setOwner(null);
  void appQueryClient.cancelQueries();
  void runSessionTask(() => clearData(appQueryClient, 'keepUnsent'));
});

/** Bekleyen kuyrukların sahibi. `null`: yok; `undefined`: etiket okunamadı, bilinmiyor. */
export type QueueOwner = string | null | undefined;

/**
 * Oturum açıkken, kalıcı önbellek geri yüklenmeden önce: güvenli depodaki sahip persister'a verilir.
 * Geri yüklemede kayıttaki sahip bununla karşılaştırılır; etiket yoksa, okunamazsa veya uyuşmazsa
 * kayıt silinir.
 */
export async function initCacheOwner(): Promise<QueueOwner> {
  const read = await readSecureResult(SECURE_KEYS.cacheOwner);
  const owner = read.ok ? read.value : null;
  queryPersister.setOwner(owner);
  if (owner === null) await attempt(() => queryPersister.removeClient());
  return read.ok ? owner : undefined;
}

const ownerListeners = new Set<() => void>();

/** Açılışta bilinmeyen sahip oturum sürerken öğrenildi: okunmamış kuyruklar yüklenir. */
export function onCacheOwnerRestored(listener: () => void): () => void {
  ownerListeners.add(listener);
  return () => ownerListeners.delete(listener);
}

/**
 * Oturum açık ama açılışta etiket okunamadı (ya da yoktu): sahipsiz kuyruk yeni seçim kabul etmez.
 * `id`: `GET /me` yanıtındaki kimlik, etiket yeniden yazılır; `null`: etiket yeniden okunur.
 */
async function restoreCacheOwner(id: string | null): Promise<void> {
  const token = getSessionToken();
  const missing = () =>
    token !== null && getSessionToken() === token && queryPersister.getOwner() === null;
  if (!missing()) return;
  await runSessionTask(async () => {
    if (!missing()) return;
    if (id !== null) await attempt(() => writeSecure(SECURE_KEYS.cacheOwner, id));
    const owner = id ?? (await readSecure(SECURE_KEYS.cacheOwner));
    if (owner === null || !missing()) return;
    queryPersister.setOwner(owner);
    for (const listener of ownerListeners) listener();
  });
}

appQueryClient.getQueryCache().subscribe((event) => {
  if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return;
  if (!matchQuery({ queryKey: ME_QUERY_KEY, exact: true }, event.query)) return;
  const me = event.query.state.data as Me | undefined;
  if (me) void restoreCacheOwner(me.id);
});

/**
 * Düşme kaydı varken: sonucu belirsiz hesap silme denemesi bu oturuma mı ait? Kayıt yalnız süren
 * oturumun jetonuyla yazılır, girişte ve çıkışta silinir; jeton çoktan silinmişse deneme onundur.
 */
async function endedByDeletion(): Promise<boolean> {
  const deletion = await readSecureResult(SECURE_KEYS.deletionAttempt);
  if (!deletion.ok || deletion.value === null) return false;
  const token = await readSecureResult(SECURE_KEYS.sessionToken);
  return !token.ok || token.value === null || token.value === deletion.value;
}

/**
 * Bitmiş oturumun kalanları: süresi dolmuş ya da yarıda kalmış silme tamamlanır. Etiket okunamazsa
 * yokluk sayılmaz: hiçbir şeye dokunulmaz, düşme anı korunur, sonraki denetimde yeniden bakılır.
 */
async function settleEndedSession(queryClient: QueryClient): Promise<QueueOwner> {
  const end = await readSessionEnd();
  const now = Date.now();
  if (end.value && mustWipe(end.value, now)) {
    await clearUserData(queryClient);
    return null;
  }
  const read = await readSecureResult(SECURE_KEYS.cacheOwner);
  if (!read.ok) return undefined;
  const owner = read.value;
  if (owner === null) {
    if (end.value) await deleteSecure(SECURE_KEYS.sessionEnd);
    return null;
  }
  // Kayıt yoksa (jeton hiç yazılamamıştı ya da kayıt yazılamadı) süre şimdi başlar.
  if (end.ok) {
    const previous = end.value?.kind === 'expired' ? end.value : { at: now, seenAt: now };
    await writeSessionEnd({
      kind: 'expired',
      at: previous.at,
      seenAt: Math.max(previous.seenAt, now),
    });
  }
  return owner;
}

/**
 * Açılışta bir kez: saklanan oturumu açar ya da biten oturumun silinmesini tamamlar. Dönen değer
 * kuyrukların sahibidir (`uploadQueue.load`, `shareQueue.load`).
 */
export function openStoredSession(queryClient: QueryClient): Promise<QueueOwner> {
  return runSessionTask(async () => {
    const end = await readSessionEnd();
    if (end.value) {
      // Silme yarıda kalmış olabilir: jeton dursa da oturum bitmiştir.
      markSignedOut();
      if (end.value.kind === 'expired' && (await endedByDeletion())) {
        // Belirsiz silme denemesinden sonra gelen `401`: hesap silindi sayılır (sözleşme 1.2).
        await clearSignedOut(queryClient);
        return null;
      }
      await deleteSecure(SECURE_KEYS.sessionToken);
    } else {
      const { readable } = await loadSession();
      if (!readable || getSessionState().status === 'signedIn') return initCacheOwner();
    }
    // Oturum bitti: ona bağlı silme denemesi de biter (jeton kopyası kalmasın).
    await deleteSecure(SECURE_KEYS.deletionAttempt);
    const owner = await settleEndedSession(queryClient);
    // Kuyruklar henüz yüklenmedi; etiketi olmayan kuyruğu `load(null)` siler.
    await clearData(queryClient, 'keepUnsent');
    return owner;
  });
}

/**
 * Uygulama öne geldi: giriş yapılmadıysa bekleyen kuyrukların 7 günlük süresi denetlenir; oturum
 * açıksa bilinmeyen sahip etiketi yeniden okunur.
 */
export function checkUnsentDeadline(queryClient: QueryClient): Promise<void> {
  if (getSessionState().status === 'signedIn') return restoreCacheOwner(null);
  return runSessionTask(async () => {
    const { status } = getSessionState();
    if (status === 'signedIn' || status === 'loading') return;
    // Açılışta okunamayan jeton hâlâ geçerli olabilir: bitmiş sayılmaz.
    const end = await readSessionEnd();
    const token = await readSecureResult(SECURE_KEYS.sessionToken);
    if (!end.value && (!token.ok || token.value !== null)) return;
    await settleEndedSession(queryClient);
  });
}

/**
 * Giriş veya e-posta doğrulaması başarılı (5.2, 5.4). Sıra önemlidir: önce eski veri silinir, sonra
 * etiket ve yeni `Me`, en son jeton yazılır. Sürmekte olan `401` temizliği beklenir.
 */
export function completeSignIn(
  queryClient: QueryClient,
  session: { token: string; me: Me },
): Promise<{ unsentCleared: boolean }> {
  return runSessionTask(async () => {
    const owner = await readCacheOwner();
    const end = await readSessionEnd();
    const unsentCleared = owner !== session.me.id || (end.value !== null && mustWipe(end.value));
    if (unsentCleared) await clearUserData(queryClient);
    else await clearData(queryClient, 'keepUnsent', owner);
    await deleteSecure(SECURE_KEYS.deletionAttempt);
    // Etiket yazılamazsa (anahtar zinciri hatası) oturum yine açılır; sonraki açılışta etiket yok
    // sayılır ve kalıcı önbellek atılır (initCacheOwner). Doğrulama kodu boşa gitmez (M2a K4).
    await attempt(() => writeSecure(SECURE_KEYS.cacheOwner, session.me.id));
    queryPersister.setOwner(session.me.id);
    // Jetondan önce: kayıt jetonla birlikte kalırsa sonraki açılış yeni oturumu bitmiş sayar.
    const endCleared = await clearSessionEnd();
    // `me` oturumdan önce yazılır: yönlendirme (S-05 / sekmeler) ilk çizimde doğru dalı seçer.
    queryClient.setQueryData(ME_QUERY_KEY, session.me);
    await storeSessionToken(session.token);
    if (!endCleared) await clearSessionEnd();
    await finishInstall();
    return { unsentCleared };
  });
}

function closeSession(queryClient: QueryClient): void {
  endSession();
  queryPersister.setOwner(null);
  queryClient.getMutationCache().clear();
  clearAuthMemory();
}

async function clearSignedOut(queryClient: QueryClient): Promise<void> {
  await attempt(() => clearPendingVerification());
  await clearUserData(queryClient);
}

/**
 * Çıkışın (Y-07) yerel temizliği. Sunucu çağrısı çağıranın işidir.
 * Oturum kapanırken süren oturumlu istekler (mutation'lar dahil) iptal edilir (session.onSignedOut
 * → api/client.ts); mutation önbelleği de boşaltılır: eski oturumun mutation'ı yeni oturumda
 * sürdürülmez (M1 küçüğü). Bekleyen doğrulama ve bellekteki hesap akışı da silinir (sözleşme 5.2).
 */
export async function signOutLocally(queryClient: QueryClient): Promise<void> {
  closeSession(queryClient);
  await runSessionTask(() => clearSignedOut(queryClient));
}

/**
 * S-06 "Çıkış", oturum yokken: yalnız hesap akışının bıraktıkları (bellek, bekleyen doğrulama)
 * silinir. Kuyruklar, sahip etiketi ve düşme kaydı daha önce düşen, başka birinin olabilecek
 * oturuma aittir; 7 günlük kuralları sürer.
 */
export async function leaveWithoutSession(): Promise<void> {
  clearAuthMemory();
  await runSessionTask(() => attempt(() => clearPendingVerification()));
}

/** Kuyrukların şu anki sahibi; hesap silme isteği yola çıkarken alınır (`endDeletedSession`). */
export function readQueueOwner(): Promise<SecureRead> {
  return runSessionTask(() => readSecureResult(SECURE_KEYS.cacheOwner));
}

/**
 * Hesap silme sonrası yerel temizlik. `token`: silme isteğinin oturumu (oturumsuz silmede `null`);
 * `ownerAtStart`: istek yola çıkarken kuyrukların sahibi. Yanıt geç gelip arada başka bir giriş
 * yapıldıysa, o oturum düşmüş ve geriye yalnız kuyruğu kalmış olsa da, hiçbir şeye dokunulmaz,
 * `false` döner. Denetim oturum sırasının içindedir: sürmekte olan giriş önce biter.
 */
export function endDeletedSession(
  queryClient: QueryClient,
  token: string | null,
  ownerAtStart: Promise<SecureRead>,
): Promise<boolean> {
  return runSessionTask(async () => {
    const current = getSessionToken();
    if (current !== null && current !== token) return false;
    if (current === null) {
      const before = await ownerAtStart;
      const now = await readSecureResult(SECURE_KEYS.cacheOwner);
      if (before.ok && now.ok && now.value !== null && now.value !== before.value) return false;
    }
    closeSession(queryClient);
    await clearSignedOut(queryClient);
    return true;
  });
}
