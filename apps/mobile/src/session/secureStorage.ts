// Güvenli depo (Keychain / Android Keystore; `expo-secure-store`). Oturum jetonu, önbellek sahibi
// etiketi ve kurulum kimliği YALNIZ burada tutulur; AsyncStorage'a yazılmaz (sözleşme 1.2, 1.3).
// Okuma hatası (bozuk anahtar zinciri vb.) değer yokmuş gibi işlenir.
import * as SecureStore from 'expo-secure-store';

export const SECURE_KEYS = {
  sessionToken: 'kombin.session.token',
  /** Cihazdaki kalıcı önbelleğin sahibi (`Me.id`; mimari 8.5). */
  cacheOwner: 'kombin.cache.owner',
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

export async function readSecure(key: SecureKey): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key, OPTIONS);
  } catch {
    return null;
  }
}

export async function writeSecure(key: SecureKey, value: string): Promise<void> {
  await SecureStore.setItemAsync(key, value, OPTIONS);
}

export async function deleteSecure(key: SecureKey): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key, OPTIONS);
  } catch {
    // Silinemeyen değer bir sonraki okumada yine "yok" sayılmaz; yine de akışı durdurmayız.
  }
}
