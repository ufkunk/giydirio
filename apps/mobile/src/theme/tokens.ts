// Giydirio tasarım belirteçleri (G1, onaylı: S-229, S-230). Kaynak:
// docs/tasarim/kombin/_kaynak/tokenlar.mjs (renkler) ve docs/tasarim/kombin/README.md
// bölüm 3-4 (yazı, boşluk, köşe, ölçüler). Ad eşlemesi: tasarımdaki `surface-2` → `surface2`,
// `text-muted` → `textMuted` (kebab → camel). Değerler birebir; test/tokens.test.ts denetler.

export const lightColors = {
  bg: '#FAF6F0',
  surface: '#FFFFFF',
  surface2: '#F1EBE2',
  surface3: '#E6DDD0',
  border: '#E3DACD',
  borderStrong: '#877B6D',
  text: '#1F1B17',
  textMuted: '#5E554B',
  textFaint: '#6C6358',
  primary: '#0B6B63',
  primaryPressed: '#08574F',
  onPrimary: '#FFFFFF',
  primarySoft: '#DDF0EC',
  primaryStrong: '#064B45',
  accent: '#E9A73B',
  accentSoft: '#FBEBCB',
  accentStrong: '#6B4800',
  like: '#C0315A',
  danger: '#B42318',
  dangerPressed: '#921C13',
  onDanger: '#FFFFFF',
  dangerSoft: '#FCE9E6',
  dangerStrong: '#8A1A12',
  success: '#2B7A4B',
  successSoft: '#E2F3E8',
  successStrong: '#1D5A36',
  warning: '#8A5A00',
  warningSoft: '#FBF0D5',
  warningStrong: '#664200',
  dirty: '#7A5B3A',
  dirtySoft: '#EFE4D6',
  dirtyStrong: '#563B1F',
  scrim: 'rgba(31,27,23,0.52)',
  avatarLine: '#877B6D',
  avatarFill: '#F1EBE2',
} as const;

export type ColorToken = keyof typeof lightColors;
export type ColorPalette = Readonly<Record<ColorToken, string>>;

export const darkColors: ColorPalette = {
  bg: '#151311',
  surface: '#1E1B18',
  surface2: '#282420',
  surface3: '#332E28',
  border: '#3A342D',
  borderStrong: '#8E8477',
  text: '#F4EFE8',
  textMuted: '#BDB3A6',
  textFaint: '#9C9286',
  primary: '#62CFC1',
  primaryPressed: '#4DBDAF',
  onPrimary: '#00302B',
  primarySoft: '#143B36',
  primaryStrong: '#A3E9DF',
  accent: '#F2BE55',
  accentSoft: '#3A2E14',
  accentStrong: '#F7D58E',
  like: '#FF8DAA',
  danger: '#FF8A7A',
  dangerPressed: '#FF6F5C',
  onDanger: '#3B0904',
  dangerSoft: '#3D1E1A',
  dangerStrong: '#FFB4A8',
  success: '#7ED69C',
  successSoft: '#163222',
  successStrong: '#A6E8BC',
  warning: '#F2C14E',
  warningSoft: '#352A10',
  warningStrong: '#F6D68A',
  dirty: '#C9A982',
  dirtySoft: '#33291F',
  dirtyStrong: '#E3CBAB',
  scrim: 'rgba(0,0,0,0.62)',
  avatarLine: '#8E8477',
  avatarFill: '#282420',
};

/** Uygulama simgesi ve açılış ekranı: temadan bağımsız sabit renkler (README 2.1 son satır, 7). */
export const brandColors = {
  petrol: '#0B6B63',
  cream: '#FAF6F0',
  saffron: '#E9A73B',
} as const;

/** Yazı ölçeği (README 3). `fontFamily` verilmez: cihazın sistem yazı tipi. */
export const typography = {
  display: { fontSize: 30, lineHeight: 36, fontWeight: '700' },
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700' },
  h2: { fontSize: 20, lineHeight: 26, fontWeight: '600' },
  h3: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 22, fontWeight: '400' },
  bodyStrong: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  small: { fontSize: 14, lineHeight: 20, fontWeight: '400' },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  label: { fontSize: 12, lineHeight: 16, fontWeight: '600', letterSpacing: 0.4 },
  /** Küçük düğme yazısı (`.btn.sm`, 15/20 600) ve kod kutusu rakamı (24 600). */
  buttonSmall: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  codeDigit: { fontSize: 24, lineHeight: 30, fontWeight: '600' },
  temp: { fontSize: 44, lineHeight: 48, fontWeight: '700' },
} as const;

/** Boşluk (README 4; 4 tabanlı). */
export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  huge: 40,
  giant: 48,
} as const;

/** Köşe yarıçapları (README 4). `full`: hap/daire. */
export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  full: 9999,
} as const;

/** Bileşen ölçüleri (README 4 "Dokunma alanı", 6). */
export const sizes = {
  minTouch: 44,
  buttonPrimary: 52,
  buttonSecondary: 44,
  iconButton: 44,
  icon: 24,
  iconSmall: 20,
  iconStrip: 18,
  input: 52,
  listRow: 56,
  listRowTwoLine: 64,
  topBar: 56,
  /** Alt sekme çubuğu yüksekliği; cihaz güvenli alanı ayrıca eklenir. */
  tabBar: 64,
  tabPillWidth: 56,
  tabPillHeight: 32,
  /** "Bağlantı yok" şeridi (README 6.5). */
  offlineStrip: 40,
  /** Çerçeveli düğme ve giriş alanı kenarı. */
  borderStrongWidth: 1.5,
  /** Odak ve hata kenarı (README 6.2: 2 px `primary` / `danger`). */
  borderFocusWidth: 2,
  /** Odak halkası (README 6.2: 3 px `primary-soft`). */
  focusRing: 3,
  /** Doğrulama kodu kutusu (README 6.2: 48 × 56; 360'tan dar ekranda genişlik küçülür). */
  codeBoxWidth: 48,
  codeBoxHeight: 56,
  /** Onay kutusu çizimi (dokunma alanı `minTouch`). */
  checkbox: 24,
  checkboxRadius: 6,
  /** Uyarı simgesi (alan hatası satırı). */
  iconInline: 16,
  /** Tarih çarkı satırı ve görünen satır sayısı (g2-hesap-3). */
  wheelRow: 40,
  wheelVisibleRows: 5,
  /** Kutu içi simge-metin aralığı (`.box` gap 10) ve alan etiket-alan aralığı (`.fl` gap 6). */
  boxGap: 10,
  fieldGap: 6,
  /** Giriş alanı iç boşluğu (`.in` padding 0 6 0 14). */
  inputPadStart: 14,
  inputPadEnd: 6,
  /** Üst barın yan boşluğu (`.topbar` padding 0 6). */
  topBarPad: 6,
  /** Alt sayfa tutamağı. */
  sheetHandleWidth: 40,
  sheetHandleHeight: 5,
} as const;
