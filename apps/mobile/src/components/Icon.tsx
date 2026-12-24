// Giydirio simgeleri (README 5): 24 ızgara, 1,75 çizgi, yuvarlak uç ve köşe. Yollar
// docs/tasarim/kombin/_kaynak/ortak.mjs `IC` ile birebir aynıdır; ikon kütüphanesi kullanılmaz.
// İskelette yalnız kullanılan simgeler aktarıldı; sonraki ekranlar kendi simgelerini ekler.
import Svg, { Circle, G, Path, Rect } from 'react-native-svg';
import type { ReactElement } from 'react';

type Shape = (color: string) => ReactElement[];

const ICONS = {
  akis: () => [
    <Rect key="a" x="4" y="3.5" width="16" height="12" rx="2.5" />,
    <Path key="b" d="M4.5 12.5l4-3.5 3.5 3 2.5-2 5 4" />,
    <Path key="c" d="M7 19.5h10" />,
  ],
  kombin: () => [
    <Circle key="a" cx="12" cy="4.6" r="2.1" />,
    <Path key="b" d="M8.6 20.5v-6H7.2V10a2 2 0 0 1 2-2h5.6a2 2 0 0 1 2 2v4.5h-1.4v6" />,
    <Path key="c" d="M12 14.5v6M8.6 14.5h6.8" />,
  ],
  gardirop: () => [
    <Path key="a" d="M10 5.6a2 2 0 1 1 2 2v1.3" />,
    <Path key="b" d="M12 8.9l-8.2 6.3a1.3 1.3 0 0 0 .8 2.3h14.8a1.3 1.3 0 0 0 .8-2.3L12 8.9z" />,
  ],
  arkadas: () => [
    <Circle key="a" cx="9" cy="8" r="3" />,
    <Path key="b" d="M3.5 19.5a5.5 5.5 0 0 1 11 0" />,
    <Circle key="c" cx="16.8" cy="9" r="2.4" />,
    <Path key="d" d="M16 14.1a4.6 4.6 0 0 1 5 4.6" />,
  ],
  profil: () => [
    <Circle key="a" cx="12" cy="8.5" r="3.6" />,
    <Path key="b" d="M4.8 20a7.2 7.2 0 0 1 14.4 0" />,
  ],
  baglantiyok: () => [
    <Path
      key="a"
      d="M3.5 9a12.5 12.5 0 0 1 4.3-2.6M12 6a12.6 12.6 0 0 1 8.5 3M6.8 12.4a7.6 7.6 0 0 1 3-1.6M15.3 11.3a7.6 7.6 0 0 1 2 1.1M10 16a3 3 0 0 1 4 0"
    />,
    <Path key="b" d="M4 4l16 16" />,
  ],
  yukle: () => [
    <Path key="a" d="M12 15V5M8 9l4-4 4 4" />,
    <Path key="b" d="M5 14.5v4A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-4" />,
  ],
  cikis: () => [
    <Path key="a" d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14" />,
    <Path key="b" d="M10 8l-4 4 4 4M6 12h9" />,
  ],
  sil: () => [
    <Path
      key="a"
      d="M5 7h14M10 7V4.8h4V7M7 7l.8 12.2a1.5 1.5 0 0 0 1.5 1.3h5.4a1.5 1.5 0 0 0 1.5-1.3L17 7"
    />,
  ],
  yenile: () => [<Path key="a" d="M19 12a7 7 0 1 1-2.1-5" />, <Path key="b" d="M19 4.5V9h-4.5" />],
  geri: () => [<Path key="a" d="M14.5 6l-6 6 6 6" />],
  onay: () => [<Path key="a" d="M5 12.5l4.5 4.5L19 7.5" />],
  bilgi: (color) => [
    <Circle key="a" cx="12" cy="12" r="8.5" />,
    <Path key="b" d="M12 11v5.5" />,
    <Circle key="c" cx="12" cy="7.9" r=".95" fill={color} stroke="none" />,
  ],
  saat: () => [<Circle key="a" cx="12" cy="12" r="8.5" />, <Path key="b" d="M12 7.5V12l3 2" />],
  goz: () => [
    <Path key="a" d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />,
    <Circle key="b" cx="12" cy="12" r="3" />,
  ],
  gozyok: () => [
    <Path key="a" d="M4 4l16 16" />,
    <Path
      key="b"
      d="M9.9 6A9.5 9.5 0 0 1 12 5.5C18 5.5 21.5 12 21.5 12a17 17 0 0 1-2.8 3.6M15 17.7a8.4 8.4 0 0 1-3 .8C6 18.5 2.5 12 2.5 12A17 17 0 0 1 6.3 7.6"
    />,
    <Path key="c" d="M10 10a3 3 0 0 0 4 4" />,
  ],
  eposta: () => [
    <Rect key="a" x="3.5" y="5.5" width="17" height="13" rx="2" />,
    <Path key="b" d="M4 7l8 6 8-6" />,
  ],
  belge: () => [
    <Path key="a" d="M6.5 3.5h7.5l4 4v13H6.5z" />,
    <Path key="b" d="M13.5 3.5v4.5h4.5M9 12.5h6M9 16h6" />,
  ],
  ileri: () => [<Path key="a" d="M9.5 6l6 6-6 6" />],
  engel: () => [<Circle key="a" cx="12" cy="12" r="8.5" />, <Path key="b" d="M6 6l12 12" />],
  takvim: () => [
    <Rect key="a" x="4" y="5.5" width="16" height="15" rx="2" />,
    <Path key="b" d="M4 10h16M8.5 3.5v4M15.5 3.5v4" />,
  ],
  galeri: () => [
    <Rect key="a" x="4" y="4" width="16" height="16" rx="2.5" />,
    <Circle key="b" cx="9" cy="9.5" r="1.6" />,
    <Path key="c" d="M4.5 17l4.5-4.5 3.5 3.5 2.5-2.5 4.5 4.5" />,
  ],
  arti: () => [<Path key="a" d="M12 5v14M5 12h14" />],
  filtre: () => [<Path key="a" d="M4 6.5h16M7 12h10M10 17.5h4" />],
  kapat: () => [<Path key="a" d="M6.5 6.5l11 11M17.5 6.5l-11 11" />],
  daha: (color) => [
    <Circle key="a" cx="5.5" cy="12" r="1.2" fill={color} />,
    <Circle key="b" cx="12" cy="12" r="1.2" fill={color} />,
    <Circle key="c" cx="18.5" cy="12" r="1.2" fill={color} />,
  ],
  kirli: () => [
    <Path key="a" d="M12 3.5s-6 6.6-6 10.6a6 6 0 0 0 12 0c0-4-6-10.6-6-10.6z" />,
    <Path key="b" d="M9.4 14.6a2.7 2.7 0 0 0 2.6 2.6" />,
  ],
  temiz: () => [
    <Path key="a" d="M11 4l1.7 4.6L17.3 10.3l-4.6 1.7L11 16.6l-1.7-4.6L4.7 10.3l4.6-1.7z" />,
    <Path key="b" d="M18.5 15.5v4.5M16.25 17.75h4.5" />,
  ],
  etiket: () => [
    <Path
      key="a"
      d="M3.5 12.2V5A1.5 1.5 0 0 1 5 3.5h7.2l8.3 8.3a1.5 1.5 0 0 1 0 2.1l-6.4 6.4a1.5 1.5 0 0 1-2.1 0z"
    />,
    <Circle key="b" cx="8" cy="8" r="1.5" />,
  ],
  kamera: () => [
    <Path
      key="a"
      d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.5-2.2h5.6L16.3 7h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"
    />,
    <Circle key="b" cx="12" cy="12.8" r="3.3" />,
  ],
  degnek: () => [
    <Path key="a" d="M4.5 19.5l10-10" />,
    <Path key="b" d="M12.8 8.2l3 3" />,
    <Path key="c" d="M18 3v3.4M16.3 4.7h3.4" />,
    <Path key="d" d="M20 10.5v2.6M18.7 11.8h2.6" />,
    <Path key="e" d="M9.5 3.5v2.4M8.3 4.7h2.4" />,
  ],
  // G4 (M4a): konum rızası, hava kartı, mevsim, beğeni, şehir arama.
  konum: () => [
    <Path key="a" d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z" />,
    <Circle key="b" cx="12" cy="10" r="2.3" />,
  ],
  gunes: () => [
    <Circle key="a" cx="12" cy="12" r="4" />,
    <Path
      key="b"
      d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"
    />,
  ],
  bulut: () => [
    <Path
      key="a"
      d="M7.5 18.5h9.8a3.6 3.6 0 0 0 .3-7.2 5.6 5.6 0 0 0-10.8-1A4 4 0 0 0 7.5 18.5z"
    />,
  ],
  yagmur: () => [
    <Path
      key="a"
      d="M7.5 15h9.8a3.4 3.4 0 0 0 .3-6.8 5.4 5.4 0 0 0-10.4-1A3.9 3.9 0 0 0 7.5 15z"
    />,
    <Path key="b" d="M8.5 18l-1 2.5M12.5 18l-1 2.5M16.5 18l-1 2.5" />,
  ],
  kilit: () => [
    <Rect key="a" x="5" y="10.5" width="14" height="10" rx="2" />,
    <Path key="b" d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />,
  ],
  begen: () => [
    <Path key="a" d="M7.5 11v9h-3a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z" />,
    <Path
      key="b"
      d="M7.5 11l3.6-7a2 2 0 0 1 3.6 1.6L14 9.5h5a2 2 0 0 1 2 2.3l-1.2 6.5a2 2 0 0 1-2 1.7H7.5"
    />,
  ],
  begenme: () => [
    <G key="a" rotation={180} origin="12, 12">
      <Path d="M7.5 11v9h-3a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z" />
      <Path d="M7.5 11l3.6-7a2 2 0 0 1 3.6 1.6L14 9.5h5a2 2 0 0 1 2 2.3l-1.2 6.5a2 2 0 0 1-2 1.7H7.5" />
    </G>,
  ],
  ara: () => [<Circle key="a" cx="11" cy="11" r="6" />, <Path key="b" d="M20 20l-4.5-4.5" />],
  tisort: () => [
    <Path key="a" d="M8.5 4L4 6.6l1.8 4 2.2-1V20h8V9.6l2.2 1 1.8-4L15.5 4a3.5 3.5 0 0 1-7 0z" />,
  ],
  paylas: () => [
    <Path key="a" d="M20.5 3.5L3.5 10.3l7 2.6 2.6 7z" />,
    <Path key="b" d="M10.5 12.9l10-9.4" />,
  ],
  // G5 (M5a): beğeni kalbi (dolu hâli `fill` ile `like` rengi).
  kalp: () => [
    <Path
      key="a"
      d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z"
    />,
  ],
  // G5 (M5b): bildirim zili (P-01 başlığı, P-40 boş durum).
  zil: () => [
    <Path key="a" d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z" />,
    <Path key="b" d="M10 21a2 2 0 0 0 4 0" />,
  ],
  // G6 (M6a): Profil sağ üstü Ayarlar, Moderasyon bölümü.
  ayar: () => [
    <Path key="a" d="M4 7h9M17 7h3M4 17h3M11 17h9" />,
    <Circle key="b" cx="15" cy="7" r="2" />,
    <Circle key="c" cx="9" cy="17" r="2" />,
  ],
  kalkan: () => [
    <Path key="a" d="M12 3.5l7 2.8v5.2c0 4.4-3 7.7-7 9-4-1.3-7-4.6-7-9V6.3z" />,
    <Path key="b" d="M9 12l2.2 2.2L15.5 10" />,
  ],
  // Şikayet bayrağı (G5 P-04 / G6 M-01, `_kaynak/ortak.mjs` `sikayet`).
  sikayet: () => [<Path key="a" d="M5.5 21V4M5.5 4.5h11.5l-2.2 4 2.2 4H5.5" />],
  uyari: (color) => [
    <Path
      key="a"
      d="M10.7 4.6L3.3 17.5A1.5 1.5 0 0 0 4.6 19.8h14.8a1.5 1.5 0 0 0 1.3-2.3L13.3 4.6a1.5 1.5 0 0 0-2.6 0z"
    />,
    <Path key="b" d="M12 9.5v4.5" />,
    <Circle key="c" cx="12" cy="16.9" r=".9" fill={color} stroke="none" />,
  ],
} satisfies Record<string, Shape>;

export type IconName = keyof typeof ICONS;
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

export interface IconProps {
  name: IconName;
  color: string;
  size?: number;
  /** Çizgi kalınlığı; varsayılan 1,75 (README 5). S-06 büyük süs simgesinde maket değeri 1,4. */
  strokeWidth?: number;
  /** Dolgu rengi (dolu kalp, README 6.10); varsayılan dolgusuz. */
  fill?: string;
  testID?: string;
}

/** Süs simgesi: ekran okuyucudan gizlidir; anlamı yanındaki yazı veya düğme adı taşır (README 5). */
export function Icon({ name, color, size = 24, strokeWidth = 1.75, fill, testID }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill ?? 'none'}
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID={testID}
    >
      {ICONS[name](color)}
    </Svg>
  );
}
