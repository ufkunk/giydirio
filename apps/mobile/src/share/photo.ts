// P-11 fotoğrafı: kamera veya galeriden tek fotoğraf (sözleşme 12.3 `photo`; requirements
// KOMBIN-PAYLASIM-01).
// - Kamera izni yalnız "Fotoğraf çek"e dokununca istenir (app.json'daki Türkçe açıklamayla);
//   reddedilirse `denied` döner, ekran ayarlara yönlendiren görünümü gösterir (çökmez).
// - Galeri: sistem seçicisi (iOS 14+ / Android 13+ izin istemez); eski Android'de izin reddi `denied`.
// - Orijinalin 25 MB ve tür denetimi; en uzun kenar 2048 px JPEG kopya (EXIF/GPS yazılmaz) uygulamanın
//   paylaşım klasörüne. Seçicinin önbellek kopyası (EXIF/GPS'li orijinal) hemen silinir.
import { META_LIMITS } from '@kombin/contract';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import {
  deletePickerCopy,
  isAcceptedType,
  isPermissionError,
  shrinkToUploadFile,
  type PickedAsset,
} from '../upload/prepare.ts';

export const SHARE_DIR_NAME = 'kombin-shares';

/** Paylaşım kopyalarının klasörü: yükleme kuyruğuyla aynı kural (iOS önbellek, Android belgeler). */
export function shareDirectoryFor(os: string): Directory {
  return new Directory(os === 'ios' ? Paths.cache : Paths.document, SHARE_DIR_NAME);
}

export function shareDirectory(): Directory {
  return shareDirectoryFor(Platform.OS);
}

export type PhotoPick =
  | { readonly status: 'picked'; readonly asset: PickedAsset }
  | { readonly status: 'cancelled' }
  | { readonly status: 'denied' };

function firstAsset(result: ImagePicker.ImagePickerResult): PhotoPick {
  if (result.canceled) return { status: 'cancelled' };
  const asset = result.assets[0];
  if (!asset) return { status: 'cancelled' };
  return {
    status: 'picked',
    asset: {
      uri: asset.uri,
      fileName: asset.fileName ?? null,
      fileSize: typeof asset.fileSize === 'number' ? asset.fileSize : null,
      mimeType: asset.mimeType ?? null,
    },
  };
}

/** "Fotoğraf çek": izin gerektiği anda istenir. */
export async function takePhoto(): Promise<PhotoPick> {
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return { status: 'denied' };
    return firstAsset(
      await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], exif: false, quality: 1 }),
    );
  } catch (error) {
    if (isPermissionError(error)) return { status: 'denied' };
    throw error;
  }
}

/** "Galeriden seç": tek fotoğraf. */
export async function pickPhoto(): Promise<PhotoPick> {
  try {
    return firstAsset(
      await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: false,
        exif: false,
        quality: 1,
      }),
    );
  } catch (error) {
    if (isPermissionError(error)) return { status: 'denied' };
    throw error;
  }
}

export type PreparedSharePhoto =
  | { readonly status: 'ok'; readonly id: string; readonly fileUri: string }
  | { readonly status: 'tooBig' }
  | { readonly status: 'unsupported' };

/** Seçilen fotoğrafı denetler ve EXIF/GPS'siz kopyasını hazırlar. `id` = `Idempotency-Key`. */
export async function prepareSharePhoto(asset: PickedAsset): Promise<PreparedSharePhoto> {
  try {
    if (!isAcceptedType(asset)) return { status: 'unsupported' };
    const source = new File(asset.uri);
    const size = asset.fileSize ?? (source.exists ? source.size : 0);
    if (size > META_LIMITS.originalBytes) return { status: 'tooBig' };
    const id = randomUUID().toLowerCase();
    const fileUri = await shrinkToUploadFile(asset.uri, id, shareDirectory());
    return { status: 'ok', id, fileUri };
  } catch {
    return { status: 'unsupported' };
  } finally {
    deletePickerCopy(asset.uri);
  }
}

/** Paylaşım kopyasının dosya adından bugünkü yolu. */
export function locateShareFile(fileName: string): string {
  return new File(shareDirectory(), fileName).uri;
}

export function deleteShareFile(uri: string | null): void {
  if (uri === null) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Kalan kopya açılışta (kayıtsız dosya) veya çıkışta silinir.
  }
}

export function deleteAllShareFiles(): void {
  for (const os of ['ios', 'android']) {
    try {
      const directory = shareDirectoryFor(os);
      if (directory.exists) directory.delete();
    } catch {
      // Sonraki temizlikte yeniden denenir.
    }
  }
}

export function listShareFiles(): string[] {
  const directory = shareDirectory();
  if (!directory.exists) return [];
  return directory
    .list()
    .filter((entry): entry is File => entry instanceof File)
    .map((file) => file.uri);
}
