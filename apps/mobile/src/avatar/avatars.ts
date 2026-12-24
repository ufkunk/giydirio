// Avatar çizimleri ve giydirme yerleşimi (karar 42, KOMBIN-AVATAR-01; akis.md bölüm 7).
// Kimlik ↔ grup/sıra/ad eşlemesi YALNIZ `@kombin/contract`'tan alınır (avatars.ts). Bu dosya yalnız
// uygulama paketindeki çizimleri (avatarArt.ts, Panda'nın kaynağından üretildi) kimliğe bağlar.
//
// Gizlilik: avatar kimliği hiçbir log'a ve istemci hata kaydına yazılmaz (sözleşme 17.1, mask.ts).
// Bu yüzden buradaki hata mesajları kimliği içermez.
import { avatarName, isAvatarId, type AvatarId, type ItemCategory } from '@kombin/contract';
import { AVATAR_ART, AVATAR_CANVAS, type AvatarArt } from './avatarArt.ts';

export { AVATAR_CANVAS, AVATAR_PLACEHOLDER, AVATAR_UNDERLAYER } from './avatarArt.ts';
export type { AvatarArt } from './avatarArt.ts';

/** Seçim kutusu ve önizleme kırpımı (avatarlar.mjs `KIRP.boy`). */
export const FULL_BODY_VIEWBOX = [10, 2, 130, 282] as const;

/** Kimlik zorunludur (K-6): geçersiz kimlikte `null`; hiçbir yerde varsayılan avatara düşülmez. */
export function avatarArt(id: number | null | undefined): AvatarArt | null {
  if (!isAvatarId(id)) return null;
  return AVATAR_ART.find((art) => art.id === id) ?? null;
}

/** Görünen ad ("Kadın avatar 4"); eşleme contract'tan. */
export function avatarLabel(id: AvatarId): string {
  return avatarName(id);
}

/** Bütün avatarlar için bir SVG belgesi: iç öğeler + görünüm kutusu. */
export function svgDocument(inner: string, viewBox: readonly number[]): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox.join(' ')}">${inner}</svg>`;
}

/** Giydirme bölgesi (avatarlar.mjs `YUVA_KURAL`): genişlik, tutturma çizgisi, hangi kenar. */
export type DressRegion = 'top' | 'onePiece' | 'outerwear' | 'bottom' | 'shoes';

export const REGION_OF_SLOT: Readonly<Partial<Record<ItemCategory, DressRegion>>> = {
  TOP: 'top',
  ONE_PIECE: 'onePiece',
  OUTERWEAR: 'outerwear',
  BOTTOM: 'bottom',
  SHOES: 'shoes',
};

/** Katman sırası alttan üste: alt, üst veya tek parça, dış giyim, ayakkabı (KOMBIN-AVATAR-01). */
export const REGION_LAYER: Readonly<Record<DressRegion, number>> = {
  bottom: 1,
  top: 2,
  onePiece: 2,
  outerwear: 3,
  shoes: 4,
};

export interface Placement {
  /** Çizim biriminde kutu (sol, üst, genişlik, yükseklik). */
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Kesik görüntünün avatardaki yeri (avatarlar.mjs `yerlesim`). Sunucu saydam kenarları kırptığı için
 * (requirements rev. 16.14) görüntünün kendisi dolu alanın sınırıdır: en geniş yer bölge genişliğine
 * eşitlenir, en-boy korunur, orta çizgiye ortalanır; üst / tek parça / dış giyim omuza, alt bele
 * (üst kenarla), ayakkabı tabana (alt kenarla) hizalanır.
 */
export function placeOnAvatar(
  art: AvatarArt,
  region: DressRegion,
  image: { width: number; height: number },
): Placement | null {
  if (!(image.width > 0) || !(image.height > 0)) return null;
  const width = art.widths[region];
  const height = (image.height * width) / image.width;
  const x = AVATAR_CANVAS.center - width / 2;
  let y: number;
  if (region === 'shoes') y = art.anchors.floor - height;
  else if (region === 'bottom') y = art.anchors.waist;
  else y = art.anchors.shoulder;
  return { x, y, width, height };
}
