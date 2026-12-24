// Görsel işleme (worker; mimari 6.2, 6.3, 6.7; sözleşme 8.1, 8.10). sharp yalnız bellekte çözümler ve
// kodlar; dosya okuma/yazma `node:fs` ile ayrıca yapılır. Böylece sharp'ın attığı her hata girdiden
// kaynaklıdır (içerik hatası), `fs` hataları (`ENOSPC`, `EACCES` ...) sistem hatasıdır.
import { readFile } from 'node:fs/promises';
import { IMAGE_LIMITS, META_LIMITS, type ItemColor } from '@kombin/contract';
import sharp from 'sharp';
import { COLOR_SUGGESTION, suggestColor } from './color.ts';

/** İşleme fonksiyonunun iş başına zaman aşımı (8.1 "Sınıflanmış içerik hatası"). */
export const PROCESSING_TIMEOUT_MS = 60_000;

/**
 * sharp/libvips'in kendi zaman aşımı (K5 inceleme K-1): `withTimeout` yalnız sözü reddeder, libvips
 * arka planda çalışmayı sürdürürdü. Her hatta verilir; aşılırsa libvips işi keser ve sharp hata atar
 * (içerik hatası). Worker kilidi ancak işleme sözü sonuçlanınca bırakır (media-jobs.ts).
 */
const SHARP_TIMEOUT = { seconds: PROCESSING_TIMEOUT_MS / 1000 };

/**
 * Süreç başına sharp/libvips ayarı (mimari 3.3; Kugisaki K5 Ö-1). Worker ve API açılışta bir kez çağırır.
 * - `concurrency(1)`: tek iş tek libvips iş parçacığı kullanır; eşzamanlılık iş düzeyinde (en çok 2,
 *   özel mod 1; `SharpGate`) sınırlanır. Varsayılan (çekirdek sayısı) bellek tavanını iş başına katlar.
 * - `cache(false)`: her görsel bir kez işlenir (aynı girdi yeniden okunmaz), libvips işlem/dosya önbelleği
 *   isabet etmez ama varsayılan 50 MB bellek ve 20 açık dosya tutar; worker'ın 384 MB tavanında bu pay
 *   işlere kalır ve silinen geçici dosyalara açık tanıtıcı kalmaz.
 */
export function configureSharp(): void {
  sharp.concurrency(1);
  sharp.cache(false);
}

export const VARIANT_SIDES = { large: 1080, small: 320 } as const;
const WEBP_QUALITY = 82;

/** Sınıflanmış içerik hatası: yeniden denenmez (8.1, 8.10). Mesaj değer içermez. */
export class ContentError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'ContentError';
  }
}

/** Sınıflanmış sistem hatası mı? (`fs` hata kodları; veritabanı hataları ayrıca sınıflanır.) */
export function isFsError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z]+$/.test(code);
}

export async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ContentError('timeout')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface ProcessedVariants {
  large: Buffer;
  small: Buffer;
  width: number;
  height: number;
}

export interface ProcessedPhoto extends ProcessedVariants {
  suggestedColor: ItemColor | null;
}

/** sharp çağrısını içerik hatasına çevirir. */
async function decode<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ContentError) throw err;
    throw new ContentError('decode');
  }
}

/**
 * Parça fotoğrafı (`item.process`): yönelim düzeltme, bütün metadata silinir (sharp varsayılanı;
 * `withMetadata` kullanılmaz), 1080 px ve 320 px WebP, renk önerisi (temizlenmemiş görüntüden).
 */
export async function processItemPhoto(input: Buffer): Promise<ProcessedPhoto> {
  return decode(async () => {
    const base = sharp(input, {
      limitInputPixels: IMAGE_LIMITS.maxPixels,
      failOn: 'error',
    })
      .timeout(SHARP_TIMEOUT)
      .rotate();
    const large = await base
      .clone()
      .resize({
        width: VARIANT_SIDES.large,
        height: VARIANT_SIDES.large,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer({ resolveWithObject: true });
    const small = await sharp(large.data)
      .timeout(SHARP_TIMEOUT)
      .resize({
        width: VARIANT_SIDES.small,
        height: VARIANT_SIDES.small,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
    const { width, height } = large.info;
    // Ortadaki %50'lik bölge (her kenardan %25 kırpılır), 64 × 64.
    const left = Math.floor(width / 4);
    const top = Math.floor(height / 4);
    const sample = await sharp(large.data)
      .timeout(SHARP_TIMEOUT)
      .extract({
        left,
        top,
        width: Math.max(1, width - 2 * left),
        height: Math.max(1, height - 2 * top),
      })
      .resize(COLOR_SUGGESTION.sampleSide, COLOR_SUGGESTION.sampleSide, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return {
      large: large.data,
      small,
      width,
      height,
      suggestedColor: suggestColor(sample.data, sample.info.channels),
    };
  });
}

/**
 * Paylaşım fotoğrafı (`share.process`, 12.3): yönelim düzeltme, metadata silinir, 1080 + 320 px
 * WebP. Paylaşım fotoğrafı temizlenmez, renk önerisi yoktur.
 */
export async function processSharePhoto(input: Buffer): Promise<ProcessedVariants> {
  return decode(async () => {
    const large = await sharp(input, { limitInputPixels: IMAGE_LIMITS.maxPixels, failOn: 'error' })
      .timeout(SHARP_TIMEOUT)
      .rotate()
      .resize({
        width: VARIANT_SIDES.large,
        height: VARIANT_SIDES.large,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer({ resolveWithObject: true });
    const small = await sharp(large.data)
      .timeout(SHARP_TIMEOUT)
      .resize({
        width: VARIANT_SIDES.small,
        height: VARIANT_SIDES.small,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
    return { large: large.data, small, width: large.info.width, height: large.info.height };
  });
}

/** Kesik görüntü işleme sonucu: kırpılmış boyutlar ve kaplama oranı. */
export interface ProcessedCutout extends ProcessedVariants {
  coverage: number;
}

/** Kırpmada dolu alanın çevresine bırakılan saydam pay (px; 8.10 *(varsayım)*). */
export const CUTOUT_TRIM_MARGIN = 2;

/**
 * Kesik görüntü (`item.cutout`; 8.10 "Sunucuda yeniden işleme"): yalnız ilk kare (`pages: 1`), tam
 * çözümleme, alfa kanalı zorunlu, kaplama oranı (alfa ≥ 128) `limits.cutoutCoverage` içinde, saydam
 * kenar boşlukları kırpılır (2 px pay), en uzun kenar ≤ 1080 saydam WebP (büyütme yok) + 320 px.
 * Yön etiketi uygulanmaz (görüntü telefonda döndürülmüş gelir), metadata silinir.
 */
export async function processCutout(input: Buffer): Promise<ProcessedCutout> {
  return decode(async () => {
    const source = sharp(input, {
      pages: 1,
      limitInputPixels: META_LIMITS.cutoutMaxSide * META_LIMITS.cutoutMaxSide,
      failOn: 'error',
    }).timeout(SHARP_TIMEOUT);
    const meta = await source.metadata();
    if (!meta.hasAlpha) throw new ContentError('no_alpha');
    const { data, info } = await source.clone().ensureAlpha().raw().toBuffer({
      resolveWithObject: true,
    });
    const { width, height, channels } = info;
    let filled = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * channels + channels - 1]! >= 128) {
          filled++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const coverage = filled / (width * height);
    const { min, max } = META_LIMITS.cutoutCoverage;
    if (coverage < min || coverage > max || maxX < 0) throw new ContentError('coverage');
    const left = Math.max(0, minX - CUTOUT_TRIM_MARGIN);
    const top = Math.max(0, minY - CUTOUT_TRIM_MARGIN);
    const right = Math.min(width - 1, maxX + CUTOUT_TRIM_MARGIN);
    const bottom = Math.min(height - 1, maxY + CUTOUT_TRIM_MARGIN);
    const cropped = sharp(data, { raw: { width, height, channels } })
      .timeout(SHARP_TIMEOUT)
      .extract({
        left,
        top,
        width: right - left + 1,
        height: bottom - top + 1,
      });
    const large = await cropped
      .clone()
      .resize({
        width: META_LIMITS.cutoutMaxSide,
        height: META_LIMITS.cutoutMaxSide,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY, alphaQuality: 100 })
      .toBuffer({ resolveWithObject: true });
    const small = await sharp(large.data)
      .timeout(SHARP_TIMEOUT)
      .resize({
        width: VARIANT_SIDES.small,
        height: VARIANT_SIDES.small,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY, alphaQuality: 100 })
      .toBuffer();
    return {
      large: large.data,
      small,
      width: large.info.width,
      height: large.info.height,
      coverage,
    };
  });
}

/** Dosyayı okur (sistem hatası `fs` koduyla yukarı gider). */
export function readInput(filePath: string): Promise<Buffer> {
  return readFile(filePath);
}
