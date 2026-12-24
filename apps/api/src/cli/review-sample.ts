// Mağaza inceleme deneme hesabının örnek verisi (requirements KOMBIN-NFR-05 "Deneme hesabının
// içeriği", karar 49; sözleşme 19.1; mimari 8.3). Görseller kodda SVG olarak çizilir ve sharp ile
// worker'ın kullandığı işleme fonksiyonlarından geçirilir (repoda ikili dosya yok; çıktı gerçek
// parçalarla aynı biçimdedir: metadata'sız 1080/320 WebP, saydam kesik görüntü). Bu iş bir sunucu
// komutunda bir kez yapılır; HTTP isteği içinde değildir.
import type { Activity, ItemCategory, ItemColor, Season } from '@kombin/contract';
import sharp from 'sharp';
import { SAMPLE_ACCOUNT_EMAIL_DOMAIN } from '../social/access.ts';
import {
  processCutout,
  processItemPhoto,
  processSharePhoto,
  type ProcessedVariants,
} from '../media/image.ts';

type Shape = 'tshirt' | 'shirt' | 'pants' | 'dress' | 'coat' | 'shoes' | 'bag';

export interface SampleItem {
  shape: Shape;
  fill: string;
  category: ItemCategory;
  colors: readonly ItemColor[];
  seasons: readonly Season[];
  activities: readonly Activity[];
}

const ALL_SEASONS: readonly Season[] = ['SUMMER', 'SPRING_AUTUMN', 'WINTER'];

/**
 * 8 örnek parça: her kategoriden en az biri; üst + alt + ayakkabı her mevsimde var, böylece "Kombin
 * öner" yılın her gününde en az bir kombin bulur. Etiketler tamdır (`isTagged`).
 */
export const SAMPLE_ITEMS: readonly SampleItem[] = [
  {
    shape: 'tshirt',
    fill: '#F7F6F2',
    category: 'TOP',
    colors: ['WHITE'],
    seasons: ALL_SEASONS,
    activities: ['CASUAL', 'MEETUP', 'HOME'],
  },
  {
    shape: 'shirt',
    fill: '#3B6EA8',
    category: 'TOP',
    colors: ['BLUE'],
    seasons: ALL_SEASONS,
    activities: ['WORK_SCHOOL', 'MEETUP', 'EVENT'],
  },
  {
    shape: 'pants',
    fill: '#1F2A44',
    category: 'BOTTOM',
    colors: ['NAVY'],
    seasons: ALL_SEASONS,
    activities: ['CASUAL', 'WORK_SCHOOL', 'MEETUP'],
  },
  {
    shape: 'pants',
    fill: '#CBB994',
    category: 'BOTTOM',
    colors: ['BEIGE'],
    seasons: ['SUMMER', 'SPRING_AUTUMN'],
    activities: ['CASUAL', 'WORK_SCHOOL', 'EVENT'],
  },
  {
    shape: 'dress',
    fill: '#4E7D5B',
    category: 'ONE_PIECE',
    colors: ['GREEN'],
    seasons: ['SUMMER', 'SPRING_AUTUMN'],
    activities: ['EVENT', 'MEETUP'],
  },
  {
    shape: 'coat',
    fill: '#7A5236',
    category: 'OUTERWEAR',
    colors: ['BROWN'],
    seasons: ['SPRING_AUTUMN', 'WINTER'],
    activities: ['CASUAL', 'WORK_SCHOOL', 'MEETUP', 'EVENT'],
  },
  {
    shape: 'shoes',
    fill: '#2B2B2B',
    category: 'SHOES',
    colors: ['BLACK'],
    seasons: ALL_SEASONS,
    activities: ['CASUAL', 'WORK_SCHOOL', 'MEETUP', 'EVENT'],
  },
  {
    shape: 'bag',
    fill: '#B23A3A',
    category: 'ACCESSORY',
    colors: ['RED'],
    seasons: ALL_SEASONS,
    activities: ['CASUAL', 'MEETUP', 'EVENT'],
  },
];

export interface SampleFriend {
  displayName: string;
  caption: string;
  activity: Activity;
  tempMaxC: number;
  precipitation: boolean;
  /** Paylaşımın deneme hesabının oluşturulmasından kaç saat önce yapılmış görüneceği. */
  hoursAgo: number;
  background: string;
  outfit: readonly { shape: Shape; fill: string }[];
}

/**
 * Örnek arkadaşlar gerçek kişi değildir (requirements rev. 16.19): adları "Örnek Arkadaş" ile başlar,
 * kullanıcı adları `ornek_` ile başlar, e-posta adresleri teslim edilemeyen `.invalid` alanındadır
 * ve şifreleri rastgele üretilip hiçbir yere yazılmaz (giriş yapılamaz).
 */
export const SAMPLE_FRIENDS: readonly SampleFriend[] = [
  {
    displayName: 'Örnek Arkadaş Deniz',
    caption: 'Örnek paylaşım: hafta sonu kahve buluşması için rahat bir kombin.',
    activity: 'MEETUP',
    tempMaxC: 16.5,
    precipitation: false,
    hoursAgo: 2,
    background: '#E4ECF2',
    outfit: [
      { shape: 'tshirt', fill: '#E8C547' },
      { shape: 'pants', fill: '#5B7BA6' },
      { shape: 'shoes', fill: '#F2F2F2' },
    ],
  },
  {
    displayName: 'Örnek Arkadaş Ece',
    caption: 'Örnek paylaşım: akşam yemeğine bu elbiseyle gidiyorum.',
    activity: 'EVENT',
    tempMaxC: 12,
    precipitation: true,
    hoursAgo: 5,
    background: '#F1E6E1',
    outfit: [
      { shape: 'dress', fill: '#6B3F8C' },
      { shape: 'coat', fill: '#9A9A96' },
      { shape: 'bag', fill: '#1E1E1E' },
    ],
  },
];

export const SAMPLE_USERNAME_PREFIX = 'ornek_';
/** Arama, profil ve hesap silme bu alanla ayırt eder (social/access.ts). */
export const SAMPLE_EMAIL_DOMAIN = SAMPLE_ACCOUNT_EMAIL_DOMAIN;

// ---------- Çizim ----------

/** Parça görselinin tuvali (px). */
const ITEM_CANVAS = { width: 800, height: 1000 } as const;
const PHOTO_BACKGROUND = '#ECE7DF';

/** Şekiller 800 × 1000 tuvalde; kenar çizgisi açık renkli parçayı arka plandan ayırır. */
function shapeSvg(shape: Shape, fill: string): string {
  const style = `fill="${fill}" stroke="#00000033" stroke-width="6" stroke-linejoin="round"`;
  switch (shape) {
    case 'tshirt':
      return `<path ${style} d="M250,180 L330,150 Q400,200 470,150 L550,180 L670,310 L590,370 L550,330 L550,830 L250,830 L250,330 L210,370 L130,310 Z"/>`;
    case 'shirt':
      return `<path ${style} d="M260,170 L340,140 L400,210 L460,140 L540,170 L680,560 L610,590 L550,370 L550,850 L250,850 L250,370 L190,590 L120,560 Z"/>`;
    case 'pants':
      return `<path ${style} d="M270,130 L530,130 L570,870 L445,870 L400,390 L355,870 L230,870 Z"/>`;
    case 'dress':
      return `<path ${style} d="M320,110 L480,110 L505,310 L640,880 L160,880 L295,310 Z"/>`;
    case 'coat':
      return `<path ${style} d="M250,130 L340,115 L400,230 L460,115 L550,130 L700,630 L625,660 L565,430 L575,910 L225,910 L235,430 L175,660 L100,630 Z"/>`;
    case 'shoes':
      return (
        `<path ${style} d="M60,430 L280,430 Q305,560 380,590 Q420,660 380,730 L60,730 Z"/>` +
        `<path ${style} d="M420,430 L640,430 Q665,560 740,590 Q780,660 740,730 L420,730 Z"/>`
      );
    case 'bag':
      return (
        `<path d="M290,410 Q290,210 400,210 Q510,210 510,410" fill="none" stroke="${fill}" stroke-width="44"/>` +
        `<path ${style} d="M170,400 L630,400 L670,870 L130,870 Z"/>`
      );
  }
}

function svgDocument(width: number, height: number, body: string, background?: string): Buffer {
  const bg = background ? `<rect width="100%" height="100%" fill="${background}"/>` : '';
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
      `viewBox="0 0 ${width} ${height}">${bg}${body}</svg>`,
  );
}

async function rasterize(svg: Buffer): Promise<Buffer> {
  return sharp(svg).png().toBuffer();
}

/** Parça fotoğrafı (düz arka plan üzerinde parça) ve kesik görüntüsü (saydam arka plan). */
export async function renderItem(item: Pick<SampleItem, 'shape' | 'fill'>): Promise<{
  photo: Buffer;
  cutout: Buffer;
}> {
  const { width, height } = ITEM_CANVAS;
  const body = shapeSvg(item.shape, item.fill);
  return {
    photo: await rasterize(svgDocument(width, height, body, PHOTO_BACKGROUND)),
    cutout: await rasterize(svgDocument(width, height, body)),
  };
}

/** Paylaşım fotoğrafı (1080 × 1350): üç parçanın düz zemin üzerinde dizilişi. */
export async function renderShare(
  friend: Pick<SampleFriend, 'background' | 'outfit'>,
): Promise<Buffer> {
  // Yerleşim: üstte büyük parça, altta iki küçük parça.
  const slots = [
    { x: 140, y: 40, scale: 0.8 },
    { x: 40, y: 760, scale: 0.55 },
    { x: 600, y: 760, scale: 0.55 },
  ];
  const body = friend.outfit
    .map((part, i) => {
      const slot = slots[i % slots.length]!;
      return (
        `<g transform="translate(${slot.x},${slot.y}) scale(${slot.scale})">` +
        `${shapeSvg(part.shape, part.fill)}</g>`
      );
    })
    .join('');
  return rasterize(svgDocument(1080, 1350, body, friend.background));
}

// ---------- İşleme ----------

export interface PreparedVariants {
  large: Buffer;
  small: Buffer;
  width: number;
  height: number;
}

export interface PreparedItem {
  spec: SampleItem;
  photo: PreparedVariants;
  cutout: PreparedVariants;
  suggestedColor: ItemColor | null;
}

export interface PreparedShare {
  friend: SampleFriend;
  photo: PreparedVariants;
}

const variants = (v: ProcessedVariants): PreparedVariants => ({
  large: v.large,
  small: v.small,
  width: v.width,
  height: v.height,
});

/** Bütün örnek görselleri üretir ve worker'ın işleme fonksiyonlarından geçirir (bellekte). */
export async function prepareSampleMedia(): Promise<{
  items: PreparedItem[];
  shares: PreparedShare[];
}> {
  const items: PreparedItem[] = [];
  for (const spec of SAMPLE_ITEMS) {
    const raw = await renderItem(spec);
    const photo = await processItemPhoto(raw.photo);
    const cutout = await processCutout(raw.cutout);
    items.push({
      spec,
      photo: variants(photo),
      cutout: variants(cutout),
      suggestedColor: photo.suggestedColor,
    });
  }
  const shares: PreparedShare[] = [];
  for (const friend of SAMPLE_FRIENDS) {
    shares.push({ friend, photo: variants(await processSharePhoto(await renderShare(friend))) });
  }
  return { items, shares };
}
