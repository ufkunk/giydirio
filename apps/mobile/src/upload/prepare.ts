// Galeriden toplu seçim ve fotoğrafların kuyruğa hazırlanması (mimari 6.1 adım 1-4;
// requirements KOMBIN-GARDIROP-01).
//
// 1. Sistem fotoğraf seçicisi, çoklu, en çok 50 (fazlası kırpılır, uyarı). iOS 14+ ve Android 13+
//    sistem seçicisi izin istemez; eski Android'de izin reddedilirse G-05 görünür.
// 2. Orijinalin 25 MB denetimi (küçültmeden önce) ve tür denetimi (JPEG, PNG, WebP; HEIC/HEIF telefonda
//    JPEG'e çevrilir).
// 3. Orijinalin SHA-256'sı (`sourceHash`); aynı seçimdeki kopyalar elenir.
// 4. En uzun kenar 2048 px'e küçültülür, JPEG ~0,85; uygulamanın kendi klasörüne kopyalanır.
import { META_LIMITS } from '@kombin/contract';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import { UPLOAD_TEXTS } from '../wardrobe/texts.ts';
import type { PreparedPhoto, RejectedEntry } from './types.ts';

export const UPLOAD_DIR_NAME = 'kombin-uploads';
export const JPEG_QUALITY = 0.85;

export interface PickedAsset {
  readonly uri: string;
  readonly fileName: string | null;
  readonly fileSize: number | null;
  readonly mimeType: string | null;
}

export type PickResult =
  | {
      readonly status: 'picked';
      readonly assets: readonly PickedAsset[];
      readonly overLimit: boolean;
    }
  | { readonly status: 'cancelled' }
  | { readonly status: 'denied' };

export function isPermissionError(error: unknown): boolean {
  const text =
    error instanceof Error
      ? `${(error as { code?: unknown }).code ?? ''} ${error.message}`
      : String(error);
  return /permission/i.test(text);
}

/** Galeri seçicisini açar (G-04 öncesi). İzin reddiyse `denied` (G-05). */
export async function pickPhotos(): Promise<PickResult> {
  let result: ImagePicker.ImagePickerResult;
  try {
    result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: META_LIMITS.batchSelect,
      orderedSelection: true,
      exif: false,
      quality: 1,
    });
  } catch (error) {
    if (isPermissionError(error)) return { status: 'denied' };
    throw error;
  }
  if (result.canceled) return { status: 'cancelled' };
  const assets = result.assets.map((asset): PickedAsset => ({
    uri: asset.uri,
    fileName: asset.fileName ?? null,
    fileSize: typeof asset.fileSize === 'number' ? asset.fileSize : null,
    mimeType: asset.mimeType ?? null,
  }));
  return {
    status: 'picked',
    assets: assets.slice(0, META_LIMITS.batchSelect),
    overLimit: assets.length > META_LIMITS.batchSelect,
  };
}

const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const ACCEPTED_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'];

/** Tür denetimi: önce MIME türü, yoksa dosya uzantısı. */
export function isAcceptedType(asset: Pick<PickedAsset, 'mimeType' | 'fileName' | 'uri'>): boolean {
  if (asset.mimeType) return ACCEPTED_TYPES.includes(asset.mimeType.toLowerCase());
  const name = asset.fileName ?? asset.uri;
  const extension = name.split('?')[0]?.split('.').pop()?.toLowerCase() ?? '';
  return ACCEPTED_EXTENSIONS.includes(extension);
}

function displayName(asset: PickedAsset, index: number): string {
  if (asset.fileName) return asset.fileName;
  const last = asset.uri.split('/').pop();
  return last && last.length > 0 ? last : `Fotoğraf ${index + 1}`;
}

/**
 * Kuyruk kopyalarının klasörü (Kugisaki M3a K-4, 2. tur madde 2):
 * - iOS: önbellek klasörü. `Library/Caches` iCloud/iTunes yedeğine girmez (expo-file-system'de
 *   "yedekten hariç tut" API'si yok). Bedeli: sistem depolama darlığında silebilir; motor kopyası
 *   kaybolan satırı "Yüklenemedi. Fotoğraf bu telefonda yok." + "Kaldır" gösterir (engine.ts `pump`).
 * - Android: belgeler klasörü. `allowBackup: false` olduğundan yedeğe girmez; kullanıcının
 *   "Önbelleği temizle"si kuyruk kopyalarını silmez.
 */
export function uploadDirectoryFor(os: string): Directory {
  return new Directory(os === 'ios' ? Paths.cache : Paths.document, UPLOAD_DIR_NAME);
}

/** Öbür platformun klasörü (önceki derlemelerin kopyaları; çıkışta ve açılışta temizlenir). */
export function legacyUploadDirectoryFor(os: string): Directory {
  return new Directory(os === 'ios' ? Paths.document : Paths.cache, UPLOAD_DIR_NAME);
}

export function uploadDirectory(): Directory {
  return uploadDirectoryFor(Platform.OS);
}

/** expo-image-picker'ın seçilen orijinalleri (EXIF/GPS dahil) kopyaladığı klasör (iOS ve Android). */
export const PICKER_CACHE_DIR_NAME = 'ImagePicker';
/** expo-image-manipulator'ın ara çıktı klasörü. */
export const MANIPULATOR_CACHE_DIR_NAME = 'ImageManipulator';

function pickerCacheDirectory(): Directory {
  return new Directory(Paths.cache, PICKER_CACHE_DIR_NAME);
}

/** Dosya seçicinin önbellek kopyası mı (galerideki asıl fotoğraf asla silinmez)? */
export function isPickerCacheFile(uri: string): boolean {
  return uri.startsWith(`${pickerCacheDirectory().uri.replace(/\/$/, '')}/`);
}

function deleteDirectory(directory: Directory): void {
  try {
    if (directory.exists) directory.delete();
  } catch {
    // Klasör yoksa veya silinemiyorsa sonraki temizlikte yeniden denenir.
  }
}

/** Seçici ve küçültme ara dosyaları (orijinallerin önbellek kopyaları). */
export function deleteTempFiles(): void {
  deleteDirectory(pickerCacheDirectory());
  deleteDirectory(new Directory(Paths.cache, MANIPULATOR_CACHE_DIR_NAME));
}

/** Kuyruğun bütün yerel kopyalarını ve geçici dosyaları siler (çıkış, kullanıcı değişimi). */
export function deleteAllUploadFiles(): void {
  deleteDirectory(uploadDirectory());
  deleteDirectory(legacyUploadDirectoryFor(Platform.OS));
  deleteTempFiles();
}

function filesIn(directory: Directory): string[] {
  if (!directory.exists) return [];
  return directory
    .list()
    .filter((entry): entry is File => entry instanceof File)
    .map((file) => file.uri);
}

/**
 * Kuyruk klasöründeki ve öbür platform klasöründeki dosyalar (açılışta kayıtsız kopyaları bulmak
 * için; motor dosya adıyla karşılaştırır, kayıttakiler korunur).
 */
export function listUploadFiles(): string[] {
  return [...filesIn(uploadDirectory()), ...filesIn(legacyUploadDirectoryFor(Platform.OS))];
}

/**
 * Kuyruk kopyasının bugünkü yolu: bu platformun klasörü, orada yoksa önceki derlemelerin klasörü.
 * İkisinde de yoksa bu platformun klasöründeki (var olmayan) yol döner.
 */
export function locateUploadFile(fileName: string): string {
  const current = new File(uploadDirectory(), fileName);
  if (current.exists) return current.uri;
  const legacy = new File(legacyUploadDirectoryFor(Platform.OS), fileName);
  return legacy.exists ? legacy.uri : current.uri;
}

/** Seçim kullanılmadı (× ile kapatıldı): seçicinin önbellek kopyaları silinir. */
export function discardPickedAssets(assets: readonly PickedAsset[]): void {
  for (const asset of assets) deletePickerCopy(asset.uri);
}

export function deletePickerCopy(uri: string): void {
  if (!isPickerCacheFile(uri)) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Kalan kopya çıkışta `deleteTempFiles` ile gider.
  }
}

/** En uzun kenar 2048 px JPEG (~0,85) kopya; EXIF/GPS yazılmaz. Hedef varsayılan kuyruk klasörü. */
export async function shrinkToUploadFile(
  uri: string,
  id: string,
  directory: Directory = uploadDirectory(),
): Promise<string> {
  // Çözerken küçültülür: 48 MP fotoğraf belleğe tam boyutta açılmaz (bellek taşması/çökme).
  const original = await ImageManipulator.manipulate(uri, {
    maxWidth: META_LIMITS.uploadMaxSide,
    maxHeight: META_LIMITS.uploadMaxSide,
  }).renderAsync();
  const longest = Math.max(original.width, original.height);
  let image = original;
  if (longest > META_LIMITS.uploadMaxSide) {
    const context = ImageManipulator.manipulate(original);
    context.resize(
      original.width >= original.height
        ? { width: META_LIMITS.uploadMaxSide }
        : { height: META_LIMITS.uploadMaxSide },
    );
    image = await context.renderAsync();
  }
  const saved = await image.saveAsync({ compress: JPEG_QUALITY, format: SaveFormat.JPEG });
  if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
  const target = new File(directory, `${id}.jpg`);
  if (target.exists) target.delete();
  await new File(saved.uri).move(target);
  return target.uri;
}

export interface PreparedSelection {
  readonly photos: PreparedPhoto[];
  /** 25 MB ve tür reddi (dosya adıyla). */
  readonly rejected: RejectedEntry[];
}

/**
 * Seçimi hazırlar. Aynı seçimdeki kopyalar sessizce elenir; gardıropta veya kuyrukta zaten olanları
 * çağıran (ön denetim) belirler.
 */
export async function prepareSelection(assets: readonly PickedAsset[]): Promise<PreparedSelection> {
  const photos: PreparedPhoto[] = [];
  const rejected: RejectedEntry[] = [];
  const seen = new Set<string>();
  try {
    for (const [index, asset] of assets.entries()) {
      const fileName = displayName(asset, index);
      const id = randomUUID().toLowerCase();
      try {
        if (!isAcceptedType(asset)) {
          rejected.push({ id, fileName, reason: UPLOAD_TEXTS.unsupported });
          continue;
        }
        const source = new File(asset.uri);
        const size = asset.fileSize ?? (source.exists ? source.size : 0);
        if (size > META_LIMITS.originalBytes) {
          rejected.push({ id, fileName, reason: UPLOAD_TEXTS.tooBig });
          continue;
        }
        // Özet veya küçültme hatası yalnız bu dosyayı düşürür (Kugisaki M3a K-2).
        const sourceHash = (await source.digest('SHA-256')).toLowerCase();
        if (seen.has(sourceHash)) continue;
        seen.add(sourceHash);
        const fileUri = await shrinkToUploadFile(asset.uri, id);
        photos.push({ id, fileName, fileUri, sourceHash });
      } catch {
        // Okunamayan / çözülemeyen dosya: türü desteklenmeyen dosya gibi adıyla listelenir.
        rejected.push({ id, fileName, reason: UPLOAD_TEXTS.unsupported });
      } finally {
        // Seçicinin önbelleğe yazdığı orijinal (EXIF/GPS) hemen silinir (Ö-2).
        deletePickerCopy(asset.uri);
      }
    }
  } catch (error) {
    // Beklenmeyen hata: hazırlanan kopyalar ve kalan seçici kopyaları silinir.
    for (const photo of photos) {
      try {
        const file = new File(photo.fileUri);
        if (file.exists) file.delete();
      } catch {
        // Çıkışta `deleteAllUploadFiles` ile gider.
      }
    }
    for (const asset of assets) deletePickerCopy(asset.uri);
    throw error;
  }
  return { photos, rejected };
}
