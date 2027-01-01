// Güvenli depo (Keychain / Android Keystore; `expo-secure-store`). Oturum jetonu, önbellek sahibi
// etiketi ve kurulum kimliği YALNIZ burada tutulur; AsyncStorage'a yazılmaz (sözleşme 1.2, 1.3).
// Okuma hatası (bozuk anahtar zinciri vb.) değer yokmuş gibi işlenir.
import * as SecureStore from 'expo-secure-store';

export const SECURE_KEYS = {
  sessionToken: 'kombin.session.token',
  /** Cihazdaki kalıcı önbelleğin sahibi (`Me.id`; mimari 8.5). */
  cacheOwner: 'kombin.cache.owner',
  /** Biten oturumun silme ve bekleme kaydı (sessionEnd.ts). */
  sessionEnd: 'kombin.session.end',
  /** Sonucu gelmemiş hesap silme denemesinin oturum jetonu (account/deletion.ts). */
  deletionAttempt: 'kombin.deletion.attempt',
  installId: 'kombin.install.id',
  /**
   * Bekleyen e-posta doğrulaması (sözleşme 5.2 "İstemcide bekleyen doğrulama"): e-posta, challenge
   * kimliği, yeniden gönderme zamanı. ŞİFRE BURAYA YAZILMAZ (H-03 Ö-2; authMemory.ts).
   */
  pendingVerification: 'kombin.pending.verification',
} as const;

export type SecureKey = (typeof SECURE_KEYS)[keyof typeof SECURE_KEYS];

const OPTIONS: SecureStore.SecureStoreOptions = {
  // Yalnız bu cihaz; yedekten başka cihaza taşınmaz. İlk kilit açılışından sonra okunabilir.
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

/** Önceki kurulumdan kalıp silinemeyen kayıtlar (`wipeSecure`): değerleri okunmaz, yok sayılır. */
const leftovers = new Set<SecureKey>();

/** Okuma hatasını "kayıt yok"tan ayırır. */
export type SecureRead =
  { readonly ok: true; readonly value: string | null } | { readonly ok: false };

export async function readSecureResult(key: SecureKey): Promise<SecureRead> {
  if (leftovers.has(key)) return { ok: true, value: null };
  try {
    return { ok: true, value: await SecureStore.getItemAsync(key, OPTIONS) };
  } catch {
    return { ok: false };
  }
}

export async function readSecure(key: SecureKey): Promise<string | null> {
  const result = await readSecureResult(key);
  return result.ok ? result.value : null;
}

export async function writeSecure(key: SecureKey, value: string): Promise<void> {
  await SecureStore.setItemAsync(key, value, OPTIONS);
  leftovers.delete(key);
}

/** Silinemezse akışı durdurmaz, `false` döner. */
export async function deleteSecure(key: SecureKey): Promise<boolean> {
  try {
    await SecureStore.deleteItemAsync(key, OPTIONS);
    leftovers.delete(key);
    return true;
  } catch {
    return false;
  }
}

/** Yeni kurulum (installMarker.ts): bütün kayıtlar okunmadan silinir. */
export async function wipeSecure(): Promise<void> {
  for (const key of Object.values(SECURE_KEYS)) leftovers.add(key);
  await retrySecureWipe();
}

/** Silinemeyenleri yeniden dener; hepsi gittiyse `true`. */
export async function retrySecureWipe(): Promise<boolean> {
  for (const key of [...leftovers]) await deleteSecure(key);
  return leftovers.size === 0;
}
