// Dosya türü ve görsel başlığı (sözleşme 8.1 adım 8, 8.10 adım 7). Tür uzantıdan veya istemcinin
// bildirdiği MIME'dan değil sihirli baytlardan okunur. PNG ve WebP başlıkları çözümleme yapmadan
// (piksel açılmadan) okunur: boyut, alfa kanalı ve animasyon.

export type ImageType = 'jpeg' | 'png' | 'webp';

/** İlk baytlardan tür (en az 12 bayt). JPEG, PNG, WebP dışındaki her şey (HEIC, GIF ...) `null`. */
export function sniffImageType(head: Uint8Array): ImageType | null {
  const b = Buffer.from(head.buffer, head.byteOffset, head.byteLength);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (
    b.length >= 8 &&
    b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'png';
  }
  if (
    b.length >= 12 &&
    b.toString('latin1', 0, 4) === 'RIFF' &&
    b.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

export interface ImageHeader {
  width: number;
  height: number;
  hasAlpha: boolean;
  animated: boolean;
}

/**
 * PNG başlığı: IHDR boyutu ve renk türü; `IDAT`'tan önce `tRNS` (saydamlık) ve `acTL` (APNG)
 * parçaları. Bozuksa `null`.
 */
export function parsePngHeader(buf: Buffer): ImageHeader | null {
  if (buf.length < 33 || sniffImageType(buf) !== 'png') return null;
  if (buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const colorType = buf[25];
  let hasAlpha = colorType === 4 || colorType === 6;
  let animated = false;
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    if (type === 'IDAT' || type === 'IEND') break;
    if (type === 'tRNS') hasAlpha = true;
    if (type === 'acTL') animated = true;
    offset += 12 + length;
  }
  if (width === 0 || height === 0) return null;
  return { width, height, hasAlpha, animated };
}

/**
 * WebP başlığı (RIFF parçaları): `VP8 ` (kayıplı, alfasız), `VP8L` (kayıpsız, alfa biti), `VP8X`
 * (genişletilmiş: alfa ve animasyon bayrakları, tuval boyutu); `ALPH` alfa, `ANIM`/`ANMF` animasyon.
 * Bozuksa `null`.
 */
export function parseWebpHeader(buf: Buffer): ImageHeader | null {
  if (buf.length < 20 || sniffImageType(buf) !== 'webp') return null;
  let width = 0;
  let height = 0;
  let hasAlpha = false;
  let animated = false;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.toString('latin1', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const data = offset + 8;
    if (data + size > buf.length && fourcc !== 'VP8 ' && fourcc !== 'VP8L') return null;
    switch (fourcc) {
      case 'VP8X': {
        if (size < 10) return null;
        const flags = buf[data]!;
        if (flags & 0x10) hasAlpha = true;
        if (flags & 0x02) animated = true;
        width = buf.readUIntLE(data + 4, 3) + 1;
        height = buf.readUIntLE(data + 7, 3) + 1;
        break;
      }
      case 'VP8 ': {
        if (data + 10 > buf.length) return null;
        if (buf[data + 3] !== 0x9d || buf[data + 4] !== 0x01 || buf[data + 5] !== 0x2a) return null;
        if (width === 0) {
          width = buf.readUInt16LE(data + 6) & 0x3fff;
          height = buf.readUInt16LE(data + 8) & 0x3fff;
        }
        break;
      }
      case 'VP8L': {
        if (data + 5 > buf.length || buf[data] !== 0x2f) return null;
        const bits = buf.readUInt32LE(data + 1);
        if (width === 0) {
          width = (bits & 0x3fff) + 1;
          height = ((bits >>> 14) & 0x3fff) + 1;
        }
        if ((bits >>> 28) & 1) hasAlpha = true;
        break;
      }
      case 'ALPH':
        hasAlpha = true;
        break;
      case 'ANIM':
      case 'ANMF':
        animated = true;
        break;
      default:
        break;
    }
    offset = data + size + (size % 2);
  }
  if (width === 0 || height === 0) return null;
  return { width, height, hasAlpha, animated };
}

/** Saydam görüntü başlığı (8.10 adım 7): WebP veya PNG; diğerleri `null`. */
export function parseCutoutHeader(buf: Buffer): (ImageHeader & { type: ImageType }) | null {
  const type = sniffImageType(buf);
  if (type === 'png') {
    const header = parsePngHeader(buf);
    return header ? { ...header, type } : null;
  }
  if (type === 'webp') {
    const header = parseWebpHeader(buf);
    return header ? { ...header, type } : null;
  }
  return null;
}

/**
 * Kesik görüntünün en-boyu orijinalle uyuşuyor mu (8.10 "En-boy", rev. 1.8.1): oran farkı %1 içinde
 * **veya** kısa kenar, uzun kenardan orijinalin oranıyla hesaplanan değerden en çok 1 px farklı.
 */
export function aspectMatches(
  original: { width: number; height: number },
  cutout: { width: number; height: number },
  tolerance: { ratio: number; pixels: number },
): boolean {
  const W = original.width;
  const H = original.height;
  const w = cutout.width;
  const h = cutout.height;
  const target = W / H;
  if (Math.abs(w / h - target) <= tolerance.ratio * target) return true;
  if (w >= h) return Math.abs(h - Math.round((w * H) / W)) <= tolerance.pixels;
  return Math.abs(w - Math.round((h * W) / H)) <= tolerance.pixels;
}
