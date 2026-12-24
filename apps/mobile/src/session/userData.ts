// Cihazdaki kullanıcı verisinin kullanıcıya bağlılığı (mimari 8.5 "Kullanıcıya bağlılık",
// akis.md bölüm 2). Kalıcı sorgu önbelleği, medya disk önbelleği ve yükleme kuyruğu sahibinin
// kimliğiyle (`Me.id`) etiketlenir; etiket güvenli depodadır.
//
// - `401`: önbellek ve etiket SİLİNMEZ (session.handleUnauthorized yalnız jetonu siler).
// - Sonraki giriş (5.2/5.4 yanıtındaki `me.id`): farklı kullanıcıysa ya da etiket yok/okunamıyorsa
//   önceki veri, yeni kullanıcının verisi yüklenmeden ve kuyruk sürdürülmeden ÖNCE silinir; aynı
//   kullanıcıysa korunur.
// - Çıkış ve hesap silme: her durumda silinir.
// Medya önbelleği (M3/M4) ve yükleme kuyruğu (M3) kendi temizleyicilerini
// `registerUserDataCleaner` ile ekler.
import type { QueryClient } from '@tanstack/react-query';
import type { Me } from '@kombin/contract';
import { clearAuthMemory } from '../auth/authMemory.ts';
import { clearPendingVerification } from '../auth/pendingVerification.ts';
import { queryPersister } from '../query/queryClient.ts';
import { SECURE_KEYS, deleteSecure, readSecure, writeSecure } from './secureStorage.ts';
import { clearSessionToken, storeSessionToken } from './session.ts';

export const ME_QUERY_KEY = ['me'] as const;

type Cleaner = () => Promise<void> | void;
const cleaners = new Set<Cleaner>();

export function registerUserDataCleaner(cleaner: Cleaner): () => void {
  cleaners.add(cleaner);
  return () => cleaners.delete(cleaner);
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
 * Bütün kullanıcı verisini siler: bellek + kalıcı sorgu önbelleği, kayıtlı temizleyiciler, etiket.
 * Önce kalıcı yazma sahipsiz yapılır: temizlik sırasında ve sonrasında eski kullanıcının verisi
 * diske yazılamaz; sıraya girmiş gecikmeli yazma `removeClient` ile düşürülür.
 */
export async function clearUserData(queryClient: QueryClient): Promise<void> {
  queryPersister.setOwner(null);
  await attempt(() => queryClient.cancelQueries());
  await attempt(() => queryClient.clear());
  await attempt(() => queryPersister.removeClient());
  for (const cleaner of cleaners) await attempt(cleaner);
  await attempt(() => deleteSecure(SECURE_KEYS.cacheOwner));
}

/**
 * Açılışta, kalıcı önbellek geri yüklenmeden önce: güvenli depodaki sahip persister'a verilir.
 * Geri yüklemede kayıttaki sahip bununla karşılaştırılır; etiket yoksa veya uyuşmazsa kayıt silinir.
 */
export async function initCacheOwner(): Promise<string | null> {
  const owner = await readCacheOwner();
  queryPersister.setOwner(owner);
  if (owner === null) await attempt(() => queryPersister.removeClient());
  return owner;
}

/**
 * Giriş veya e-posta doğrulaması başarılı (5.2, 5.4). Sıra önemlidir: önce kimlik karşılaştırılır
 * ve gerekirse eski veri silinir, sonra etiket, jeton ve yeni `Me` yazılır.
 */
export async function completeSignIn(
  queryClient: QueryClient,
  session: { token: string; me: Me },
): Promise<{ previousDataCleared: boolean }> {
  const owner = await readCacheOwner();
  const previousDataCleared = owner !== session.me.id;
  if (previousDataCleared) await clearUserData(queryClient);
  // Etiket yazılamazsa (anahtar zinciri hatası) oturum yine açılır; sonraki açılışta etiket yok
  // sayılır ve kalıcı önbellek atılır (initCacheOwner). Doğrulama kodu boşa gitmez (M2a K4).
  await attempt(() => writeSecure(SECURE_KEYS.cacheOwner, session.me.id));
  queryPersister.setOwner(session.me.id);
  // `me` oturumdan önce yazılır: yönlendirme (S-05 / sekmeler) ilk çizimde doğru dalı seçer.
  queryClient.setQueryData(ME_QUERY_KEY, session.me);
  await storeSessionToken(session.token);
  return { previousDataCleared };
}

/**
 * Çıkış (Y-07) ve hesap silme sonrası yerel temizlik. Sunucu çağrısı çağıranın işidir.
 * Jeton silinirken süren oturumlu istekler (mutation'lar dahil) iptal edilir (session.onSignedOut
 * → api/client.ts); mutation önbelleği de boşaltılır: eski oturumun mutation'ı yeni oturumda
 * sürdürülmez (M1 küçüğü). Bekleyen doğrulama ve bellekteki hesap akışı da silinir (sözleşme 5.2).
 */
export async function signOutLocally(queryClient: QueryClient): Promise<void> {
  await attempt(() => clearSessionToken());
  await attempt(() => queryClient.getMutationCache().clear());
  clearAuthMemory();
  await attempt(() => clearPendingVerification());
  await clearUserData(queryClient);
}
