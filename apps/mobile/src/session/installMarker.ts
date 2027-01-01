// iPhone'da silip yeniden kurunca yeniden giriş (S-301). Anahtar zinciri kayıtları uygulama
// kaldırılınca kalabilir; belgeler klasörü ise uygulamayla birlikte silinir. Oradaki işaret yoksa bu
// yeni bir kurulumdur: güvenli depo hiç okunmadan önce boşaltılır, sonra işaret yazılır.
//
// - İşaretin OKUNAMAMASI yokluk sayılmaz, kişi oturumundan atılmaz. Bu yüzden `File.exists` değil
//   klasör listesi kullanılır: iOS'ta `exists` hata olunca da `false` döner, `list()` hata fırlatır.
// - Android'de gerekmez: güvenli depo uygulamanın kendi alanındadır, kaldırınca silinir.
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { retrySecureWipe, wipeSecure } from './secureStorage.ts';

export const INSTALL_MARKER_NAME = 'kombin-install';

/** Yeni kurulum temizliği bu çalıştırmada başladı ama tamamlanmadı. */
let unfinished = false;

/** Klasör okunamazsa hata fırlatır. */
function hasMarker(): boolean {
  return new Directory(Paths.document)
    .list()
    .some((entry) => entry.uri.replace(/\/+$/, '').split('/').pop() === INSTALL_MARKER_NAME);
}

/** Açılışta, güvenli depodan hiçbir şey okunmadan ÖNCE çağrılır. Hata fırlatmaz. */
export async function prepareInstall(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  try {
    if (hasMarker()) return;
  } catch {
    return;
  }
  unfinished = true;
  await wipeSecure();
  await finishInstall();
}

/**
 * Silinemeyen kayıt ya da yazılamayan işaret varsa yeniden dener. Girişten sonra da çağrılır; yoksa
 * sonraki açılış yeni girilen oturumu "önceki kurulumdan kalmış" sanıp silerdi.
 */
export async function finishInstall(): Promise<void> {
  if (!unfinished) return;
  if (!(await retrySecureWipe())) return;
  try {
    new File(Paths.document, INSTALL_MARKER_NAME).create({ overwrite: true });
    // iOS'ta dosya oluşturulamazsa `create` hata vermez.
    if (hasMarker()) unfinished = false;
  } catch {
    // Sonraki girişte ya da açılışta yeniden denenir.
  }
}

/** Yalnız testler için. */
export function resetInstallMarkerForTests(): void {
  unfinished = false;
}
