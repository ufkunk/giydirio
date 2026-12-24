// G3 G-10 ve G4 (K-01..K-06) arayüz metinleri. Kaynak: requirements KOMBIN-AVATAR-01, HAVA-01/-02,
// AKTIVITE-01, ONERI-01..03, GERIBILDIRIM-01, YASAL-02 ve onaylı maketler (g3-gardirop-13/16,
// g4-oneri-1..9; karar 36, 38, 43). Maketlerde olmayanlar Y1j ile onaylıdır.

export const AVATAR_TEXTS = {
  title: 'Avatarını seç',
  description:
    'Kombin önerilerini bu avatarın üzerinde göstereceğiz. Avatarını yalnız sen görürsün.',
  continue: 'Devam',
  save: 'Kaydet',
  continueReason: 'Devam etmek için bir avatar seç.',
  saveReason: 'Kaydetmek için bir avatar seç.',
  saving: 'Kaydediliyor',
  preparing: 'Kombinler hazırlanıyor…',
  saveFailed: 'Avatar kaydedilemedi. Tekrar dene.',
  preview: (name: string) => `Önizleme: ${name}`,
} as const;

export const CONSENT_TEXTS = {
  title: 'Konumunu kullanalım mı?',
  body: 'Bugünün havasına göre kombin önerebilmemiz için konumuna ihtiyacımız var.',
  points: [
    'Konumun yalnız günün havası için kullanılır.',
    "Yaklaşık 2 km'ye yuvarlanır.",
    'Kaydedilmez ve kimliğinle eşleştirilmez.',
  ],
  footnote: "İznini Ayarlar'dan istediğin zaman geri çekebilirsin.",
  useLocation: 'Konumumu kullan',
  pickCity: 'Şehir seçerek devam et',
  updated: 'Konum izni metni güncellendi. Okuyup yeniden onaylaman gerekiyor.',
} as const;

export const CITY_TEXTS = {
  title: 'Şehir seç',
  search: 'Şehir ara',
  clearSearch: 'Aramayı temizle',
  helpSaved: "Seçtiğin şehir kaydedilir. Ayarlar'dan değiştirebilir ya da silebilirsin.",
  helpToday: 'Bu şehir yalnız bugün için kullanılır.',
  notFound: 'Şehir bulunamadı.',
} as const;

export const WEATHER_TEXTS = {
  byLocation: 'Konumuna göre',
  byCity: (city: string) => `${city} · seçtiğin şehir`,
  min: (value: string) => `En düşük ${value}`,
  max: 'En yüksek',
  precipitation: 'Yağış:',
  yes: 'Var',
  no: 'Yok',
  pickCity: 'Şehir seç',
  pickSeason: 'Mevsimi seç',
  change: 'Değiştir',
  failedTitle: 'Hava bilgisi alınamadı',
  failedStep1: 'Şehir seçerek yeniden deneyebilirsin.',
  failedStep2: (city: string) =>
    `${city} için de alınamadı. Mevsimi kendin seçip öneri alabilirsin.`,
  /** Maket yok (Y1j onaylı): şehir adı bilinmeyen 2. adım. */
  failedStep2NoCity: 'Seçtiğin şehir için de alınamadı. Mevsimi kendin seçip öneri alabilirsin.',
  /** Maket yok (Y1j onaylı): 429 RATE_LIMITED ve bugün alınmış hava yok (sözleşme 10.1). */
  failedRateLimited: 'Hava bilgisi şu an alınamıyor. Mevsimi kendin seçip öneri alabilirsin.',
  season: (label: string) => `Mevsim: ${label}`,
  /** Maket yok (Y1j onaylı): rıza/izin yokken ve kayıtlı şehir yokken K-02'den şehir seçmeden dönülünce. */
  needCity: 'Günün havasını görmek için şehir seç.',
  loading: 'Hava bilgisi yükleniyor',
} as const;

export const OUTFIT_TEXTS = {
  title: 'Bugün ne giysem?',
  activityLabel: 'BUGÜN NE İÇİN GİYİNİYORSUN?',
  suggest: 'Kombin öner',
  preparing: 'Kombinler hazırlanıyor…',
  reasonActivity: 'Öneri için aktivite seç.',
  reasonCity: 'Öneri için şehir seç.',
  reasonSeason: 'Öneri için mevsim seç.',
  failed: 'Bağlantı yok, öneri alınamadı',
  retry: 'Tekrar dene',
  offline: 'Bağlantı yok.',
  emptyPreparingTitle: 'Parçaların hazırlanıyor',
  openWardrobe: 'Gardırobu aç',
  suggestionsTitle: 'Öneriler',
  cardTitle: (index: number, total: number) => `Öneri ${index} / ${total}`,
  more: 'Başka öner',
  noMore: 'Bugün için gösterilecek yeni kombin kalmadı.',
  like: 'Beğendim',
  dislike: 'Beğenmedim',
  wear: 'Bunu giydim',
  /** G4 onayıyla gereksinime alındı (karar 36). */
  wearSaving: 'Kaydediliyor',
  noShoes: 'Bu kombine uygun ayakkabın yok.',
  noOuterwear: 'Bugün için uygun dış giyimin yok.',
  tagItems: 'Parçalarını etiketle',
  addItems: 'Kıyafet ekle',
  showDirty: 'Kirlileri gör',
  showDisliked: 'Beğenmediklerimi yine de göster',
  relax: 'Kuralları gevşet',
  untagged: (n: number) =>
    `${n} parçan etiket bekliyor. Etiketlediğin parçalarla kombin önerebiliriz.`,
  partsLabel: 'Kombindeki parçalar',
  openPhoto: 'Büyük fotoğrafı aç',
  /** Özet satırı (veri; maket "En yüksek 14° · Yağış var · İş/Okul"). */
  summaryMax: (value: string) => `En yüksek ${value}`,
  summaryRain: (rain: boolean) => (rain ? 'Yağış var' : 'Yağış yok'),
  pageLabel: (index: number, total: number) => `Öneri ${index} / ${total}`,
  notFound: 'Bulunamadı.',
} as const;

export const SEASON_SHEET_TEXTS = {
  title: 'Mevsimi seç',
  close: 'Kapat',
  cancel: 'Vazgeç',
} as const;

const DAYS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const MONTHS = [
  'Ocak',
  'Şubat',
  'Mart',
  'Nisan',
  'Mayıs',
  'Haziran',
  'Temmuz',
  'Ağustos',
  'Eylül',
  'Ekim',
  'Kasım',
  'Aralık',
];

/** "2026-12-12" → "Cumartesi, 12 Aralık" (telefonun diline bakmadan, arayüz Türkçe). */
export function formatLocalDate(localDate: string): string {
  const [y, m, d] = localDate.split('-').map(Number);
  if (!y || !m || !d) return localDate;
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAYS[day] ?? ''}, ${d} ${MONTHS[m - 1] ?? ''}`;
}

/** Sıcaklık "11°" (tam sayıya yuvarlanır; "-0" yazılmaz). */
export function formatTemp(value: number): string {
  const rounded = Math.round(value);
  return `${rounded === 0 ? 0 : rounded}°`;
}
