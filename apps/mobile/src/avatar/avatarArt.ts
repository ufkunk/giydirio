// OTOMATİK ÜRETİLDİ: scripts/build-avatar-art.mjs (kaynak docs/tasarim/kombin/_kaynak/avatarlar.mjs,
// Panda). Elle düzenleme; kaynak değişince betiği yeniden çalıştır. Çizim kutusu 150 × 300, orta çizgi
// x = 75, taban y = 277. Konturlar `currentColor` (tema `avatarLine`).
// Üretimden sonra: npx prettier --write apps/mobile/src/avatar/avatarArt.ts

export interface AvatarArt {
  readonly id: number;
  /** Ekran okuyucu tarifi (akis.md bölüm 7). */
  readonly description: string;
  /** Saçın arkası + gövde + nötr iç katman (SVG iç öğeleri). */
  readonly base: string;
  /** Baş katmanı: saç, sakal, başörtüsü (giysilerin üstünde). */
  readonly head: string;
  /** Tutturma çizgileri (çizim birimi). */
  readonly anchors: {
    readonly shoulder: number;
    readonly waist: number;
    readonly knee: number;
    readonly floor: number;
  };
  /** Bölge genişlikleri (çizim birimi). */
  readonly widths: {
    readonly top: number;
    readonly outerwear: number;
    readonly bottom: number;
    readonly onePiece: number;
    readonly shoes: number;
  };
  /** Ayarlar küçük resmi (baş + omuzlar) görünüm kutusu: [x, y, w, h]. */
  readonly bustViewBox: readonly [number, number, number, number];
}

export const AVATAR_CANVAS = { width: 150, height: 300, center: 75, floor: 277 } as const;

/** Nötr iç katman rengi (README 6.15; temadan bağımsız). */
export const AVATAR_UNDERLAYER = '#A3AEB8';

/** Seçim yokken önizlemenin kesik çizgili yer tutucusu (görünüm kutusu 10 2 130 282). */
export const AVATAR_PLACEHOLDER =
  '<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="4 3" stroke-linejoin="round"><ellipse cx="75" cy="43.5" rx="15" ry="18.5"/><path d="M68 62 V70 Q43 71 39 87 L34 151 M82 62 V70 Q107 71 111 87 L116 151 M50 95 L51 157 L58 214 L60 277 M100 95 L99 157 L92 214 L90 277 M71 277 L73 175 L77 175 L79 277"/></g>';

export const AVATAR_ART: readonly AvatarArt[] = [
  {
    id: 1,
    description: 'Erkek avatar 1: açık ten, kısa düz saç, orta beden',
    base: '<path d="M50.5 155 Q49.7 185 57.5 214 L61.5 266 L58.5 277 L71 277 L69.5 266 L71.5 214 Q73.5 185 73.8 173 L73.8 155 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M99.5 155 Q100.3 185 92.5 214 L88.5 266 L91.5 277 L79 277 L80.5 266 L78.5 214 Q76.5 185 76.2 173 L76.2 155 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M41 76 Q35.5 79 35.5 89 L34.5 147 L43.4 148 L48 95 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="38.9" cy="153.5" rx="5" ry="6.7" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M109 76 Q114.5 79 114.5 89 L115.5 147 L106.6 148 L102 95 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="111.1" cy="153.5" rx="5" ry="6.7" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M68 58 L68 70 Q44 71 39 81 L48.5 95 L52 145 L98 145 L101.5 95 L111 81 Q106 71 82 70 L82 58 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="60" cy="45" rx="2.6" ry="4.2" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="90" cy="45" rx="2.6" ry="4.2" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="43.5" rx="15" ry="18.5" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.5" cy="44.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72 38.9 Q69.3 37.9 66.6 39.1" stroke="#4A3426" stroke-width="1.4"/><ellipse cx="80.6" cy="44.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M78 38.9 Q80.7 37.9 83.4 39.1" stroke="#4A3426" stroke-width="1.4"/><path d="M74.4 46.5 Q73.4 49.7 75.8 49.9" stroke="#ae998a" stroke-width="1"/><path d="M71.8 52.8 Q75 54.6 78.2 52.8" stroke="#918073" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M51.5 142 L98.5 142 Q100.5 148 100.5 158 L99.8 175 L77 175 L75 167 L73 175 L50.2 175 L49.5 158 Q49.5 148 51.5 142 Z"/><path d="M59.5 72 L65 71 Q75 88 85 71 L90.5 72 Q104.5 83 101.5 95 L98.3 147 L51.7 147 L48.5 95 Q45.5 83 59.5 72 Z"/></g>',
    head: '<path d="M57.8 44.5 A17.2 20.7 0 1 1 92.2 44.5 L89 40.5 Q79 32 61 38.5 Z" fill="#4A3426" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
    anchors: {
      shoulder: 73,
      waist: 145,
      knee: 214,
      floor: 277,
    },
    widths: {
      top: 84,
      outerwear: 90,
      bottom: 60,
      onePiece: 72,
      shoes: 78,
    },
    bustViewBox: [45, 16, 60, 60],
  },
  {
    id: 2,
    description: 'Erkek avatar 2: çok koyu ten, kısa kıvırcık saç, ince beden',
    base: '<path d="M53.5 154 Q52.7 184 59.4 213 L62.8 266 L59.8 277 L71 277 L69.5 266 L71.5 213 Q73.5 184 73.8 172 L73.8 154 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M96.5 154 Q97.3 184 90.6 213 L87.2 266 L90.2 277 L79 277 L80.5 266 L78.5 213 Q76.5 184 76.2 172 L76.2 154 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M45 75 Q39.5 78 39.5 88 L38.5 146 L46.2 147 L50.5 94 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="42.3" cy="152.5" rx="4.3" ry="5.8" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M105 75 Q110.5 78 110.5 88 L111.5 146 L103.9 147 L99.5 94 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="107.7" cy="152.5" rx="4.3" ry="5.8" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M68.5 57 L68.5 69 Q48 70 43 80 L51 94 L55 144 L95 144 L99 94 L107 80 Q102 70 81.5 69 L81.5 57 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="60.5" cy="44.5" rx="2.6" ry="4.2" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="89.5" cy="44.5" rx="2.6" ry="4.2" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="43" rx="14.5" ry="18" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.6" cy="44" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72.1 38.4 Q69.5 37.4 66.9 38.6" stroke="#1C1815" stroke-width="1.4"/><ellipse cx="80.4" cy="44" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M77.9 38.4 Q80.5 37.4 83.1 38.6" stroke="#1C1815" stroke-width="1.4"/><path d="M74.4 46 Q73.4 49.2 75.8 49.4" stroke="#422a1c" stroke-width="1"/><path d="M71.8 52 Q75 53.8 78.2 52" stroke="#372317" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M54.5 141 L95.5 141 Q97.5 147 97.5 157 L96.8 174 L77 174 L75 166 L73 174 L53.2 174 L52.5 157 Q52.5 147 54.5 141 Z"/><path d="M60 71 L65.5 70 Q75 87 84.5 70 L90 71 Q102 82 99 94 L95.3 146 L54.7 146 L51 94 Q48 82 60 71 Z"/></g>',
    head: '<g><g fill="#1C1815" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M58.5 42 A16.5 20 0 0 1 91.5 42 L88.5 39 Q75 32.2 61.5 39 Z"/><circle cx="59.5" cy="38.7" r="3.6"/><circle cx="61.4" cy="32.4" r="3.6"/><circle cx="64.9" cy="27.3" r="3.6"/><circle cx="69.6" cy="24" r="3.6"/><circle cx="75" cy="22.8" r="3.6"/><circle cx="80.4" cy="24" r="3.6"/><circle cx="85.1" cy="27.3" r="3.6"/><circle cx="88.6" cy="32.4" r="3.6"/><circle cx="90.5" cy="38.7" r="3.6"/></g><g fill="#1C1815"><path d="M58.5 42 A16.5 20 0 0 1 91.5 42 L88.5 39 Q75 32.2 61.5 39 Z"/><circle cx="59.5" cy="38.7" r="3.6"/><circle cx="61.4" cy="32.4" r="3.6"/><circle cx="64.9" cy="27.3" r="3.6"/><circle cx="69.6" cy="24" r="3.6"/><circle cx="75" cy="22.8" r="3.6"/><circle cx="80.4" cy="24" r="3.6"/><circle cx="85.1" cy="27.3" r="3.6"/><circle cx="88.6" cy="32.4" r="3.6"/><circle cx="90.5" cy="38.7" r="3.6"/></g></g>',
    anchors: {
      shoulder: 72,
      waist: 144,
      knee: 213,
      floor: 277,
    },
    widths: {
      top: 76,
      outerwear: 81,
      bottom: 56,
      onePiece: 65,
      shoes: 74,
    },
    bustViewBox: [45, 16, 60, 60],
  },
  {
    id: 3,
    description: 'Erkek avatar 3: buğday ten, saçsız, sakallı, iri beden',
    base: '<path d="M46 155 Q45.2 185 54.7 214 L59.6 266 L56.6 277 L71 277 L69.5 266 L71.5 214 Q73.5 185 73.8 173 L73.8 155 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M104 155 Q104.8 185 95.3 214 L90.4 266 L93.4 277 L79 277 L80.5 266 L78.5 214 Q76.5 185 76.2 173 L76.2 155 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M35 76 Q29.5 79 29.5 89 L28.5 147 L39.6 148 L44.5 95 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="34" cy="153.5" rx="6.2" ry="8.3" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M115 76 Q120.5 79 120.5 89 L121.5 147 L110.5 148 L105.5 95 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="116" cy="153.5" rx="6.2" ry="8.3" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M66.5 58 L66.5 70 Q38 71 33 81 L45 95 L47 145 L103 145 L105 95 L117 81 Q112 71 83.5 70 L83.5 58 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="58.5" cy="44.5" rx="2.6" ry="4.2" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="91.5" cy="44.5" rx="2.6" ry="4.2" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="43" rx="16.5" ry="19" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="68.9" cy="44" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M71.7 38.4 Q68.7 37.4 65.8 38.6" stroke="#7a604b" stroke-width="1.4"/><ellipse cx="81.1" cy="44" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M78.3 38.4 Q81.3 37.4 84.2 38.6" stroke="#7a604b" stroke-width="1.4"/><path d="M74.4 46 Q73.4 49.2 75.8 49.4" stroke="#9f7d62" stroke-width="1"/><path d="M71.8 52.5 Q75 54.3 78.2 52.5" stroke="#856852" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M46.5 142 L103.5 142 Q105 148 105 158 L104.3 175 L77 175 L75 167 L73 175 L45.7 175 L45 158 Q45 148 46.5 142 Z"/><path d="M58 72 L63.5 71 Q75 88 86.5 71 L92 72 Q108 83 105 95 L103.3 147 L46.7 147 L45 95 Q42 83 58 72 Z"/></g>',
    head: '<path d="M58.9 44 Q59.5 67 75 68 Q90.5 67 91.1 44 L88.5 46 Q86.5 50.5 80 49.5 Q75 48.2 70 49.5 Q63.5 50.5 61.5 46 Z" fill="#3B2A20" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M71.6 52.9 Q75 55.1 78.4 52.9" fill="none" stroke="#f8c398" stroke-width="1.6" stroke-linecap="round"/>',
    anchors: {
      shoulder: 73,
      waist: 145,
      knee: 214,
      floor: 277,
    },
    widths: {
      top: 96,
      outerwear: 103,
      bottom: 66,
      onePiece: 83,
      shoes: 82,
    },
    bustViewBox: [45, 15, 60, 60],
  },
  {
    id: 4,
    description: 'Erkek avatar 4: esmer ten, toplanmış saç, ince beden',
    base: '<path d="M53.5 156 Q52.7 186 59.4 214 L62.8 266 L59.8 277 L71 277 L69.5 266 L71.5 214 Q73.5 186 73.8 174 L73.8 156 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M96.5 156 Q97.3 186 90.6 214 L87.2 266 L90.2 277 L79 277 L80.5 266 L78.5 214 Q76.5 186 76.2 174 L76.2 156 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M45 77 Q39.5 80 39.5 90 L38.5 148 L46.2 149 L50.5 96 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="42.3" cy="154.5" rx="4.3" ry="5.8" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M105 77 Q110.5 80 110.5 90 L111.5 148 L103.9 149 L99.5 96 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="107.7" cy="154.5" rx="4.3" ry="5.8" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M68.5 59 L68.5 71 Q48 72 43 82 L51 96 L55 146 L95 146 L99 96 L107 82 Q102 72 81.5 71 L81.5 59 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="60.5" cy="46.5" rx="2.6" ry="4.2" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="89.5" cy="46.5" rx="2.6" ry="4.2" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="45" rx="14.5" ry="18" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.6" cy="46" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72.1 40.4 Q69.5 39.4 66.9 40.6" stroke="#1E1A18" stroke-width="1.4"/><ellipse cx="80.4" cy="46" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M77.9 40.4 Q80.5 39.4 83.1 40.6" stroke="#1E1A18" stroke-width="1.4"/><path d="M74.4 48 Q73.4 51.2 75.8 51.4" stroke="#875e44" stroke-width="1"/><path d="M71.8 54 Q75 55.8 78.2 54" stroke="#704f38" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M54.5 143 L95.5 143 Q97.5 149 97.5 159 L96.8 176 L77 176 L75 168 L73 176 L53.2 176 L52.5 159 Q52.5 149 54.5 143 Z"/><path d="M60 73 L65.5 72 Q75 89 84.5 72 L90 73 Q102 84 99 96 L95.3 148 L54.7 148 L51 96 Q48 84 60 73 Z"/></g>',
    head: '<circle cx="75" cy="22.5" r="6.8" fill="#1E1A18" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M59.3 45 A15.7 19.2 0 0 1 90.7 45 L88.5 41 Q75 33.5 61.5 41 Z" fill="#1E1A18" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M71 26.4 H79" stroke="#423935" stroke-width="1.4"/>',
    anchors: {
      shoulder: 74,
      waist: 146,
      knee: 214,
      floor: 277,
    },
    widths: {
      top: 76,
      outerwear: 81,
      bottom: 56,
      onePiece: 65,
      shoes: 74,
    },
    bustViewBox: [45, 18, 60, 60],
  },
  {
    id: 5,
    description: 'Erkek avatar 5: açık ten, kısa saç, kır saçlı, iri beden',
    base: '<path d="M46 156 Q45.2 186 54.7 214 L59.6 266 L56.6 277 L71 277 L69.5 266 L71.5 214 Q73.5 186 73.8 174 L73.8 156 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M104 156 Q104.8 186 95.3 214 L90.4 266 L93.4 277 L79 277 L80.5 266 L78.5 214 Q76.5 186 76.2 174 L76.2 156 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M35 77 Q29.5 80 29.5 90 L28.5 148 L39.6 149 L44.5 96 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="34" cy="154.5" rx="6.2" ry="8.3" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M115 77 Q120.5 80 120.5 90 L121.5 148 L110.5 149 L105.5 96 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="116" cy="154.5" rx="6.2" ry="8.3" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M66.5 59 L66.5 71 Q38 72 33 82 L45 96 L47 146 L103 146 L105 96 L117 82 Q112 72 83.5 71 L83.5 59 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="58.5" cy="45.5" rx="2.6" ry="4.2" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="91.5" cy="45.5" rx="2.6" ry="4.2" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="44" rx="16.5" ry="19" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="68.9" cy="45" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M71.7 39.4 Q68.7 38.4 65.8 39.6" stroke="#827f7a" stroke-width="1.4"/><ellipse cx="81.1" cy="45" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M78.3 39.4 Q81.3 38.4 84.2 39.6" stroke="#827f7a" stroke-width="1.4"/><path d="M74.4 47 Q73.4 50.2 75.8 50.4" stroke="#ae998a" stroke-width="1"/><path d="M71.8 53.5 Q75 55.3 78.2 53.5" stroke="#918073" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M46.5 143 L103.5 143 Q105 149 105 159 L104.3 176 L77 176 L75 168 L73 176 L45.7 176 L45 159 Q45 149 46.5 143 Z"/><path d="M58 73 L63.5 72 Q75 89 86.5 72 L92 73 Q108 84 105 96 L103.3 148 L46.7 148 L45 96 Q42 84 58 73 Z"/></g>',
    head: '<path d="M56.9 44 A18.1 20.6 0 0 1 93.1 44 L90.5 39 Q75 27.7 59.5 39 Z" fill="#B9B5AE" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
    anchors: {
      shoulder: 74,
      waist: 146,
      knee: 214,
      floor: 277,
    },
    widths: {
      top: 96,
      outerwear: 103,
      bottom: 66,
      onePiece: 83,
      shoes: 82,
    },
    bustViewBox: [45, 16, 60, 60],
  },
  {
    id: 6,
    description: 'Erkek avatar 6: esmer ten, dalgalı saç, orta beden',
    base: '<ellipse cx="75" cy="44.5" rx="19.5" ry="21.5" fill="#3A2A20" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M50.5 154 Q49.7 184 57.5 213 L61.5 266 L58.5 277 L71 277 L69.5 266 L71.5 213 Q73.5 184 73.8 172 L73.8 154 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M99.5 154 Q100.3 184 92.5 213 L88.5 266 L91.5 277 L79 277 L80.5 266 L78.5 213 Q76.5 184 76.2 172 L76.2 154 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M41 75 Q35.5 78 35.5 88 L34.5 146 L43.4 147 L48 94 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="38.9" cy="152.5" rx="5" ry="6.7" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M109 75 Q114.5 78 114.5 88 L115.5 146 L106.6 147 L102 94 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="111.1" cy="152.5" rx="5" ry="6.7" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M68 57 L68 69 Q44 70 39 80 L48.5 94 L52 144 L98 144 L101.5 94 L111 80 Q106 70 82 69 L82 57 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="60" cy="44" rx="2.6" ry="4.2" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="90" cy="44" rx="2.6" ry="4.2" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="42.5" rx="15" ry="18.5" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.5" cy="43.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72 37.9 Q69.3 36.9 66.6 38.1" stroke="#3A2A20" stroke-width="1.4"/><ellipse cx="80.6" cy="43.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M78 37.9 Q80.7 36.9 83.4 38.1" stroke="#3A2A20" stroke-width="1.4"/><path d="M74.4 45.5 Q73.4 48.7 75.8 48.9" stroke="#875e44" stroke-width="1"/><path d="M71.8 51.8 Q75 53.6 78.2 51.8" stroke="#704f38" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M51.5 141 L98.5 141 Q100.5 147 100.5 157 L99.8 174 L77 174 L75 166 L73 174 L50.2 174 L49.5 157 Q49.5 147 51.5 141 Z"/><path d="M59.5 71 L65 70 Q75 87 85 70 L90.5 71 Q104.5 82 101.5 94 L98.3 146 L51.7 146 L48.5 94 Q45.5 82 59.5 71 Z"/></g>',
    head: '<path d="M56.5 49.5 Q54 20 75 20 Q96 20 93.5 49.5 L89.5 44.5 Q89 36.5 81 32.3 Q75 37 70 31.4 Q61 36.5 60.5 44.5 Z" fill="#3A2A20" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
    anchors: {
      shoulder: 72,
      waist: 144,
      knee: 213,
      floor: 277,
    },
    widths: {
      top: 84,
      outerwear: 90,
      bottom: 60,
      onePiece: 72,
      shoes: 78,
    },
    bustViewBox: [45, 15, 60, 60],
  },
  {
    id: 7,
    description: 'Erkek avatar 7: koyu ten, kısa saç, sakallı, iri beden',
    base: '<path d="M46 154 Q45.2 184 54.7 213 L59.6 266 L56.6 277 L71 277 L69.5 266 L71.5 213 Q73.5 184 73.8 172 L73.8 154 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M104 154 Q104.8 184 95.3 213 L90.4 266 L93.4 277 L79 277 L80.5 266 L78.5 213 Q76.5 184 76.2 172 L76.2 154 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M35 75 Q29.5 78 29.5 88 L28.5 146 L39.6 147 L44.5 94 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="34" cy="152.5" rx="6.2" ry="8.3" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M115 75 Q120.5 78 120.5 88 L121.5 146 L110.5 147 L105.5 94 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="116" cy="152.5" rx="6.2" ry="8.3" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M66.5 57 L66.5 69 Q38 70 33 80 L45 94 L47 144 L103 144 L105 94 L117 80 Q112 70 83.5 69 L83.5 57 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="58.5" cy="43.5" rx="2.6" ry="4.2" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="91.5" cy="43.5" rx="2.6" ry="4.2" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="42" rx="16.5" ry="19" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="68.9" cy="43" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M71.7 37.4 Q68.7 36.4 65.8 37.6" stroke="#1C1815" stroke-width="1.4"/><ellipse cx="81.1" cy="43" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M78.3 37.4 Q81.3 36.4 84.2 37.6" stroke="#1C1815" stroke-width="1.4"/><path d="M74.4 45 Q73.4 48.2 75.8 48.4" stroke="#63412a" stroke-width="1"/><path d="M71.8 51.5 Q75 53.3 78.2 51.5" stroke="#533623" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M46.5 141 L103.5 141 Q105 147 105 157 L104.3 174 L77 174 L75 166 L73 174 L45.7 174 L45 157 Q45 147 46.5 141 Z"/><path d="M58 71 L63.5 70 Q75 87 86.5 70 L92 71 Q108 82 105 94 L103.3 146 L46.7 146 L45 94 Q42 82 58 71 Z"/></g>',
    head: '<path d="M58.9 43 Q59.5 66 75 67 Q90.5 66 91.1 43 L88.5 45 Q86.5 49.5 80 48.5 Q75 47.2 70 48.5 Q63.5 49.5 61.5 45 Z" fill="#1C1815" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M71.6 51.9 Q75 54.1 78.4 51.9" fill="none" stroke="#9b6542" stroke-width="1.6" stroke-linecap="round"/><path d="M57.7 41 A17.3 19.8 0 0 1 92.3 41 L90.5 37 Q75 27.9 59.5 37 Z" fill="#1C1815" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" opacity=".94"/>',
    anchors: {
      shoulder: 72,
      waist: 144,
      knee: 213,
      floor: 277,
    },
    widths: {
      top: 96,
      outerwear: 103,
      bottom: 66,
      onePiece: 83,
      shoes: 82,
    },
    bustViewBox: [45, 14, 60, 60],
  },
  {
    id: 8,
    description: 'Erkek avatar 8: açık ten, kısa kızıl saç, ince beden',
    base: '<path d="M53.5 155 Q52.7 185 59.4 214 L62.8 266 L59.8 277 L71 277 L69.5 266 L71.5 214 Q73.5 185 73.8 173 L73.8 155 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M96.5 155 Q97.3 185 90.6 214 L87.2 266 L90.2 277 L79 277 L80.5 266 L78.5 214 Q76.5 185 76.2 173 L76.2 155 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M45 76 Q39.5 79 39.5 89 L38.5 147 L46.2 148 L50.5 95 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="42.3" cy="153.5" rx="4.3" ry="5.8" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M105 76 Q110.5 79 110.5 89 L111.5 147 L103.9 148 L99.5 95 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="107.7" cy="153.5" rx="4.3" ry="5.8" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M68.5 58 L68.5 70 Q48 71 43 81 L51 95 L55 145 L95 145 L99 95 L107 81 Q102 71 81.5 70 L81.5 58 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="60.5" cy="45.5" rx="2.6" ry="4.2" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="89.5" cy="45.5" rx="2.6" ry="4.2" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="44" rx="14.5" ry="18" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.6" cy="45" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72.1 39.4 Q69.5 38.4 66.9 39.6" stroke="#A8502E" stroke-width="1.4"/><ellipse cx="80.4" cy="45" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M77.9 39.4 Q80.5 38.4 83.1 39.6" stroke="#A8502E" stroke-width="1.4"/><path d="M74.4 47 Q73.4 50.2 75.8 50.4" stroke="#ae998a" stroke-width="1"/><path d="M71.8 53 Q75 54.8 78.2 53" stroke="#918073" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M54.5 142 L95.5 142 Q97.5 148 97.5 158 L96.8 175 L77 175 L75 167 L73 175 L53.2 175 L52.5 158 Q52.5 148 54.5 142 Z"/><path d="M60 72 L65.5 71 Q75 88 84.5 71 L90 72 Q102 83 99 95 L95.3 147 L54.7 147 L51 95 Q48 83 60 72 Z"/></g>',
    head: '<path d="M58.1 45 A16.9 20.4 0 1 1 91.9 45 L88.5 38 Q68 35 61.5 42 Z" fill="#A8502E" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><ellipse cx="72" cy="25.5" rx="10" ry="4.2" transform="rotate(-12 72 25.5)" fill="#A8502E" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M80 26.5 Q79 30 81 33" fill="none" stroke="#763820" stroke-width="1"/>',
    anchors: {
      shoulder: 73,
      waist: 145,
      knee: 214,
      floor: 277,
    },
    widths: {
      top: 76,
      outerwear: 81,
      bottom: 56,
      onePiece: 65,
      shoes: 74,
    },
    bustViewBox: [45, 17, 60, 60],
  },
  {
    id: 9,
    description: 'Erkek avatar 9: buğday ten, uzun düz saç, orta beden',
    base: '<path d="M56 41.5 L55 82 Q75 86 95 82 L94 41.5 Z" fill="#2E241D" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M50.5 156 Q49.7 186 57.5 214 L61.5 266 L58.5 277 L71 277 L69.5 266 L71.5 214 Q73.5 186 73.8 174 L73.8 156 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M99.5 156 Q100.3 186 92.5 214 L88.5 266 L91.5 277 L79 277 L80.5 266 L78.5 214 Q76.5 186 76.2 174 L76.2 156 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M41 77 Q35.5 80 35.5 90 L34.5 148 L43.4 149 L48 96 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="38.9" cy="154.5" rx="5" ry="6.7" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M109 77 Q114.5 80 114.5 90 L115.5 148 L106.6 149 L102 96 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="111.1" cy="154.5" rx="5" ry="6.7" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M68 59 L68 71 Q44 72 39 82 L48.5 96 L52 146 L98 146 L101.5 96 L111 82 Q106 72 82 71 L82 59 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="60" cy="46" rx="2.6" ry="4.2" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="90" cy="46" rx="2.6" ry="4.2" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="44.5" rx="15" ry="18.5" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.5" cy="45.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72 39.9 Q69.3 38.9 66.6 40.1" stroke="#2E241D" stroke-width="1.4"/><ellipse cx="80.6" cy="45.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M78 39.9 Q80.7 38.9 83.4 40.1" stroke="#2E241D" stroke-width="1.4"/><path d="M74.4 47.5 Q73.4 50.7 75.8 50.9" stroke="#9f7d62" stroke-width="1"/><path d="M71.8 53.8 Q75 55.6 78.2 53.8" stroke="#856852" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M51.5 143 L98.5 143 Q100.5 149 100.5 159 L99.8 176 L77 176 L75 168 L73 176 L50.2 176 L49.5 159 Q49.5 149 51.5 143 Z"/><path d="M59.5 73 L65 72 Q75 89 85 72 L90.5 73 Q104.5 84 101.5 96 L98.3 148 L51.7 148 L48.5 96 Q45.5 84 59.5 73 Z"/></g>',
    head: '<path d="M57.9 48.5 A17.4 20.9 0 1 1 92.1 48.5 L89 44.5 Q77 32.3 61 44.5 Z" fill="#2E241D" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M57.5 40.5 Q55 55.6 55.5 70 L55 83 Q56.5 87 64 86 L63.5 71 Q61.5 51.9 61 43.5 Z" fill="#2E241D" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M92.5 40.5 Q95 55.6 94.5 70 L95 83 Q93.5 87 86 86 L86.5 71 Q88.5 51.9 89 43.5 Z" fill="#2E241D" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
    anchors: {
      shoulder: 74,
      waist: 146,
      knee: 214,
      floor: 277,
    },
    widths: {
      top: 84,
      outerwear: 90,
      bottom: 60,
      onePiece: 72,
      shoes: 78,
    },
    bustViewBox: [45, 17, 60, 60],
  },
  {
    id: 10,
    description: 'Erkek avatar 10: çok koyu ten, gür kıvırcık saç, orta beden',
    base: '<g><g fill="#1C1815" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><ellipse cx="75" cy="38.5" rx="22" ry="23.5"/><circle cx="55.9" cy="50.3" r="5"/><circle cx="53.1" cy="41" r="5"/><circle cx="54.1" cy="31.2" r="5"/><circle cx="58.7" cy="22.8" r="5"/><circle cx="66.1" cy="17" r="5"/><circle cx="75" cy="15" r="5"/><circle cx="83.9" cy="17" r="5"/><circle cx="91.3" cy="22.8" r="5"/><circle cx="95.9" cy="31.2" r="5"/><circle cx="96.9" cy="41" r="5"/><circle cx="94.1" cy="50.2" r="5"/></g><g fill="#1C1815"><ellipse cx="75" cy="38.5" rx="22" ry="23.5"/><circle cx="55.9" cy="50.3" r="5"/><circle cx="53.1" cy="41" r="5"/><circle cx="54.1" cy="31.2" r="5"/><circle cx="58.7" cy="22.8" r="5"/><circle cx="66.1" cy="17" r="5"/><circle cx="75" cy="15" r="5"/><circle cx="83.9" cy="17" r="5"/><circle cx="91.3" cy="22.8" r="5"/><circle cx="95.9" cy="31.2" r="5"/><circle cx="96.9" cy="41" r="5"/><circle cx="94.1" cy="50.2" r="5"/></g></g><path d="M50.5 154 Q49.7 184 57.5 213 L61.5 266 L58.5 277 L71 277 L69.5 266 L71.5 213 Q73.5 184 73.8 172 L73.8 154 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M99.5 154 Q100.3 184 92.5 213 L88.5 266 L91.5 277 L79 277 L80.5 266 L78.5 213 Q76.5 184 76.2 172 L76.2 154 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M41 74 Q35.5 77 35.5 87 L34.5 146 L43.4 147 L48 93 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="38.9" cy="152.5" rx="5" ry="6.7" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M109 74 Q114.5 77 114.5 87 L115.5 146 L106.6 147 L102 93 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="111.1" cy="152.5" rx="5" ry="6.7" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M68 56 L68 68 Q44 69 39 79 L48.5 93 L52 144 L98 144 L101.5 93 L111 79 Q106 69 82 68 L82 56 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="60" cy="43" rx="2.6" ry="4.2" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="90" cy="43" rx="2.6" ry="4.2" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="41.5" rx="15" ry="18.5" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.5" cy="42.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72 36.9 Q69.3 35.9 66.6 37.1" stroke="#1C1815" stroke-width="1.4"/><ellipse cx="80.6" cy="42.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M78 36.9 Q80.7 35.9 83.4 37.1" stroke="#1C1815" stroke-width="1.4"/><path d="M74.4 44.5 Q73.4 47.7 75.8 47.9" stroke="#422a1c" stroke-width="1"/><path d="M71.8 50.8 Q75 52.6 78.2 50.8" stroke="#372317" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M51.5 141 L98.5 141 Q100.5 147 100.5 157 L99.8 174 L77 174 L75 166 L73 174 L50.2 174 L49.5 157 Q49.5 147 51.5 141 Z"/><path d="M59.5 70 L65 69 Q75 86 85 69 L90.5 70 Q104.5 81 101.5 93 L98.3 146 L51.7 146 L48.5 93 Q45.5 81 59.5 70 Z"/></g>',
    head: '<path d="M59.1 39.5 A16 19.5 0 0 1 90.9 39.5 L89 37.5 Q75 30 61 37.5 Z" fill="#1C1815" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
    anchors: {
      shoulder: 71,
      waist: 144,
      knee: 213,
      floor: 277,
    },
    widths: {
      top: 84,
      outerwear: 90,
      bottom: 60,
      onePiece: 72,
      shoes: 78,
    },
    bustViewBox: [45, 14, 60, 60],
  },
  {
    id: 11,
    description: 'Kadın avatar 1: açık ten, uzun düz sarı saç, ince beden',
    base: '<path d="M57.5 44 L55.5 101 Q75 105 94.5 101 L92.5 44 Z" fill="#CFA862" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M52.5 150 Q51.7 180 58.7 211 L62.3 266 L59.3 277 L71 277 L69.5 266 L71.5 211 Q73.5 180 73.8 168 L73.8 150 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M97.5 150 Q98.3 180 91.3 211 L87.7 266 L90.7 277 L79 277 L80.5 266 L78.5 211 Q76.5 180 76.2 168 L76.2 150 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M47 78 Q41.5 81 41.5 91 L40.5 142 L47.3 143 L51.5 97 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="43.9" cy="148.5" rx="3.8" ry="5.1" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M103 78 Q108.5 81 108.5 91 L109.5 142 L102.7 143 L98.5 97 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="106.1" cy="148.5" rx="3.8" ry="5.1" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M69.5 60 L69.5 72 Q50 73 45 83 L52 97 L58 140 L92 140 L98 97 L105 83 Q100 73 80.5 72 L80.5 60 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="61.5" cy="48.5" rx="2.6" ry="4.2" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="88.5" cy="48.5" rx="2.6" ry="4.2" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="47" rx="13.5" ry="17" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="70" cy="48" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72.3 42.4 Q69.9 41.4 67.4 42.6" stroke="#CFA862" stroke-width="1.4"/><ellipse cx="80" cy="48" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M77.7 42.4 Q80.1 41.4 82.6 42.6" stroke="#CFA862" stroke-width="1.4"/><path d="M74.4 50 Q73.4 53.2 75.8 53.4" stroke="#ae998a" stroke-width="1"/><path d="M71.8 55.5 Q75 57.3 78.2 55.5" stroke="#918073" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M57.5 137 L92.5 137 Q98.5 143 98.5 153 L97.8 170 L77 170 L75 162 L73 170 L52.2 170 L51.5 153 Q51.5 143 57.5 137 Z"/><path d="M61 74 L66.5 73 Q75 90 83.5 73 L89 74 Q101 85 98 97 L92.3 142 L57.7 142 L52 97 Q49 85 61 74 Z"/></g>',
    head: '<path d="M59.4 51 A15.9 19.4 0 1 1 90.6 51 L87.5 48 Q74 35.1 62.5 48 Z" fill="#CFA862" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M59 43 Q56.5 57.2 57 71 L56.5 100 Q58 104 65.5 103 L65 72 Q63 53.8 62.5 46 Z" fill="#CFA862" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M91 43 Q93.5 57.2 93 71 L93.5 100 Q92 104 84.5 103 L85 72 Q87 53.8 87.5 46 Z" fill="#CFA862" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
    anchors: {
      shoulder: 75,
      waist: 140,
      knee: 211,
      floor: 277,
    },
    widths: {
      top: 72,
      outerwear: 77,
      bottom: 58,
      onePiece: 62,
      shoes: 70,
    },
    bustViewBox: [45, 21, 60, 60],
  },
  {
    id: 12,
    description: 'Kadın avatar 2: koyu ten, kısa kıvırcık saç, orta beden',
    base: '<g><g fill="#1C1815" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><circle cx="60.3" cy="57.8" r="4.4"/><circle cx="58.1" cy="50.4" r="4.4"/><circle cx="58.8" cy="42.8" r="4.4"/><circle cx="62.4" cy="36.1" r="4.4"/><circle cx="68.1" cy="31.6" r="4.4"/><circle cx="75" cy="30" r="4.4"/><circle cx="81.9" cy="31.6" r="4.4"/><circle cx="87.6" cy="36.1" r="4.4"/><circle cx="91.2" cy="42.8" r="4.4"/><circle cx="91.9" cy="50.4" r="4.4"/><circle cx="89.7" cy="57.7" r="4.4"/></g><g fill="#1C1815"><circle cx="60.3" cy="57.8" r="4.4"/><circle cx="58.1" cy="50.4" r="4.4"/><circle cx="58.8" cy="42.8" r="4.4"/><circle cx="62.4" cy="36.1" r="4.4"/><circle cx="68.1" cy="31.6" r="4.4"/><circle cx="75" cy="30" r="4.4"/><circle cx="81.9" cy="31.6" r="4.4"/><circle cx="87.6" cy="36.1" r="4.4"/><circle cx="91.2" cy="42.8" r="4.4"/><circle cx="91.9" cy="50.4" r="4.4"/><circle cx="89.7" cy="57.7" r="4.4"/></g></g><path d="M48.5 151 Q47.7 181 56.3 212 L60.7 266 L57.7 277 L71 277 L69.5 266 L71.5 212 Q73.5 181 73.8 169 L73.8 151 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M101.5 151 Q102.3 181 93.7 212 L89.3 266 L92.3 277 L79 277 L80.5 266 L78.5 212 Q76.5 181 76.2 169 L76.2 151 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M43 79 Q37.5 82 37.5 92 L36.5 143 L44.6 144 L49 98 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="40.5" cy="149.5" rx="4.6" ry="6.1" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M107 79 Q112.5 82 112.5 92 L113.5 143 L105.4 144 L101 98 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="109.5" cy="149.5" rx="4.6" ry="6.1" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M69 61 L69 73 Q46 74 41 84 L49.5 98 L55 141 L95 141 L100.5 98 L109 84 Q104 74 81 73 L81 61 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="61" cy="49" rx="2.6" ry="4.2" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="89" cy="49" rx="2.6" ry="4.2" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="47.5" rx="14" ry="17.5" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.8" cy="48.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72.2 42.9 Q69.7 41.9 67.2 43.1" stroke="#1C1815" stroke-width="1.4"/><ellipse cx="80.2" cy="48.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M77.8 42.9 Q80.3 41.9 82.8 43.1" stroke="#1C1815" stroke-width="1.4"/><path d="M74.4 50.5 Q73.4 53.7 75.8 53.9" stroke="#63412a" stroke-width="1"/><path d="M71.8 56.3 Q75 58.1 78.2 56.3" stroke="#533623" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M54.5 138 L95.5 138 Q102.5 144 102.5 154 L101.8 171 L77 171 L75 163 L73 171 L48.2 171 L47.5 154 Q47.5 144 54.5 138 Z"/><path d="M60.5 75 L66 74 Q75 91 84 74 L89.5 75 Q103.5 86 100.5 98 L95.3 143 L54.7 143 L49.5 98 Q46.5 86 60.5 75 Z"/></g>',
    head: '<g><g fill="#1C1815" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M58.5 47.5 A16.5 20 0 0 1 91.5 47.5 L88 44.5 Q75 37.9 62 44.5 Z"/><circle cx="59.5" cy="41.5" r="4"/><circle cx="62.7" cy="34.1" r="4"/><circle cx="68.2" cy="29" r="4"/><circle cx="75" cy="27.2" r="4"/><circle cx="81.8" cy="29" r="4"/><circle cx="87.3" cy="34.1" r="4"/><circle cx="90.5" cy="41.5" r="4"/></g><g fill="#1C1815"><path d="M58.5 47.5 A16.5 20 0 0 1 91.5 47.5 L88 44.5 Q75 37.9 62 44.5 Z"/><circle cx="59.5" cy="41.5" r="4"/><circle cx="62.7" cy="34.1" r="4"/><circle cx="68.2" cy="29" r="4"/><circle cx="75" cy="27.2" r="4"/><circle cx="81.8" cy="29" r="4"/><circle cx="87.3" cy="34.1" r="4"/><circle cx="90.5" cy="41.5" r="4"/></g></g>',
    anchors: {
      shoulder: 76,
      waist: 141,
      knee: 212,
      floor: 277,
    },
    widths: {
      top: 80,
      outerwear: 86,
      bottom: 62,
      onePiece: 69,
      shoes: 74,
    },
    bustViewBox: [45, 21, 60, 60],
  },
  {
    id: 13,
    description: 'Kadın avatar 3: buğday ten, uzun kıvırcık saç, orta beden',
    base: '<g><g fill="#5A3B26" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M53 41.5 L51 98 Q75 104 99 98 L97 41.5 Z"/><circle cx="51.7" cy="43.5" r="5"/><circle cx="50.2" cy="50.5" r="5"/><circle cx="51.7" cy="57.5" r="5"/><circle cx="50.2" cy="64.5" r="5"/><circle cx="51.7" cy="71.5" r="5"/><circle cx="50.2" cy="78.5" r="5"/><circle cx="51.7" cy="85.5" r="5"/><circle cx="50.2" cy="92.5" r="5"/><circle cx="98.3" cy="43.5" r="5"/><circle cx="99.8" cy="50.5" r="5"/><circle cx="98.3" cy="57.5" r="5"/><circle cx="99.8" cy="64.5" r="5"/><circle cx="98.3" cy="71.5" r="5"/><circle cx="99.8" cy="78.5" r="5"/><circle cx="98.3" cy="85.5" r="5"/><circle cx="99.8" cy="92.5" r="5"/></g><g fill="#5A3B26"><path d="M53 41.5 L51 98 Q75 104 99 98 L97 41.5 Z"/><circle cx="51.7" cy="43.5" r="5"/><circle cx="50.2" cy="50.5" r="5"/><circle cx="51.7" cy="57.5" r="5"/><circle cx="50.2" cy="64.5" r="5"/><circle cx="51.7" cy="71.5" r="5"/><circle cx="50.2" cy="78.5" r="5"/><circle cx="51.7" cy="85.5" r="5"/><circle cx="50.2" cy="92.5" r="5"/><circle cx="98.3" cy="43.5" r="5"/><circle cx="99.8" cy="50.5" r="5"/><circle cx="98.3" cy="57.5" r="5"/><circle cx="99.8" cy="64.5" r="5"/><circle cx="98.3" cy="71.5" r="5"/><circle cx="99.8" cy="78.5" r="5"/><circle cx="98.3" cy="85.5" r="5"/><circle cx="99.8" cy="92.5" r="5"/></g></g><path d="M48.5 151 Q47.7 181 56.3 212 L60.7 266 L57.7 277 L71 277 L69.5 266 L71.5 212 Q73.5 181 73.8 169 L73.8 151 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M101.5 151 Q102.3 181 93.7 212 L89.3 266 L92.3 277 L79 277 L80.5 266 L78.5 212 Q76.5 181 76.2 169 L76.2 151 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M43 79 Q37.5 82 37.5 92 L36.5 143 L44.6 144 L49 98 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="40.5" cy="149.5" rx="4.6" ry="6.1" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M107 79 Q112.5 82 112.5 92 L113.5 143 L105.4 144 L101 98 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="109.5" cy="149.5" rx="4.6" ry="6.1" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M69 61 L69 73 Q46 74 41 84 L49.5 98 L55 141 L95 141 L100.5 98 L109 84 Q104 74 81 73 L81 61 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="61" cy="49" rx="2.6" ry="4.2" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="89" cy="49" rx="2.6" ry="4.2" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="47.5" rx="14" ry="17.5" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.8" cy="48.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72.2 42.9 Q69.7 41.9 67.2 43.1" stroke="#5A3B26" stroke-width="1.4"/><ellipse cx="80.2" cy="48.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M77.8 42.9 Q80.3 41.9 82.8 43.1" stroke="#5A3B26" stroke-width="1.4"/><path d="M74.4 50.5 Q73.4 53.7 75.8 53.9" stroke="#9f7d62" stroke-width="1"/><path d="M71.8 56.3 Q75 58.1 78.2 56.3" stroke="#856852" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M54.5 138 L95.5 138 Q102.5 144 102.5 154 L101.8 171 L77 171 L75 163 L73 171 L48.2 171 L47.5 154 Q47.5 144 54.5 138 Z"/><path d="M60.5 75 L66 74 Q75 91 84 74 L89.5 75 Q103.5 86 100.5 98 L95.3 143 L54.7 143 L49.5 98 Q46.5 86 60.5 75 Z"/></g>',
    head: '<g><g fill="#5A3B26" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M58.1 49.5 A17 20.5 0 1 1 91.9 49.5 L88 45.5 Q78 37.9 62 45.5 Z"/><circle cx="58.7" cy="42" r="4"/><circle cx="60.6" cy="35.6" r="4"/><circle cx="64.3" cy="30.3" r="4"/><circle cx="69.3" cy="26.8" r="4"/><circle cx="75" cy="25.6" r="4"/><circle cx="80.7" cy="26.8" r="4"/><circle cx="85.7" cy="30.3" r="4"/><circle cx="89.4" cy="35.5" r="4"/><circle cx="91.3" cy="42" r="4"/><circle cx="59.5" cy="45.5" r="4.4"/><circle cx="57.7" cy="52" r="4.4"/><circle cx="58.3" cy="58.5" r="4.4"/><circle cx="56.5" cy="65" r="4.4"/><circle cx="57.1" cy="71.5" r="4.4"/><circle cx="55.3" cy="78" r="4.4"/><circle cx="56.5" cy="84.5" r="4.4"/><circle cx="55.3" cy="91" r="4.4"/><circle cx="56.5" cy="97.5" r="4.4"/><circle cx="90.5" cy="45.5" r="4.4"/><circle cx="92.3" cy="52" r="4.4"/><circle cx="91.7" cy="58.5" r="4.4"/><circle cx="93.5" cy="65" r="4.4"/><circle cx="92.9" cy="71.5" r="4.4"/><circle cx="94.7" cy="78" r="4.4"/><circle cx="93.5" cy="84.5" r="4.4"/><circle cx="94.7" cy="91" r="4.4"/><circle cx="93.5" cy="97.5" r="4.4"/></g><g fill="#5A3B26"><path d="M58.1 49.5 A17 20.5 0 1 1 91.9 49.5 L88 45.5 Q78 37.9 62 45.5 Z"/><circle cx="58.7" cy="42" r="4"/><circle cx="60.6" cy="35.6" r="4"/><circle cx="64.3" cy="30.3" r="4"/><circle cx="69.3" cy="26.8" r="4"/><circle cx="75" cy="25.6" r="4"/><circle cx="80.7" cy="26.8" r="4"/><circle cx="85.7" cy="30.3" r="4"/><circle cx="89.4" cy="35.5" r="4"/><circle cx="91.3" cy="42" r="4"/><circle cx="59.5" cy="45.5" r="4.4"/><circle cx="57.7" cy="52" r="4.4"/><circle cx="58.3" cy="58.5" r="4.4"/><circle cx="56.5" cy="65" r="4.4"/><circle cx="57.1" cy="71.5" r="4.4"/><circle cx="55.3" cy="78" r="4.4"/><circle cx="56.5" cy="84.5" r="4.4"/><circle cx="55.3" cy="91" r="4.4"/><circle cx="56.5" cy="97.5" r="4.4"/><circle cx="90.5" cy="45.5" r="4.4"/><circle cx="92.3" cy="52" r="4.4"/><circle cx="91.7" cy="58.5" r="4.4"/><circle cx="93.5" cy="65" r="4.4"/><circle cx="92.9" cy="71.5" r="4.4"/><circle cx="94.7" cy="78" r="4.4"/><circle cx="93.5" cy="84.5" r="4.4"/><circle cx="94.7" cy="91" r="4.4"/><circle cx="93.5" cy="97.5" r="4.4"/></g></g>',
    anchors: {
      shoulder: 76,
      waist: 141,
      knee: 212,
      floor: 277,
    },
    widths: {
      top: 80,
      outerwear: 86,
      bottom: 62,
      onePiece: 69,
      shoes: 74,
    },
    bustViewBox: [45, 21, 60, 60],
  },
  {
    id: 14,
    description: 'Kadın avatar 4: esmer ten, toplanmış saç, orta beden',
    base: '<path d="M85 33 Q103 35 98 56.5 Q95 75 98 87 Q90 79 90 54.5 Q91 44.5 85 37 Z" fill="#2B211B" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M48.5 152 Q47.7 182 56.3 212 L60.7 266 L57.7 277 L71 277 L69.5 266 L71.5 212 Q73.5 182 73.8 170 L73.8 152 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M101.5 152 Q102.3 182 93.7 212 L89.3 266 L92.3 277 L79 277 L80.5 266 L78.5 212 Q76.5 182 76.2 170 L76.2 152 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M43 80 Q37.5 83 37.5 93 L36.5 144 L44.6 145 L49 99 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="40.5" cy="150.5" rx="4.6" ry="6.1" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M107 80 Q112.5 83 112.5 93 L113.5 144 L105.4 145 L101 99 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="109.5" cy="150.5" rx="4.6" ry="6.1" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M69 62 L69 74 Q46 75 41 85 L49.5 99 L55 142 L95 142 L100.5 99 L109 85 Q104 75 81 74 L81 62 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="61" cy="50" rx="2.6" ry="4.2" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="89" cy="50" rx="2.6" ry="4.2" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="48.5" rx="14" ry="17.5" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.8" cy="49.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72.2 43.9 Q69.7 42.9 67.2 44.1" stroke="#2B211B" stroke-width="1.4"/><ellipse cx="80.2" cy="49.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M77.8 43.9 Q80.3 42.9 82.8 44.1" stroke="#2B211B" stroke-width="1.4"/><path d="M74.4 51.5 Q73.4 54.7 75.8 54.9" stroke="#875e44" stroke-width="1"/><path d="M71.8 57.3 Q75 59.1 78.2 57.3" stroke="#704f38" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M54.5 139 L95.5 139 Q102.5 145 102.5 155 L101.8 172 L77 172 L75 164 L73 172 L48.2 172 L47.5 155 Q47.5 145 54.5 139 Z"/><path d="M60.5 76 L66 75 Q75 92 84 75 L89.5 76 Q103.5 87 100.5 99 L95.3 144 L54.7 144 L49.5 99 Q46.5 87 60.5 76 Z"/></g>',
    head: '<path d="M59.6 48.5 A15.4 18.9 0 0 1 90.4 48.5 L88 44.5 Q72 37.7 62 44.5 Z" fill="#2B211B" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><circle cx="87.5" cy="35" r="2.2" fill="#C0453A" stroke="currentColor" stroke-width="1"/>',
    anchors: {
      shoulder: 77,
      waist: 142,
      knee: 212,
      floor: 277,
    },
    widths: {
      top: 80,
      outerwear: 86,
      bottom: 62,
      onePiece: 69,
      shoes: 74,
    },
    bustViewBox: [45, 22, 60, 60],
  },
  {
    id: 15,
    description: 'Kadın avatar 5: buğday ten, başörtülü, dolgun beden',
    base: '<path d="M44.5 151 Q43.7 181 53.8 212 L59 266 L56 277 L71 277 L69.5 266 L71.5 212 Q73.5 181 73.8 169 L73.8 151 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M105.5 151 Q106.3 181 96.2 212 L91 266 L94 277 L79 277 L80.5 266 L78.5 212 Q76.5 181 76.2 169 L76.2 151 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M37 79 Q31.5 82 31.5 92 L30.5 143 L40.7 144 L45.5 98 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="35.5" cy="149.5" rx="5.8" ry="7.7" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M113 79 Q118.5 82 118.5 92 L119.5 143 L109.3 144 L104.5 98 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="114.5" cy="149.5" rx="5.8" ry="7.7" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M67.5 61 L67.5 73 Q40 74 35 84 L46 98 L48 141 L102 141 L104 98 L115 84 Q110 74 82.5 73 L82.5 61 Z" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="47" rx="15.5" ry="18" fill="#DDAE88" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.3" cy="48" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M71.9 42.4 Q69.1 41.4 66.3 42.6" stroke="#7B5A73" stroke-width="1.4"/><ellipse cx="80.7" cy="48" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M78.1 42.4 Q80.9 41.4 83.7 42.6" stroke="#7B5A73" stroke-width="1.4"/><path d="M74.4 50 Q73.4 53.2 75.8 53.4" stroke="#9f7d62" stroke-width="1"/><path d="M71.8 56 Q75 57.8 78.2 56" stroke="#856852" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M47.5 138 L102.5 138 Q106.5 144 106.5 154 L105.8 171 L77 171 L75 163 L73 171 L44.2 171 L43.5 154 Q43.5 144 47.5 138 Z"/><path d="M59 75 L64.5 74 Q75 91 85.5 74 L91 75 Q107 86 104 98 L102.3 143 L47.7 143 L46 98 Q43 86 59 75 Z"/></g>',
    head: '<path d="M75 24.5 C98.5 24.5 97.5 56 95 67 Q92.5 72 102.5 82 L99.5 98 Q75 112 50.5 98 L47.5 82 Q57.5 72 55 67 C52.5 56 51.5 24.5 75 24.5 Z M60.5 48.5 A14.5 17 0 1 0 89.5 48.5 A14.5 17 0 1 0 60.5 48.5 Z" fill-rule="evenodd" fill="#7B5A73" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M58.5 66 Q75 77 91.5 66 M57.5 84 Q75 100 92.5 84" fill="none" stroke="#594153" stroke-width="1.1"/><path d="M60 45 Q75 25.5 90 45" fill="none" stroke="#594153" stroke-width="1"/>',
    anchors: {
      shoulder: 76,
      waist: 141,
      knee: 212,
      floor: 277,
    },
    widths: {
      top: 92,
      outerwear: 98,
      bottom: 68,
      onePiece: 79,
      shoes: 78,
    },
    bustViewBox: [45, 20, 60, 60],
  },
  {
    id: 16,
    description: 'Kadın avatar 6: çok koyu ten, çok kısa saç, ince beden',
    base: '<path d="M52.5 150 Q51.7 180 58.7 211 L62.3 266 L59.3 277 L71 277 L69.5 266 L71.5 211 Q73.5 180 73.8 168 L73.8 150 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M97.5 150 Q98.3 180 91.3 211 L87.7 266 L90.7 277 L79 277 L80.5 266 L78.5 211 Q76.5 180 76.2 168 L76.2 150 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M47 77 Q41.5 80 41.5 90 L40.5 142 L47.3 143 L51.5 96 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="43.9" cy="148.5" rx="3.8" ry="5.1" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M103 77 Q108.5 80 108.5 90 L109.5 142 L102.7 143 L98.5 96 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="106.1" cy="148.5" rx="3.8" ry="5.1" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M69.5 59 L69.5 71 Q50 72 45 82 L52 96 L58 140 L92 140 L98 96 L105 82 Q100 72 80.5 71 L80.5 59 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="61.5" cy="47.5" rx="2.6" ry="4.2" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="88.5" cy="47.5" rx="2.6" ry="4.2" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="46" rx="13.5" ry="17" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="70" cy="47" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72.3 41.4 Q69.9 40.4 67.4 41.6" stroke="#1C1815" stroke-width="1.4"/><ellipse cx="80" cy="47" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M77.7 41.4 Q80.1 40.4 82.6 41.6" stroke="#1C1815" stroke-width="1.4"/><path d="M74.4 49 Q73.4 52.2 75.8 52.4" stroke="#422a1c" stroke-width="1"/><path d="M71.8 54.5 Q75 56.3 78.2 54.5" stroke="#372317" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M57.5 137 L92.5 137 Q98.5 143 98.5 153 L97.8 170 L77 170 L75 162 L73 170 L52.2 170 L51.5 153 Q51.5 143 57.5 137 Z"/><path d="M61 73 L66.5 72 Q75 89 83.5 72 L89 73 Q101 84 98 96 L92.3 142 L57.7 142 L52 96 Q49 84 61 73 Z"/></g>',
    head: '<path d="M59.9 47 A15.1 18.6 0 1 1 90.1 47 L87.5 42 Q75 34.1 62.5 42 Z" fill="#1C1815" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M88.5 41 Q77 36.7 62.5 45 Q69 30.7 85.5 32 Z" fill="#1C1815" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
    anchors: {
      shoulder: 74,
      waist: 140,
      knee: 211,
      floor: 277,
    },
    widths: {
      top: 72,
      outerwear: 77,
      bottom: 58,
      onePiece: 62,
      shoes: 70,
    },
    bustViewBox: [45, 20, 60, 60],
  },
  {
    id: 17,
    description: 'Kadın avatar 7: açık ten, kısa küt saç, kır saçlı, dolgun beden',
    base: '<rect x="56.5" y="48" width="37" height="11.2" fill="#C9C5BE" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M44.5 152 Q43.7 182 53.8 212 L59 266 L56 277 L71 277 L69.5 266 L71.5 212 Q73.5 182 73.8 170 L73.8 152 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M105.5 152 Q106.3 182 96.2 212 L91 266 L94 277 L79 277 L80.5 266 L78.5 212 Q76.5 182 76.2 170 L76.2 152 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M37 80 Q31.5 83 31.5 93 L30.5 144 L40.7 145 L45.5 99 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="35.5" cy="150.5" rx="5.8" ry="7.7" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M113 80 Q118.5 83 118.5 93 L119.5 144 L109.3 145 L104.5 99 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="114.5" cy="150.5" rx="5.8" ry="7.7" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M67.5 62 L67.5 74 Q40 75 35 85 L46 99 L48 142 L102 142 L104 99 L115 85 Q110 75 82.5 74 L82.5 62 Z" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="59.5" cy="49.5" rx="2.6" ry="4.2" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="90.5" cy="49.5" rx="2.6" ry="4.2" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="48" rx="15.5" ry="18" fill="#F1D5BF" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.3" cy="49" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M71.9 43.4 Q69.1 42.4 66.3 43.6" stroke="#8d8a85" stroke-width="1.4"/><ellipse cx="80.7" cy="49" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M78.1 43.4 Q80.9 42.4 83.7 43.6" stroke="#8d8a85" stroke-width="1.4"/><path d="M74.4 51 Q73.4 54.2 75.8 54.4" stroke="#ae998a" stroke-width="1"/><path d="M71.8 57 Q75 58.8 78.2 57" stroke="#918073" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M47.5 139 L102.5 139 Q106.5 145 106.5 155 L105.8 172 L77 172 L75 164 L73 172 L44.2 172 L43.5 155 Q43.5 145 47.5 139 Z"/><path d="M59 76 L64.5 75 Q75 92 85.5 75 L91 76 Q107 87 104 99 L102.3 144 L47.7 144 L46 99 Q43 87 59 76 Z"/></g>',
    head: '<path d="M56 59.2 L55.5 46 A19.5 21 0 0 1 94.5 46 L94 59.2 L89 59.2 L89 44 Q79 37.2 70 34.5 Q61 43 61 47 L61 59.2 Z" fill="#C9C5BE" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
    anchors: {
      shoulder: 77,
      waist: 142,
      knee: 212,
      floor: 277,
    },
    widths: {
      top: 92,
      outerwear: 98,
      bottom: 68,
      onePiece: 79,
      shoes: 78,
    },
    bustViewBox: [45, 21, 60, 60],
  },
  {
    id: 18,
    description: 'Kadın avatar 8: koyu ten, uzun örgülü saç, dolgun beden',
    base: '<path d="M44.5 150 Q43.7 180 53.8 211 L59 266 L56 277 L71 277 L69.5 266 L71.5 211 Q73.5 180 73.8 168 L73.8 150 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M105.5 150 Q106.3 180 96.2 211 L91 266 L94 277 L79 277 L80.5 266 L78.5 211 Q76.5 180 76.2 168 L76.2 150 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M37 78 Q31.5 81 31.5 91 L30.5 142 L40.7 143 L45.5 97 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="35.5" cy="148.5" rx="5.8" ry="7.7" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M113 78 Q118.5 81 118.5 91 L119.5 142 L109.3 143 L104.5 97 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="114.5" cy="148.5" rx="5.8" ry="7.7" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M67.5 60 L67.5 72 Q40 73 35 83 L46 97 L48 140 L102 140 L104 97 L115 83 Q110 73 82.5 72 L82.5 60 Z" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="59.5" cy="47.5" rx="2.6" ry="4.2" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="90.5" cy="47.5" rx="2.6" ry="4.2" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="46" rx="15.5" ry="18" fill="#8A5A3B" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.3" cy="47" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M71.9 41.4 Q69.1 40.4 66.3 41.6" stroke="#231B16" stroke-width="1.4"/><ellipse cx="80.7" cy="47" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M78.1 41.4 Q80.9 40.4 83.7 41.6" stroke="#231B16" stroke-width="1.4"/><path d="M74.4 49 Q73.4 52.2 75.8 52.4" stroke="#63412a" stroke-width="1"/><path d="M71.8 55 Q75 56.8 78.2 55" stroke="#533623" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M47.5 137 L102.5 137 Q106.5 143 106.5 153 L105.8 170 L77 170 L75 162 L73 170 L44.2 170 L43.5 153 Q43.5 143 47.5 137 Z"/><path d="M59 74 L64.5 73 Q75 90 85.5 73 L91 74 Q107 85 104 97 L102.3 142 L47.7 142 L46 97 Q43 85 59 74 Z"/></g>',
    head: '<path d="M57.9 49 A17.3 19.8 0 1 1 92.1 49 L89.5 45 Q75 34.1 60.5 45 Z" fill="#231B16" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M75 26.5 L75 34.8" stroke="#544135" stroke-width="1"/><ellipse cx="61.5" cy="62" rx="4.6" ry="3.8" transform="rotate(-24 61.5 62)" fill="#231B16" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><ellipse cx="60.2" cy="68.2" rx="4.6" ry="3.8" transform="rotate(24 60.2 68.2)" fill="#231B16" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><ellipse cx="58.9" cy="74.4" rx="4.6" ry="3.8" transform="rotate(-24 58.9 74.4)" fill="#231B16" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><ellipse cx="57.6" cy="80.6" rx="4.6" ry="3.8" transform="rotate(24 57.6 80.6)" fill="#231B16" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><ellipse cx="56.3" cy="86.8" rx="4.6" ry="3.8" transform="rotate(-24 56.3 86.8)" fill="#231B16" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><ellipse cx="55" cy="93" rx="4.6" ry="3.8" transform="rotate(24 55 93)" fill="#231B16" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><ellipse cx="53.7" cy="99.2" rx="4.6" ry="3.8" transform="rotate(-24 53.7 99.2)" fill="#231B16" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><ellipse cx="52.4" cy="105.4" rx="4.6" ry="3.8" transform="rotate(24 52.4 105.4)" fill="#231B16" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M48.6 108.6 L47.6 115.6 L54.1 115.6 L53.6 108.6 Z" fill="#231B16" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><rect x="48.1" y="107.6" width="6" height="2.4" rx="1" fill="#D9A441" stroke="currentColor" stroke-width=".8"/>',
    anchors: {
      shoulder: 75,
      waist: 140,
      knee: 211,
      floor: 277,
    },
    widths: {
      top: 92,
      outerwear: 98,
      bottom: 68,
      onePiece: 79,
      shoes: 78,
    },
    bustViewBox: [45, 19, 60, 60],
  },
  {
    id: 19,
    description: 'Kadın avatar 9: esmer ten, uzun dalgalı saç, ince beden',
    base: '<path d="M56.5 45 Q51.5 88 55.5 106 Q75 110 94.5 106 Q98.5 88 93.5 45 Z" fill="#4B3020" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M52.5 151 Q51.7 181 58.7 212 L62.3 266 L59.3 277 L71 277 L69.5 266 L71.5 212 Q73.5 181 73.8 169 L73.8 151 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M97.5 151 Q98.3 181 91.3 212 L87.7 266 L90.7 277 L79 277 L80.5 266 L78.5 212 Q76.5 181 76.2 169 L76.2 151 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M47 79 Q41.5 82 41.5 92 L40.5 143 L47.3 144 L51.5 98 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="43.9" cy="149.5" rx="3.8" ry="5.1" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M103 79 Q108.5 82 108.5 92 L109.5 143 L102.7 144 L98.5 98 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="106.1" cy="149.5" rx="3.8" ry="5.1" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M69.5 61 L69.5 73 Q50 74 45 84 L52 98 L58 141 L92 141 L98 98 L105 84 Q100 74 80.5 73 L80.5 61 Z" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="61.5" cy="49.5" rx="2.6" ry="4.2" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="88.5" cy="49.5" rx="2.6" ry="4.2" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="48" rx="13.5" ry="17" fill="#BB835E" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="70" cy="49" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72.3 43.4 Q69.9 42.4 67.4 43.6" stroke="#4B3020" stroke-width="1.4"/><ellipse cx="80" cy="49" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M77.7 43.4 Q80.1 42.4 82.6 43.6" stroke="#4B3020" stroke-width="1.4"/><path d="M74.4 51 Q73.4 54.2 75.8 54.4" stroke="#875e44" stroke-width="1"/><path d="M71.8 56.5 Q75 58.3 78.2 56.5" stroke="#704f38" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M57.5 138 L92.5 138 Q98.5 144 98.5 154 L97.8 171 L77 171 L75 163 L73 171 L52.2 171 L51.5 154 Q51.5 144 57.5 138 Z"/><path d="M61 75 L66.5 74 Q75 91 83.5 74 L89 75 Q101 86 98 98 L92.3 143 L57.7 143 L52 98 Q49 86 61 75 Z"/></g>',
    head: '<path d="M59 53 A16.5 20 0 1 1 91 53 L87.5 50 Q80 39.5 62.5 46 Z" fill="#4B3020" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M59 44 Q55.5 58.2 57 72 Q59 85 56 92.5 Q54 100 56.5 104 Q58 107 65.5 106 L65 73 Q63 54.8 62.5 47 Z" fill="#4B3020" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M91 44 Q94.5 58.2 93 72 Q91 85 94 92.5 Q96 100 93.5 104 Q92 107 84.5 106 L85 73 Q87 54.8 87.5 47 Z" fill="#4B3020" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
    anchors: {
      shoulder: 76,
      waist: 141,
      knee: 212,
      floor: 277,
    },
    widths: {
      top: 72,
      outerwear: 77,
      bottom: 58,
      onePiece: 62,
      shoes: 70,
    },
    bustViewBox: [45, 22, 60, 60],
  },
  {
    id: 20,
    description: 'Kadın avatar 10: çok koyu ten, gür kıvırcık saç, orta beden',
    base: '<g><g fill="#2A1F18" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><ellipse cx="75" cy="45.5" rx="24" ry="24.5"/><circle cx="56.6" cy="61.2" r="5.5"/><circle cx="52.4" cy="53.9" r="5.5"/><circle cx="51" cy="45.5" r="5.5"/><circle cx="52.4" cy="37.1" r="5.5"/><circle cx="56.6" cy="29.8" r="5.5"/><circle cx="63" cy="24.3" r="5.5"/><circle cx="70.8" cy="21.4" r="5.5"/><circle cx="79.2" cy="21.4" r="5.5"/><circle cx="87" cy="24.3" r="5.5"/><circle cx="93.4" cy="29.8" r="5.5"/><circle cx="97.6" cy="37.1" r="5.5"/><circle cx="99" cy="45.5" r="5.5"/><circle cx="97.6" cy="53.9" r="5.5"/><circle cx="93.4" cy="61.2" r="5.5"/></g><g fill="#2A1F18"><ellipse cx="75" cy="45.5" rx="24" ry="24.5"/><circle cx="56.6" cy="61.2" r="5.5"/><circle cx="52.4" cy="53.9" r="5.5"/><circle cx="51" cy="45.5" r="5.5"/><circle cx="52.4" cy="37.1" r="5.5"/><circle cx="56.6" cy="29.8" r="5.5"/><circle cx="63" cy="24.3" r="5.5"/><circle cx="70.8" cy="21.4" r="5.5"/><circle cx="79.2" cy="21.4" r="5.5"/><circle cx="87" cy="24.3" r="5.5"/><circle cx="93.4" cy="29.8" r="5.5"/><circle cx="97.6" cy="37.1" r="5.5"/><circle cx="99" cy="45.5" r="5.5"/><circle cx="97.6" cy="53.9" r="5.5"/><circle cx="93.4" cy="61.2" r="5.5"/></g></g><path d="M48.5 150 Q47.7 180 56.3 211 L60.7 266 L57.7 277 L71 277 L69.5 266 L71.5 211 Q73.5 180 73.8 168 L73.8 150 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M101.5 150 Q102.3 180 93.7 211 L89.3 266 L92.3 277 L79 277 L80.5 266 L78.5 211 Q76.5 180 76.2 168 L76.2 150 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M43 78 Q37.5 81 37.5 91 L36.5 142 L44.6 143 L49 97 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="40.5" cy="148.5" rx="4.6" ry="6.1" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M107 78 Q112.5 81 112.5 91 L113.5 142 L105.4 143 L101 97 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="109.5" cy="148.5" rx="4.6" ry="6.1" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M69 60 L69 72 Q46 73 41 83 L49.5 97 L55 140 L95 140 L100.5 97 L109 83 Q104 73 81 72 L81 60 Z" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="61" cy="48" rx="2.6" ry="4.2" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="89" cy="48" rx="2.6" ry="4.2" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><ellipse cx="75" cy="46.5" rx="14" ry="17.5" fill="#5B3B27" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><g fill="none" stroke-linecap="round"><ellipse cx="69.8" cy="47.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M72.2 41.9 Q69.7 40.9 67.2 42.1" stroke="#2A1F18" stroke-width="1.4"/><ellipse cx="80.2" cy="47.5" rx="1.5" ry="1.8" fill="#2A211B" stroke="none"/><path d="M77.8 41.9 Q80.3 40.9 82.8 42.1" stroke="#2A1F18" stroke-width="1.4"/><path d="M74.4 49.5 Q73.4 52.7 75.8 52.9" stroke="#422a1c" stroke-width="1"/><path d="M71.8 55.3 Q75 57.1 78.2 55.3" stroke="#372317" stroke-width="1.2"/></g><g fill="#A3AEB8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M54.5 137 L95.5 137 Q102.5 143 102.5 153 L101.8 170 L77 170 L75 162 L73 170 L48.2 170 L47.5 153 Q47.5 143 54.5 137 Z"/><path d="M60.5 74 L66 73 Q75 90 84 73 L89.5 74 Q103.5 85 100.5 97 L95.3 142 L54.7 142 L49.5 97 Q46.5 85 60.5 74 Z"/></g>',
    head: '<path d="M60.1 44.5 A15 18.5 0 0 1 89.9 44.5 L88 43.5 Q75 36.4 62 43.5 Z" fill="#2A1F18" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
    anchors: {
      shoulder: 75,
      waist: 140,
      knee: 211,
      floor: 277,
    },
    widths: {
      top: 80,
      outerwear: 86,
      bottom: 62,
      onePiece: 69,
      shoes: 74,
    },
    bustViewBox: [45, 20, 60, 60],
  },
];
